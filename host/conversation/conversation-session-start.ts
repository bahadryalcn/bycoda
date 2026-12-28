import { createHash } from "node:crypto";
import { z } from "zod";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  RUNTIME_MODES,
  type RuntimeMode,
  type SessionMessageAuthor,
} from "../../src/features/sessions/model/session";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { EFFORT_LEVELS, STARTED_BY_KEY } from "../../src/shared/model/host-contracts/delegation";
import type { FolderPlacement } from "../sessions/session-folder-placement";
import type { HostStore } from "../store";
import {
  SessionProviderSchema,
  SessionRuntimeModeSchema,
} from "../../src/shared/model/host-contracts/session-commands";
import { ownSettings } from "../sessions/session-owner";

const schema = z.strictObject({
  requestId: z.string().min(1).max(200),
  title: z.string().trim().min(1).max(120).optional(),
  folder: z.string().trim().min(1).max(80).optional(),
  notifyOnCompletion: z.boolean().optional(),
  effort: z.enum(EFFORT_LEVELS).optional(),
  projectId: z.string().min(1).max(300).optional(),
  prompt: z
    .string()
    .min(1)
    .max(12_000)
    .refine((value) => !!value.trim()),
  harness: SessionProviderSchema.optional(),
  model: z.string().min(1).max(200).optional(),
  providerAccountId: z.string().min(1).max(80).optional(),
  runtimeMode: SessionRuntimeModeSchema.optional(),
});

export const SESSION_START_TOOLS = {
  "sessions.start": z.toJSONSchema(schema, { unrepresentable: "any" }),
} as const;
export type SessionStartTool = keyof typeof SESSION_START_TOOLS;
export const isSessionStartTool = (action: string): action is SessionStartTool =>
  Object.hasOwn(SESSION_START_TOOLS, action);
export const describeSessionStartTool = (action: string): string | undefined =>
  action === "sessions.start"
    ? "Start a conversation with a complete brief. Optional title, folder, effort and projectId (sessions.projects.list). Inherits model and access unless you choose an enabled model, harness, providerAccountId or lower runtimeMode. Set notifyOnCompletion and end your turn for one report, or use sessions.wait, never both. Do not poll sessions.read. Reuse requestId on retry."
    : undefined;

type CreateCommand = {
  type: "create";
  commandId: string;
  projectId: string;
  harness: HostSession["session"]["harness"];
  providerAccountId?: string;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: RuntimeMode;
  firstTurn: { type: "send"; commandId: string; text: string };
};

export type SessionStartPorts = {
  session(id: string): Promise<HostSession>;
  reachable?(projectId: string): Promise<unknown>;
  /** Whether other work (a task, a crew, a parent conversation) owns the starter. */
  owned(starter: HostSession): Promise<boolean>;
  /** Whether the owner has this provider and model turned on. */
  offered(harness: HostSession["session"]["harness"], model: string): Promise<boolean>;
  /** Validates an explicit providerAccountId against the target harness's registered accounts. */
  assertAccount?(
    harness: HostSession["session"]["harness"],
    providerAccountId: string,
  ): Promise<string | undefined>;
  /** Refusal message when the target account has reached its usage limit. */
  checkQuota?(
    harness: HostSession["session"]["harness"],
    model: string,
    providerAccountId?: string,
  ): Promise<string | undefined>;
  /** Creates the conversation and sends its first message as one accepted command. */
  effortSetting?(
    harness: CreateCommand["harness"],
    model: string,
    effort: string,
  ): Promise<string | undefined>;
  place?(sessionId: string, folder: string, requestId: string): Promise<FolderPlacement>;
  create(
    command: CreateCommand,
    author: SessionMessageAuthor,
    start: ConversationStart,
  ): Promise<{ sessionId: string }>;
  /** See `HostStore.acceptedProjectId`. */
  acceptedProjectId?(projectId: string, commandId: (projectId: string) => string): Promise<string>;
  link(sessionId: string): Promise<string | undefined>;
};

export type ConversationStart = Pick<
  z.infer<typeof schema>,
  "title" | "folder" | "effort" | "notifyOnCompletion"
> & { starter: string };
const rank = (mode: unknown) => RUNTIME_MODES.indexOf(mode as RuntimeMode);

const placements = new WeakMap<HostStore, Map<string, Promise<FolderPlacement>>>();

/** Share concurrent retries. Placement runs outside this database scope: it has its own transaction. */
export async function placeStartedSession(
  store: HostStore,
  id: string,
  folder: string,
  place: () => Promise<FolderPlacement>,
) {
  const active = placements.get(store) ?? new Map<string, Promise<FolderPlacement>>();
  placements.set(store, active);
  const running = active.get(id);
  if (running) return running;
  const result = (async () => {
    await store.db.exec(
      "CREATE TABLE IF NOT EXISTS session_folder_results (session_id TEXT PRIMARY KEY, result TEXT NOT NULL)",
    );
    const row = await store.db
      .prepare("SELECT result FROM session_folder_results WHERE session_id=?")
      .get(id);
    if (row) return JSON.parse(String(row.result)) as FolderPlacement;
    let value: FolderPlacement;
    try {
      value = await place();
    } catch {
      value = { placed: false, folder, reason: "Folder placement failed." };
    }
    // A failure is not kept: a retried start may succeed.
    if (value.placed)
      await store.db
        .prepare("INSERT INTO session_folder_results VALUES (?, ?)")
        .run(id, JSON.stringify(value));
    return value;
  })();
  active.set(id, result);
  try {
    return await result;
  } finally {
    active.delete(id);
  }
}

