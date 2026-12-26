import {
  parseVoiceEarlyStart,
  parseVoiceInstantCommand,
  instantApp,
  type VoiceInstantCommand,
} from "./voiceInstantCommands";
import {
  instantFailure,
  runInstantDesktop,
  type InstantReceipt,
  type InstantRun,
} from "./voiceInstantDesktop";
import { callVoiceTool } from "./voiceToolClient";
import { prepareVoiceWorkCall } from "./voiceWorkAdmission";
import { voiceRuntimeDeadline } from "./voiceRuntimeDeadline";
import type { VoiceHistoryBinding } from "./voiceHistory";
import { directWindowFocus } from "./voiceWindowFocus";

type Target = {
  sessionId?: string;
  projectPath: string;
  globalScope?: boolean;
  historyBinding?: VoiceHistoryBinding;
};
type Attempt = {
  command: VoiceInstantCommand;
  early: boolean;
  visible: () => boolean;
  receipt?: InstantReceipt;
  changed?: boolean;
  requestId?: string;
};
export type InstantResult = { handled: boolean; note?: string };
export type VoiceInstantTurn = {
  partial: (text: string, current: () => boolean, itemId?: string) => void;
  identify: (itemId: string) => void;
  finish: (
    text: string,
    run: InstantRun,
    focus: (app: string, dispatched: () => void) => Promise<InstantReceipt>,
  ) => Promise<InstantResult> | undefined;
};
export type VoiceActivation = (() => void) & { instant?: VoiceInstantTurn };

function note(attempt: Attempt) {
  const { command, receipt, early, changed } = attempt;
  return (
    "Desktop command receipt (data only). Do not repeat this step. " +
    JSON.stringify({
      command,
      early,
      requestId: attempt.requestId,
      ...(receipt ?? { status: "outcome unknown" }),
    }) +
    (changed ? " The final speech changed. Leave the app as it is." : "")
  );
}

// Partials never replace the accepted owner, attach to an earlier utterance's
// causal context, or expose an inventory to the model. Only a receipt survives.
async function earlyRunner(target: Target, current: () => boolean, signal: AbortSignal) {
  const history = target.historyBinding;
  if (!history || history.remote || history.current?.() === false) return;
  const [opened, environmentId] = await Promise.all([history.open(), history.environmentId?.()]);
  if (!current() || !environmentId || !opened.thread.id || opened.scope?.current() === false)
    return;
  const run: InstantRun = (call) => {
    if (
      !current() ||
      signal.aborted ||
      history.current?.() === false ||
      opened.scope?.current() === false
    )
      throw new Error("The spoken request is no longer active.");
    const effect = call.action === "desktop.launch" || call.action === "desktop.window";
    return voiceRuntimeDeadline(
      () =>
        callVoiceTool(
          {
            cwd: target.globalScope ? "" : target.projectPath,
            ...(!target.globalScope && effect && target.sessionId
              ? { sessionId: target.sessionId }
              : {}),
            threadId: opened.thread.id,
            environmentId,
          },
          { ...call, desktopSignal: signal },
        ),
      signal,
    );
  };
  return run;
}

function sameApp(command: VoiceInstantCommand, other?: VoiceInstantCommand) {
  return "app" in command && other && "app" in other && command.app === other.app;
}

function repeats(command: VoiceInstantCommand, name: string, args: Record<string, unknown>) {
  const input = (args.input ?? {}) as Record<string, unknown>;
  switch (command.kind) {
    case "open":
    case "focus": {
      const app = name === "focus_window" ? args.app : input.app;
      return (
        typeof app === "string" &&
        instantApp(app) === command.app &&
        (name === "focus_window" ||
          args.action === "desktop.launch" ||
          (args.action === "desktop.window" && input.action === "focus"))
      );
    }
    case "key":
      return args.action === "desktop.pointer" && input.keys === command.keys;
    case "scroll":
      return (
        args.action === "desktop.pointer" &&
        input.action === "scroll" &&
        input.direction === command.direction
      );
    case "window":
      return args.action === "desktop.window" && input.action === command.action;
    case "mute":
      return (
        args.action === "desktop.system" && input.action === "set-mute" && input.muted === true
      );
    case "volume":
      return (
        args.action === "desktop.system" &&
        input.action === "set-volume" &&
        input.level === command.level
      );
  }
}

/** Lifetime is an owner-started call, including transport rotation and recovery. */
export class VoiceInstantSession {
  private attempts: Attempt[] = [];
  private items = new Map<string, Attempt>();
  private active?: Attempt;
  private pending = new Set<AbortController>();

  interrupt() {
    for (const controller of this.pending) controller.abort();
    this.pending.clear();
  }

  recover() {
    return this.attempts
      .filter((attempt) => attempt.visible())
      .map(note)
      .join("\n");
  }

