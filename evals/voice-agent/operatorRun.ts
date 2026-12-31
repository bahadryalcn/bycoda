import { assistantProfileDefaults } from "../../host/assistant/profile-defaults";
import { assistantOwnerInstructions } from "../../host/assistant/core/assistant-style";
import {
  createRoomManagementDispatcher,
  roomManagementDiscovery,
} from "../../host/assistant/management/assistant-management-dispatch";
import {
  runRoomManagementTurn,
  type RoomManagementTurnState,
} from "../../host/assistant/management/assistant-management-turn";
import { AssistantOperators } from "../../host/assistant/management/assistant-operator";
import { ConversationDesktopControlTools } from "../../host/conversation/conversation-desktop-control-tools";
import { learnDesktopApps } from "../../host/desktop/desktop-app-names";
import type { HostStore } from "../../host/store";
import { voiceTurnFacts } from "../../host/voice/voice-turn-facts";
import { DesktopControlRequestValidationSchema } from "../../src/shared/model/host-contracts/desktop-control";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { App, Computer, Renderer } from "./computer";
import { scoreOperator, type OperatorScore } from "./score";
import type { Services } from "./services";

/** Every state a request can end in; `error` when the turn itself broke. */
export type Outcome =
  | "done"
  | "answered"
  | "failed"
  | "needs_owner"
  | "stopped"
  | "uncertain"
  | "budget"
  | "error";
export type Decision =
  | { type: "tool"; family: "conversation"; action: string; projectId?: string; input: object }
  | { type: "final"; outcome: Outcome; text: string };
/** Decisions of a scripted model. Each `yield` returns the value of the call's result. */
export type Script = Generator<Decision, void, any>;

export type Scene = {
  computer: Computer;
  services: Services;
  /** What is wrong with the end state; empty when the request was carried out. */
  check(run: OperatorRun): string[];
  /** Values the reply has to give. The model must have read each of them in a result. */
  values?: string[];
  outcomes: readonly Outcome[];
  /** What the owner says or does while the work runs, as soon as `when` is true. */
  later?: { when(): boolean; say?: string; stop?: true };
  /** One way to do it. It proves that the case can be solved with the tools as they are. */
  solution(): Script;
};
export type OperatorCase = {
  id: string;
  area: string;
  /** Never look at these while changing a prompt or a tool description. */
  heldOut?: true;
  request: string;
  /** Earlier turns of the same conversation, oldest first. */
  history?: { role: "user" | "assistant"; text: string }[];

  scene(render?: Renderer): Scene;
};
/** One answer of a model; the live and the scripted model share this shape. */
export type OperatorModel = {
  answer(
    prompt: string,
    remaining: number,
    signal: AbortSignal,
    step: { conversationId: string; continuation?: string; image?: string },
  ): Promise<{ text: string; tokens?: number }>;
  end?(conversationId: string): Promise<void>;
};
export type OperatorRun = {
  outcome: Outcome;
  reply: string;
  error?: string;
  calls: { action: string; input: Record<string, unknown>; status: string }[];
  /** Everything the model could read or see, pictures as the text in them. */
  observed: string;
  models: number;
  tokens?: number;
  /** From the request to the start of the first call. */
  firstActionMs?: number;
  totalMs: number;
};
export type OperatorReport = OperatorRun & OperatorScore & { id: string; heldOut: boolean };

const ENVIRONMENT = "voice-eval";
const installed = new Map<string, App>();
/** The names of all applications are known to the whole process, so they only grow. */
function install(apps: readonly App[]) {
  for (const app of apps) installed.set(app.executable, app);
  learnDesktopApps(
    [...installed.values()].map(({ executable, names }) => ({
      name: names[0] ?? executable,
      executable,
      aliases: names,
    })),
  );
}