/**
 * A coding session starts another conversation without asking the owner (owner decision
 * 2026-12-03). The one rule: the new conversation never has more access than its starter. Only
 * the owner's own conversations do this; a task, crew or subagent conversation keeps to the work
 * it was given. The first message carries the starter as author, which is also the record of who
 * started it.
 */
export async function startSession(
  raw: Record<string, unknown>,
  principal: { projectId: string; sessionId: string },
  authorized: () => Promise<boolean>,
  ports: SessionStartPorts,
) {
  const input = schema.parse(raw);
  const projectId = input.projectId ?? principal.projectId;
  const crossProject = projectId !== principal.projectId;
  const checkReachability = async () => {
    if (!ports.reachable) throw new Error("Project is not reachable.");
    await ports.reachable(projectId);
  };
  const check = async () => {
    if (!(await authorized())) throw new Error("Conversation authority revoked.");
  };
  await check();
  const sender = await ports.session(principal.sessionId);
  if (sender.projectId !== principal.projectId)
    throw new Error("Conversation belongs to another project.");
  if (await ports.owned(sender))
    throw new Error(
      "This conversation belongs to other work (a task, a crew or a parent conversation) and cannot start conversations.",
    );
  if (crossProject) await checkReachability();
  const { session } = sender;
  const runtimeMode = input.runtimeMode ?? session.runtimeMode;
  if (rank(session.runtimeMode) < 0 || rank(runtimeMode) > rank(session.runtimeMode))
    throw new Error("A conversation you start cannot have more access than this one.");
  const harness = input.harness ?? session.harness;
  if (harness !== session.harness && !input.model)
    throw new Error("Name the model to use on another provider.");
  const model = input.model ?? session.model;
  const own = harness === session.harness && model === session.model;
  const { title, effort, folder, notifyOnCompletion } = input;
  const key = effort && (await ports.effortSetting?.(harness, model, effort));
  if (effort && !key) throw new Error("This model does not offer the requested effort.");
  if (!own && !(await ports.offered(harness, model)))
    throw new Error(
      "That model is not one the owner enabled. Read providers.status for the enabled ones.",
    );
  let providerAccountId: string | undefined;
  if (input.providerAccountId !== undefined) {
    if (!ports.assertAccount) throw new Error("Provider account selection is unavailable.");
    providerAccountId = await ports.assertAccount(harness, input.providerAccountId);
  } else if (harness === session.harness && session.providerAccountId) {
    // The starter's account belongs to its provider; another provider uses its default one.
    providerAccountId = session.providerAccountId;
  }
  const quotaRefusal = await ports.checkQuota?.(harness, model, providerAccountId);
  if (quotaRefusal) throw new Error(quotaRefusal);
  const commandIdOf = (id: string) =>
    `session_start_${createHash("sha256")
      .update(JSON.stringify([id, principal.sessionId, input.requestId]))
      .digest("hex")}`;
  const filedProjectId =
    (await ports.acceptedProjectId?.(principal.projectId, commandIdOf)) ?? principal.projectId;
  const commandId = commandIdOf(filedProjectId);
  const name = truncateGraphemes(session.title || "", 200);
  if (crossProject) {
    await checkReachability();
    const current = await ports.session(principal.sessionId);
    if (current.projectId !== principal.projectId || (await ports.owned(current)))
      throw new Error("Conversation authority changed.");
    if (rank(runtimeMode) > rank(current.session.runtimeMode))
      throw new Error("A conversation you start cannot have more access than this one.");
  }
  await check();
  const created = await ports.create(
    {
      type: "create",
      commandId,
      // A receipt from before a project merge is signed over the id the project had then.
      projectId: crossProject ? projectId : filedProjectId,
      harness,
      ...(providerAccountId ? { providerAccountId } : {}),
      model,
      // Effort and the like are per model: another model starts with its defaults.
      modelSettings: {
        ...(own ? ownSettings(session.modelSettings) : {}),
        ...(key && effort ? { [key]: effort } : {}),
        [STARTED_BY_KEY]: principal.sessionId,
      },
      runtimeMode,
      firstTurn: { type: "send", commandId: `${commandId}_send`, text: input.prompt },
    },
    {
      kind: "conversation",
      id: principal.sessionId,
      name: name && name.length <= 200 ? name : principal.sessionId,
      reason: "kickoff",
      operationId: input.requestId,
    },
    { starter: principal.sessionId, title, effort, folder, notifyOnCompletion },
  );
  let placement: FolderPlacement | undefined;
  if (folder) {
    try {
      if (!ports.place) throw new Error("Folder placement unavailable.");
      placement = await ports.place(created.sessionId, folder, commandId);
    } catch {
      placement = { placed: false, folder, reason: "Folder placement failed." };
    }
  }
  return {
    ...(placement ? { folder: placement } : {}),
    ...(notifyOnCompletion ? { notifyOnCompletion: true as const } : {}),
    delivery: "started" as const,
    sessionId: created.sessionId,
    link: await ports.link(created.sessionId),
  };
}