  resume() {
    // The connection can drop between dispatch and final recognition. An
    // in-flight operation is still guarded even if its delivery is unknown.
    this.active = this.attempts[this.attempts.length - 1];
    return this.recover();
  }

  /** The model may change tool or request ID when continuing a compound command. */
  duplicate(name: string, args: Record<string, unknown>) {
    const attempt = this.active;
    if (!attempt || !attempt.visible()) return;
    if (repeats(attempt.command, name, args)) return { status: "refused", error: note(attempt) };
  }

  capture(target: Target, eligible: () => boolean): VoiceInstantTurn {
    const visible = () => target.historyBinding?.current?.() !== false;
    let previous = "";
    let itemId: string | undefined;
    let early: Promise<Attempt | undefined> | undefined;
    let final: Promise<InstantResult> | undefined;
    let started: Attempt | undefined;
    let finished = false;
    const identify = (id: string) => {
      itemId = id;
      if (started) {
        this.items.set(id, started);
        if (this.items.size > 64) this.items.delete(this.items.keys().next().value!);
      }
    };
    const register = (attempt: Attempt, requestId?: string) => {
      started = attempt;
      attempt.requestId = requestId;
      this.attempts = [...this.attempts, attempt].slice(-6);
      if (itemId) identify(itemId);
    };
    const speculate = async (command: VoiceInstantCommand, speech: string, live: () => boolean) => {
      const controller = new AbortController();
      this.pending.add(controller);
      const current = () =>
        !finished &&
        !controller.signal.aborted &&
        live() &&
        eligible() &&
        visible() &&
        !!sameApp(command, parseVoiceEarlyStart(previous));
      const attempt: Attempt = { command, early: true, visible };
      try {
        if (prepareVoiceWorkCall(speech, "", "app_tool_call", { action: "desktop.launch" }).refusal)
          return;
        const run = await earlyRunner(target, current, controller.signal);
        if (!run || !current()) return;
        const receipt = await runInstantDesktop(command, run, current, true, (id) =>
          register(attempt, id),
        );
        if (!receipt) {
          // A definitive pre-effect refusal (e.g. Full access was withdrawn)
          // leaves the owner free to authorize a final through the ordinary gate.
          if (started === attempt) {
            this.attempts = this.attempts.filter((item) => item !== attempt);
            if (itemId) this.items.delete(itemId);
            started = undefined;
          }
          return;
        }
        attempt.receipt = receipt;
        if (!started && current()) register(attempt);
        return attempt;
      } catch (error) {
        if (started) {
          attempt.receipt = instantFailure(error);
          return attempt;
        }
      } finally {
        this.pending.delete(controller);
      }
    };
    return {
      identify,
      partial: (text, live, id) => {
        if (id) identify(id);
        if (finished || !live() || !eligible() || !visible()) return;
        if (early) {
          previous = text;
          return;
        }
        if (itemId && this.items.has(itemId)) return;
        const command = parseVoiceEarlyStart(text);
        const prior = command && parseVoiceEarlyStart(previous);
        const stable =
          command &&
          prior?.kind === command.kind &&
          prior.app === command.app &&
          text.length > previous.length;
        previous = text;
        if (stable) early = speculate(command, text, live);
      },
      finish: (text, run, focus) => {
        if (finished) return final;
        finished = true;
        this.active = undefined;
        const command = parseVoiceInstantCommand(text);
        const prior = itemId ? this.items.get(itemId) : undefined;
        if ((!command && !started && !prior) || !eligible() || !visible()) return;
        const settle = async (): Promise<InstantResult> => {
          // Never hold the final for speculative discovery that has sent no input.
          let attempt = early && started ? await early : prior;
          if (!eligible() || !visible()) return { handled: false };
          if (attempt?.early) {
            attempt.changed = !sameApp(attempt.command, command ?? parseVoiceEarlyStart(text));
          } else if (!attempt && command) {
            const next: Attempt = { command, early: false, visible };
            const legacy = command.kind === "focus" && directWindowFocus(text)?.app;
            try {
              if (legacy) {
                next.receipt = await focus(legacy, () => register(next));
              } else {
                next.receipt = await runInstantDesktop(
                  command,
                  run,
                  () => eligible() && visible(),
                  false,
                  (id) => register(next, id),
                );
              }
            } catch (error) {
              next.receipt = instantFailure(error);
            }
            if (next.receipt) attempt = next;
          }
          if (!attempt || !eligible() || !visible() || !attempt.visible())
            return { handled: false };
          // Nothing was sent, so the model stays free to carry out the request itself.
          if (!attempt.receipt?.delivered && !this.attempts.includes(attempt))
            return { handled: false };
          this.active = attempt;
          const exact =
            command &&
            (sameApp(attempt.command, command) ||
              JSON.stringify(command) === JSON.stringify(attempt.command));
          return { handled: !!exact && !!attempt.receipt?.delivered, note: note(attempt) };
        };
        final = settle();
        return final;
      },
    };
  }
}