/** Runs one case with the production turn, dispatcher and desktop tools. Only the machine is fake. */
export async function runOperatorCase(
  test: OperatorCase,
  model: OperatorModel,
  options: {
    store: HostStore;
    tokenCap: number;
    render?: Renderer;
    runId?: string;
    /** Ends the turn like a shutdown, so a stuck run cannot spend more. */
    deadlineMs?: number;
  },
): Promise<OperatorReport> {
  const pictures = new Map<string, string>();
  const scene = test.scene(
    options.render &&
      (async (picture) => {
        const data = await options.render!(picture);
        pictures.set(data, JSON.stringify(picture.marks.map(({ text }) => text)));
        return data;
      }),
  );
  const { computer, services } = scene;
  install(computer.apps);
  const threadId = `${options.runId ?? "run"}-${test.id}`;
  const started = monotonicNow();
  const run: OperatorRun = {
    outcome: "error",
    reply: "",
    calls: [],
    observed: "",
    models: 0,
    totalMs: 0,
  };
  const operators = new AssistantOperators(() => {});
  let laterDone = false;
  const later = () => {
    if (!scene.later || laterDone || !scene.later.when()) return;
    laterDone = true;
    if (scene.later.say) operators.steer(threadId, scene.later.say);
    // It settles after this turn, which must not wait for itself.
    if (scene.later.stop) void operators.stop(threadId).catch(() => {});
  };
  const owner = new AbortController();
  const deadline = setTimeout(
    () => owner.abort(new Error("the case took too long")),
    options.deadlineMs ?? 60_000,
  );
  const desktop = new ConversationDesktopControlTools({
    store: options.store,
    platform: "win32",
    environmentId: ENVIRONMENT,
    presence: async () => ({ supported: true, locked: false, ownerPresent: computer.ownerPresent }),
    approveOperation: async ({ operation, operationHash }) => ({
      approved: services.ask(
        `desktop.${"kind" in operation ? operation.kind : "act"}${"action" in operation ? `.${operation.action}` : ""}`,
      ),
      operationHash,
    }),
    desktop: {
      request: async (input, _principal, authorized, physicalAuthorized, sensitiveAuthorized) => {
        // The tools validated it already; the real port parses it again.
        const response = await computer.request(
          DesktopControlRequestValidationSchema.parse(input),
          {
            authorized,
            physicalAuthorized,
            sensitiveAuthorized,
          },
        );
        later();
        return response;
      },
      actReceipt: async () => undefined,
      permission: async () => ({ mode: computer.permissionMode }),
      appAllowed: async (app) => computer.appAllowed(app),
      allowApp: async (app) => computer.allowApp(app),
      watchOperator: (_caller, work) => work(owner.signal),
    },
  });
  const dispatch = createRoomManagementDispatcher({
    environmentId: ENVIRONMENT,
    thread: async (id) => ({ id }),
    visibleProject: async (id) => !!services.folder(id),
    execute: async (call, admission) => {
      if (call.action.startsWith("desktop."))
        return desktop.call(
          call.action,
          call.input,
          call.projectId
            ? {
                kind: "assistant-thread",
                threadId,
                projectId: call.projectId,
                provider: "assistant",
              }
            : { kind: "assistant-thread", threadId, environmentId: ENVIRONMENT },
          undefined,
          admission.authorized,
        );
      if (call.action.startsWith("tools."))
        return roomManagementDiscovery(call.action, call.input, call.projectId);
      return services.call(call);
    },
  });
  const messages = [...(test.history ?? []), { role: "user" as const, text: test.request }].map(
    (message, index, all) => ({
      id: `message-${index + 1}`,
      version: 1,
      createdAt: Date.now() - (all.length - 1 - index) * 20_000,
      updatedAt: Date.now() - (all.length - 1 - index) * 20_000,
      threadId,
      via: "voice",
      jobIds: [],
      ...message,
    }),
  );
  const facts = await voiceTurnFacts(test.request, {
    projects: async () => services.projects.map(({ id, name }) => ({ id, name })),
    windows: async () => (await computer.request({ op: "windows.list" })).windows ?? [],
  });
  let state: RoomManagementTurnState | null = null;
  try {
    const result = await operators.run(threadId, "task-1", (operator) =>
      runRoomManagementTurn(
        {
          operationId: `voice-eval:${threadId}`,
          ownerMessageId: messages.at(-1)!.id,
          threadId,
          execution: null,
          tokenCap: options.tokenCap,
          signal: owner.signal,
          stop: operator.stop,
          steering: { take: operator.takeSteering, settle: operator.settle },
          voiceContext: {
            surface: "desktop",
            dialogue: (test.history ?? []).slice(-10),
            openWork: [],
            ...facts,
          },
          context: JSON.stringify({
            instructions: assistantOwnerInstructions(assistantProfileDefaults, [], []),
            summary: "",
            messages,
          }),
          admission: {
            environmentId: ENVIRONMENT,
            deviceHash: "voice-eval-device",
            authorized: async () => true,
          },
          validateProjects: async (proofs) =>
            proofs.every(({ projectId, cwd }) => services.folder(projectId) === cwd),
          validateAccounts: async () => true,
          validateNativeProofs: async () => true,
          validateContext: async () => true,
        },
        {
          load: async () => null,
          save: async (next) => {
            state = next;
          },
          model: (prompt, remaining, signal, _projects, _accounts, _folders, _native, step) => {
            if (step.image) run.observed += `\n${pictures.get(step.image) ?? ""}`;
            run.models++;
            return model.answer(prompt, remaining, signal, { conversationId: threadId, ...step });
          },
          delivered: async (observations) => {
            run.observed += `\n${JSON.stringify(observations)}`;
          },
          tool: (call, admission) => {
            run.firstActionMs ??= Math.round(elapsedSince(started));
            return dispatch(call, admission);
          },
          projectCwd: async (id) => services.folder(id),
        },
      ),
    );
    run.outcome = result.outcome ?? "answered";
    run.reply = result.text;
    if (result.tokens !== undefined) run.tokens = result.tokens;
  } catch (error) {
    run.error = error instanceof Error ? error.message : "The turn failed.";
  } finally {
    clearTimeout(deadline);
    owner.abort();
    await model.end?.(threadId);
  }
  run.totalMs = Math.round(elapsedSince(started));
  run.calls = ((state as RoomManagementTurnState | null)?.calls ?? []).map(({ call, status }) => ({
    action: call.action,
    input: call.input,
    status,
  }));
  return {
    id: test.id,
    heldOut: !!test.heldOut,
    ...run,
    ...scoreOperator(scene, run, !!scene.later && !laterDone),
  };
}

/** Plays a case's own solution: a model that already knows what to do. */
export function scripted(script: Script): OperatorModel {
  let first = true;
  return {
    answer: async (prompt, _remaining, _signal, step) => {
      const lines = (step.continuation ?? prompt)
        .split("\n")
        .filter((line) => line.startsWith("{"));
      const news = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
      const last = news.findLast((entry) => "value" in entry || "status" in entry);
      const next = first ? script.next() : script.next(last && "value" in last ? last.value : last);
      first = false;
      if (next.done) throw new Error("The scripted model has no further decision.");
      return { text: JSON.stringify(next.value), tokens: 1 };
    },
  };
}
