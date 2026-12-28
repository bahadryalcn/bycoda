import { createHash } from "node:crypto";
import { SESSION_CONTROL_TOOLS, describeSessionControlTool } from "./conversation-session-control";
import { CommandDispatchParamsSchema } from "../../src/shared/model/host-contracts/session-commands";
import type { RuntimeLogSubjectPrincipal } from "../execution/runtime-log-tools";
import type { HostStore } from "../store";
import {
  SESSION_MANAGEMENT_TOOLS,
  SESSION_MANAGEMENT_READS,
  describeSessionManagementTool,
} from "./conversation-session-management";
import {
  RUNTIME_MANAGEMENT_TOOLS,
  describeRuntimeManagementTool,
} from "./conversation-management-runtime";
import {
  PROJECT_MANAGEMENT_TOOLS,
  PROJECT_MANAGEMENT_READS,
} from "./conversation-project-management";
import {
  WORKSPACE_MANAGEMENT_TOOLS,
  WORKSPACE_MANAGEMENT_READS,
  describeWorkspaceManagementTool,
} from "./conversation-workspace-management";

const text = { type: "string", minLength: 1, maxLength: 300 };
const longText = { type: "string", minLength: 1, maxLength: 8000 };
const integer = { type: "integer", minimum: 0 };
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const page = { offset: integer, limit: { type: "integer", minimum: 1, maximum: 100 } };
const write = {
  requestId: {
    ...text,
    description:
      "Unique idempotency key for this management operation; reuse unchanged on retries.",
  },
};
const version = {
  ...write,
  expectedRevision: {
    ...integer,
    description: "Current integer revision from a prior read; rejects stale concurrent writes.",
  },
};
const workspace = { workspaceId: text };
const session = { sessionId: text };
const sprintFields = {
  name: text,
  goal: { type: "string", maxLength: 8000 },
  capacityPoints: { type: ["number", "null"], minimum: 0 },
  startsAt: integer,
  endsAt: integer,
};
/** Only these explicit operations are exposed. There is no arbitrary Host RPC proxy. */
export const MANAGEMENT_CONVERSATION_TOOLS = {
  ...SESSION_CONTROL_TOOLS,
  ...SESSION_MANAGEMENT_TOOLS,
  ...RUNTIME_MANAGEMENT_TOOLS,
  ...PROJECT_MANAGEMENT_TOOLS,
  ...WORKSPACE_MANAGEMENT_TOOLS,
  "projects.get": object({}),
  "projects.workspacePolicy.get": object({}),
  "workspaces.list": object(page),
  "workspaces.get": object(workspace, ["workspaceId"]),
  "workspaces.featureClaims.list": object(page),
  "workspaces.resume": object({ ...workspace, ...version }, [
    "workspaceId",
    "requestId",
    "expectedRevision",
  ]),
  "workspaces.finish": object({ ...workspace, ...version }, [
    "workspaceId",
    "requestId",
    "expectedRevision",
  ]),
  "workspaces.close": object({ ...workspace, ...version }, [
    "workspaceId",
    "requestId",
    "expectedRevision",
  ]),
  "sprints.list": object(page),
  "sprints.get": object({ sprintId: text }, ["sprintId"]),
  "sprints.report": object({ sprintId: text }, ["sprintId"]),
  "sprints.create": object({ ...write, sprintId: text, ...sprintFields }, [
    "requestId",
    "sprintId",
    "name",
  ]),
  "sprints.update": object({ ...version, sprintId: text, ...sprintFields }, [
    "requestId",
    "sprintId",
    "expectedRevision",
  ]),
  "sprints.start": object({ ...version, sprintId: text }, [
    "requestId",
    "sprintId",
    "expectedRevision",
  ]),
  "sprints.complete": object({ ...version, sprintId: text }, [
    "requestId",
    "sprintId",
    "expectedRevision",
  ]),
  "sprints.archive": object({ ...version, sprintId: text }, [
    "requestId",
    "sprintId",
    "expectedRevision",
  ]),
  "sprints.plan": object(
    {
      ...version,
      sprintId: { type: ["string", "null"] },
      taskId: text,
      storyPoints: { type: ["number", "null"], minimum: 0 },
    },
    ["requestId", "sprintId", "taskId", "expectedRevision"],
  ),
  "git.status": object(page),
  "git.stage": object(
    {
      ...write,
      expectedStatus: text,
      paths: { type: "array", minItems: 1, maxItems: 100, items: longText },
    },
    ["requestId", "expectedStatus", "paths"],
  ),
  "git.unstage": object(
    {
      ...write,
      expectedStatus: text,
      paths: { type: "array", minItems: 1, maxItems: 100, items: longText },
    },
    ["requestId", "expectedStatus", "paths"],
  ),
  "git.commit": object({ ...write, expectedStatus: text, message: longText }, [
    "requestId",
    "expectedStatus",
    "message",
  ]),
  "preferences.read": object(page),
  "preferences.patch": object(
    {
      ...write,
      expectedRevision: {
        ...text,
        description:
          "Current revision token from preferences.read; rejects stale concurrent writes.",
      },
      change: {
        type: "object",
        description:
          "Application: {kind:appearance,value:{...}} accepts a partial application.appearance object from preferences.read. Consult application.appearanceOptions for the exact keys, choices, ranges and reset values. Copy the nested keys and types. Change only requested leaves. For visual themes and effects omit motionChoice, tabAnimations, followSystemMotion and pauseBackgroundsUnfocused unless the user explicitly requests those switches. Simple or calm animations still need visible movement. Use lowercase #rrggbb colors, three gradient colors, fractional glass/sidebar/image opacities and live intensity, uiScale 0.5-2 in 0.1 steps, panelOpacity 55-100 and panelBlur 0-24 (null resets either), preferences percentages 0-100 where applicable. No paths or media actions. Other forms: {kind:theme,value:light|dark|system}, {kind:density,value:compact|comfortable|touch}, {kind:language,value:system|tr|en|de|fr|es|pt|zh-CN|ja}, {kind:voice,value:{visual,compact,manualTurnEnd,turnEndSilence,holdAnnouncements,allowBargeIn,idleSleepMinutes,natural,mode,engine,device}}, or {kind:readability,value:{contrast:75-150,passiveText:52-92,glassOpacity:55-100|theme,glassBlur:0-24|theme,diffPalette:default|colorblind|high-contrast}} (optional fields, integer ranges, panel and composer opacity 100 is solid, blur 0 keeps opacity), or {kind:chatMessages,value:{userMessageOpacity,assistantMessageOpacity,messageColor}}, or {kind:transcript,value:{surface:reply|column|off,surfaceOpacity,surfaceBlur,letterSpacing,lineSpacing,bodyInk,chromeInk,cards:inset|outline|solid,actions:always|hover,fileRefs:colored|plain,fileToneCode,fileToneMarkup,fileToneDocs,fileToneData,fileToneMedia,fileToneArchive,fileToneFolder,fileToneOther}}. Chat fields are optional; opacity is an integer from 0 (no fill) to 100 (solid), surfaceBlur is 0-24, letterSpacing -3 to 12, lineSpacing -4 to 12, bodyInk 80-100, chromeInk 50-100, and messageColor is theme or neutral; fileRefs tints file references in replies by kind (colored) or keeps them neutral (plain), and each fileTone* is one of info|success|teal|warning|danger|feature|orchestration|accent|neutral (code files, markup/web, documents, data/config, media, archives, folders, other). assistantMessageOpacity is an alias of transcript surfaceOpacity. Existing provider defaults and prompt-template changes remain supported. No microphone enabling, credentials, paths or installation.",
      },
    },
    ["requestId", "expectedRevision", "change"],
  ),
  "preferences.status": object({ requestId: text }, ["requestId"]),
  "providers.status": object(page),
  "providers.quota.refresh": object(
    {
      ...write,
      expectedAccountRevision: {
        ...text,
        description: "Current accountRevision from providers.status; rejects stale refreshes.",
      },
      provider: {
        enum: ["claude"],
        description: 'Provider to refresh quota for (currently only "claude").',
      },
      accountId: {
        ...text,
        description: "Existing provider account ID from providers.status.",
      },
      confirm: {
        enum: ["REFRESH_PROVIDER_QUOTA"],
        description:
          'Literal confirmation string "REFRESH_PROVIDER_QUOTA" acknowledging an explicit quota refresh.',
      },
    },
    ["requestId", "expectedAccountRevision", "provider", "accountId", "confirm"],
  ),
  "providers.operation.status": object({ requestId: text }, ["requestId"]),
  "commands.status": object({ ...session, commandId: text }, ["sessionId", "commandId"]),
  "commands.dispatch": object(
    {
      ...write,
      command: {
        type: "object",
        description:
          "Exact cancel, compact, answer, removeDraft or regenerateTitle command fields; no commandId, queued, authorityGeneration or attachments. Use dedicated sessions.configure and sessions.draft for configuration and accepted attachment drafts.",
      },
    },
    ["requestId", "command"],
  ),
  "ownerQuestions.list": object(page),
  "ownerQuestions.answer": object(
    {
      ...write,
      ...session,
      runId: { ...text, description: "Run ID associated with the pending owner question." },
      questionRequestId: {
        ...integer,
        description: "Numeric question request ID from ownerQuestions.list.",
      },
      answers: {
        type: "object",
        description:
          "Map of question identifiers to answer strings matching the pending owner question from ownerQuestions.list.",
      },
    },
    ["requestId", "sessionId", "runId", "questionRequestId", "answers"],
  ),
  "events.read": object({ ...page, after: integer }),
} as const;
export type ManagementAction = keyof typeof MANAGEMENT_CONVERSATION_TOOLS;
export const MANAGEMENT_READS = new Set<string>([
  ...SESSION_MANAGEMENT_READS,
  ...Object.keys(RUNTIME_MANAGEMENT_TOOLS),
  ...PROJECT_MANAGEMENT_READS,
  ...WORKSPACE_MANAGEMENT_READS,
  "projects.get",
  "projects.workspacePolicy.get",
  "workspaces.list",
  "workspaces.get",
  "workspaces.featureClaims.list",
  "sprints.list",
  "sprints.get",
  "sprints.report",
  "git.status",
  "preferences.read",
  "preferences.status",
  "providers.status",
  "providers.operation.status",
  "commands.status",
  "ownerQuestions.list",
  "events.read",
]);
export const isManagementAction = (action: string): action is ManagementAction =>
  Object.hasOwn(MANAGEMENT_CONVERSATION_TOOLS, action);
/** Never admit generic command fields that can claim queue, upload or execution authority. */
export function managementCommand(input: unknown, commandId: string) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error(
      "Invalid management command. Expected an object with a supported command type.",
    );
  const command = input as Record<string, unknown>;
  if (
    !["cancel", "compact", "answer", "removeDraft", "regenerateTitle"].includes(
      String(command.type),
    )
  )
    throw new Error(
      "This command requires its dedicated owner workflow. Allowed command types: cancel, compact, answer, removeDraft, regenerateTitle.",
    );
  const protectedFields = ["commandId", "queued", "authorityGeneration"].filter((key) =>
    Object.hasOwn(command, key),
  );
  if (protectedFields.length)
    throw new Error(
      `Management commands cannot supply execution authority (${protectedFields.join(", ")}).`,
    );
  const reply = command.reply;
  if (reply && typeof reply === "object" && Object.hasOwn(reply, "attachments"))
    throw new Error("Management answers do not accept attachment references.");
  return CommandDispatchParamsSchema.parse({ ...command, commandId });
}
const MANAGEMENT_DESCRIPTIONS: Record<string, string> = {
  "projects.organization.register":
    "Add an existing local folder to the project rail, or create and register a new local project. Use the exact owner-requested path or name. The app reviews the operation and applies its native file-access policy. In Assistant Room and Global voice, omit projectId. Read back the project directory after success.",
  "projects.organization.read":
    "Read desktop project organization metadata (names, groups, tags, icons, colors, backgrounds, folders, sessions) and the current expectedRevision for projects.organization.patch. Private/locked projects remain excluded.",
  "projects.organization.status":
    "Read the status and receipt of a prior projects.organization.patch or register operation by requestId without replaying it. Pass originalInput for a Room workspace transfer check.",
  "projects.organization.patch":
    "Apply one or a batch of desktop project, group, folder or session organization changes after in-app owner approval. Read projects.organization.read first, pass its expectedRevision and reuse requestId on retries.",
  "preferences.read":
    "Read application.appearance (full visual settings including palette, typography, gradients, panels, chat, sidebar, backgrounds and motion) and current application preferences (theme, density, language, voice settings, readability, chat message appearance, transcript styling, provider defaults and prompt templates) plus revision token for preferences.patch.",
  "preferences.patch":
    "Patch application.appearance or update application theme, density, language, voice preferences, readability, chat/transcript appearance, provider defaults or prompt templates after in-app owner approval. Requires expectedRevision from preferences.read and stable requestId; never enables microphone or changes credentials.",
  "preferences.status":
    "Inspect the status and receipt of a prior preferences.patch request by requestId without replaying it. Pending or uncertain status is not proof of completion.",
  "providers.status":
    "Read connected desktop provider accounts, accountRevision and quota metadata through the verified source. Configuration is not proof of live authentication; sign-in and credentials stay owner-only.",
  "providers.quota.refresh":
    'Refresh provider quota for an existing Claude account after in-app owner approval. Requires expectedAccountRevision from providers.status, accountId and confirm="REFRESH_PROVIDER_QUOTA"; poll providers.operation.status with requestId.',
  "providers.operation.status":
    "Read the status and receipt of a prior providers.quota.refresh request by requestId without replaying it. Pending or uncertain status is not completion.",
  "projects.get":
    "Read metadata and configuration summary for this conversation's verified project without changing any project files or settings. Read-only.",
  "projects.workspacePolicy.get":
    "Read this project's managed workspace and checkout policy (default worktree vs current checkout behavior) before preparing workspaces or creating work. Read-only.",
  "projects.browse":
    "Browse directories under this unlocked project root with pagination (path, offset, limit). Symlinks cannot escape the project root; read-only.",
  "projects.createDirectory":
    "Create a new subdirectory inside an unlocked path of this project after in-app owner approval. Reuse requestId on retries; pending or uncertain is not completion.",
  "projects.open":
    "Open a verified directory path inside this project in the desktop app after in-app owner approval. Reuse requestId on retries; never supplies approval flags.",
  "workspaces.list":
    "List managed workspaces and worktrees registered for this project with pagination (offset, limit). Read-only; use workspaceId and revision with workspace mutations.",
  "workspaces.get":
    "Read detailed status, branch, owner and current revision for one managed workspace by workspaceId in this project. Read before calling workspace write tools.",
  "workspaces.featureClaims.list":
    "List active feature scope claims across managed workspaces in this project with pagination to check for overlapping work before editing. Read-only.",
  "workspaces.resume":
    "Resume a paused or inactive managed workspace in this project after in-app owner approval. Requires workspaceId, expectedRevision from workspaces.get and stable requestId.",
  "workspaces.finish":
    "Mark a managed workspace finished and ready for owner review after in-app owner approval. Requires workspaceId, expectedRevision from workspaces.get and stable requestId; never merges or pushes.",
  "workspaces.close":
    "Close a managed workspace in this project after in-app owner approval. Requires workspaceId, expectedRevision from workspaces.get and stable requestId; pending or uncertain is not completion.",
  "sprints.list":
    "List sprints defined in this project with pagination (offset, limit), returning IDs, status, goals and revision numbers. Read-only.",
  "sprints.get":
    "Read one sprint's details, capacity, planned tasks and current revision by sprintId in this project. Read before updating, starting, completing or archiving a sprint.",
  "sprints.report":
    "Read a bounded progress and completion report for one sprint by sprintId in this project without changing sprint state. Read-only.",
  "sprints.create":
    "Create a new sprint in this project with sprintId, name and optional goal, capacityPoints, startsAt and endsAt after in-app owner approval. Reuse requestId on retries.",
  "sprints.update":
    "Update name, goal, capacityPoints or dates on an existing sprint after in-app owner approval. Requires sprintId, expectedRevision from sprints.get and stable requestId.",
  "sprints.start":
    "Start a planned sprint in this project after in-app owner approval. Requires sprintId, expectedRevision from sprints.get and stable requestId.",
  "sprints.complete":
    "Complete an active sprint in this project after in-app owner approval. Requires sprintId, expectedRevision from sprints.get and stable requestId.",
  "sprints.archive":
    "Archive a sprint in this project after in-app owner approval. Requires sprintId, expectedRevision from sprints.get and stable requestId.",
  "sprints.plan":
    "Assign a task to a sprint (or pass sprintId=null to unassign) and optionally set storyPoints after in-app owner approval. Requires taskId, expectedRevision and stable requestId.",
  "git.status":
    "Read this project's Git working tree status, paginated file entries and expectedStatus hash required by git.stage, git.unstage, git.commit, git.stash and git.pull. Read-only.",
  "git.stage":
    "Stage explicit workspace-relative file paths in this project's Git index after in-app owner approval. Requires expectedStatus from git.status and stable requestId.",
  "git.unstage":
    "Unstage explicit workspace-relative file paths from this project's Git index after in-app owner approval. Requires expectedStatus from git.status and stable requestId.",
  "git.commit":
    "Create a Git commit from currently staged changes with an exact commit message after in-app owner approval. Requires expectedStatus from git.status and stable requestId.",
  "git.stash":
    "Stash explicit regular file paths (including untracked) with an optional message after in-app owner approval. Requires expectedStatus from git.status and stable requestId.",
  "git.pull":
    "Run a fast-forward-only git pull on a clean working tree and index after in-app owner approval. Requires expectedStatus from git.status and stable requestId.",
  "git.pushPreview":
    "Preview a safe, non-force Git push of the current branch and return the exact review object required by git.push. Read-only; does not push or modify refs.",
  "git.push":
    "Push the current branch using the exact unchanged review object returned by git.pushPreview after in-app owner approval. No force, delete, mirror or tag pushes; reuse requestId on retries.",
  "git.mergePreview":
    "Preview merging a local source branch into the current branch and return the exact review object required by git.merge. Read-only; does not modify the working tree or refs.",
  "git.merge":
    "Merge a local source branch using the exact unchanged review object returned by git.mergePreview after in-app owner approval. Aborts if repo state changed; reuse requestId on retries.",
  "commands.status":
    "Read the current execution status of a dispatched session command by sessionId and commandId in this project without repeating it. Read-only.",
  "commands.dispatch":
    "Dispatch a bounded session command (cancel, compact, answer, removeDraft or regenerateTitle) after in-app owner approval. Reuse requestId on retries; never supplies execution authority.",
  "ownerQuestions.list":
    "List pending owner questions for sessions in this project with pagination (offset, limit), returning sessionId, runId and questionRequestId. Read-only.",
  "ownerQuestions.answer":
    "Submit answers to a pending owner question identified by sessionId, runId and questionRequestId after in-app owner approval. Reuse requestId on retries.",
  "events.read":
    "Read a sampled, paginated feed of recent project management events after an optional cursor offset. Not a durable subscription; read-only.",
};
export function describeManagementTool(action: string) {
  if (Object.hasOwn(MANAGEMENT_DESCRIPTIONS, action)) return MANAGEMENT_DESCRIPTIONS[action];
  const session =
    describeSessionControlTool(action) ??
    describeSessionManagementTool(action) ??
    describeRuntimeManagementTool(action) ??
    describeWorkspaceManagementTool(action);
  if (session) return session;
  if (!isManagementAction(action)) return undefined;
  return MANAGEMENT_READS.has(action)
    ? "Read bounded application management state for the verified project. Missing native connectivity or activity remains unknown. Events are a sampled change feed, not a durable subscription. Read before writing."
    : "Request this exact application operation through in-app owner approval. Never supply approval. Keep requestId unchanged for retry and reconcile its receipt; pending or uncertain is not completion. Existing project, revision and execution gates remain enforced.";
}
export type ManagementReceipt = {
  signature: string;
  targetDigest?: string;
  state: "pending" | "completed" | "failed" | "uncertain";
  /**
   * Set when no prompt was shown: Full access, Operator, a message within the sender's own
   * access, or native standing consent admitted it.
   */
  approvedBy?: ManagementApprovedBy;
  result?: unknown;
  error?: string;
};
export type ManagementApprovedBy =
  | "sessionFullAccess"
  | "sessionOperator"
  | "sessionAccess"
  | "standingConsent";
const approvedByValue = (value: unknown): ManagementApprovedBy | undefined =>
  value === "sessionFullAccess" ||
  value === "sessionOperator" ||
  value === "sessionAccess" ||
  value === "standingConsent"
    ? value
    : undefined;
export type GlobalManagementPrincipal = {
  kind: "assistant-thread";
  threadId: string;
  environmentId: string;
  projectId?: undefined;
  sessionId?: undefined;
};
export function managementReceiptKey(
  principal: RuntimeLogSubjectPrincipal | GlobalManagementPrincipal,
  requestId: string,
): string {
  const subject =
    principal.kind === "assistant-thread"
      ? `thread:${principal.threadId}`
      : `session:${principal.sessionId}`;
  const scope =
    principal.projectId === undefined
      ? (principal as GlobalManagementPrincipal).environmentId
      : principal.projectId;
  return `management:${createHash("sha256")
    .update(JSON.stringify([scope, subject, requestId]))
    .digest("hex")}`;
}
export type ManagementPorts<
  A extends string = ManagementAction,
  P extends RuntimeLogSubjectPrincipal | GlobalManagementPrincipal = RuntimeLogSubjectPrincipal,
> = {
  execute(
    action: A,
    input: Record<string, unknown>,
    principal: P,
    authorized: () => Promise<boolean>,
  ): Promise<unknown>;
  approve(
    operation: { action: string; input: Record<string, unknown>; operationHash: string },
    principal: P,
    authorized: () => Promise<boolean>,
  ): Promise<{ approved?: boolean; operationHash?: string; approvedBy?: string }>;
  receipt(key: string): Promise<ManagementReceipt | undefined>;
  saveReceipt(key: string, receipt: ManagementReceipt): Promise<void>;
  /** Finds receipts filed before projects were merged into one. */
  projects?: Pick<HostStore, "mergedProjects" | "formerRequests">;
};

/** Receipts persist before approval/effect. Restart never replays an unknown mutation. */
export class ConversationManagementTools<
  A extends string = ManagementAction,
  P extends RuntimeLogSubjectPrincipal | GlobalManagementPrincipal = RuntimeLogSubjectPrincipal,
> {
  private pending = new Map<
    string,
    {
      signature: string;
      targetDigest?: string;
      saved: Promise<void>;
      promise: Promise<unknown>;
    }
  >();
  constructor(
    private readonly ports: ManagementPorts<A, P>,
    private readonly readActions: ReadonlySet<string> = MANAGEMENT_READS,
  ) {}
  active(key: string) {
    return this.pending.has(key);
  }
  async call(
    action: A,
    input: Record<string, unknown>,
    principal: P,
    authorized: () => Promise<boolean>,
    qualify: <T>(effect: () => Promise<T>) => Promise<T> = (effect) => effect(),
    options?: { acknowledgeAfterMs?: number; targetDigest: string },
  ) {
    const check = async () => {
      if (!(await authorized())) throw new Error("Conversation authority revoked.");
    };
    await check();
    if (this.readActions.has(action)) {
      const value = await qualify(() => this.ports.execute(action, input, principal, authorized));
      await check();
      return value;
    }
    if (typeof input.requestId !== "string" || !input.requestId)
      throw new Error("Management requestId required.");
    if (action === "commands.dispatch") managementCommand(input.command, input.requestId);
    const { requestId } = input;
    let key = managementReceiptKey(principal, requestId);
    const signatureOf = (request: Record<string, unknown>) =>
      createHash("sha256")
        .update(JSON.stringify([action, request]))
        .digest("hex");
    let signature = signatureOf(input);
    const targetDigest = options?.targetDigest;
    const acknowledgeAfterMs = options?.acknowledgeAfterMs;
    const receiptIdentity = { signature, ...(targetDigest ? { targetDigest } : {}) };
    const pendingResult = { requestId: input.requestId, state: "pending" as const };
    // A Room caller needs current disclosure authority for a stored result too.
    // Read the exact receipt inside that scope without re-entering approval or execution.
    const readReceipt = () =>
      qualify(async () => {
        const receipt = await this.ports.receipt(key);
        await check();
        if (
          !receipt ||
          receipt.signature !== signature ||
          (receipt.targetDigest !== undefined && receipt.targetDigest !== targetDigest)
        )
          throw new Error("Management operation receipt is unavailable or changed.");
        return {
          requestId: input.requestId,
          ...receipt,
          state:
            receipt.state === "pending"
              ? acknowledgeAfterMs !== undefined && this.pending.has(key)
                ? "pending"
                : "uncertain"
              : receipt.state,
        };
      });
    let previous = await this.ports.receipt(key);
    const { projects } = this.ports;
    if (projects && principal.projectId !== undefined) {
      for (const { id: projectId } of projects.mergedProjects(principal.projectId)) {
        if (previous) break;
        const former = managementReceiptKey({ ...principal, projectId }, requestId);
        previous = await this.ports.receipt(former);
        if (previous) key = former;
      }
      // What an agent sends again can name the project by the id it has today.
      const signed = previous?.signature;
      if (signed && signed !== signature)
        signature =
          projects
            .formerRequests(input)
            .map(signatureOf)
            .find((entry) => entry === signed) ?? signature;
    }
    await check();
    if (previous) {
      if (previous.signature !== signature)
        throw new Error("Management request ID was reused with different input.");
      return readReceipt();
    }
    const pending = this.pending.get(key);
    if (pending) {
      if (pending.signature !== signature || pending.targetDigest !== targetDigest)
        throw new Error("Management request ID was reused with different input.");
      await (acknowledgeAfterMs === undefined ? pending.promise : pending.saved);
      return readReceipt();
    }
    const pendingSaved = this.ports.saveReceipt(key, { ...receiptIdentity, state: "pending" });
    let markEffectStarted!: () => void;
    const effectStarted = new Promise<void>((resolve) => {
      markEffectStarted = resolve;
    });
    const operation = (async () => {
      await pendingSaved;
      let admitted = false;
      let approvedBy: ManagementApprovedBy | undefined;
      let scopeEntered = false;
      try {
        await check();
        const approved = await this.ports.approve(
          { action, input, operationHash: signature },
          principal,
          authorized,
        );
        await check();
        if (!approved.approved || approved.operationHash !== signature)
          throw new Error("Native owner approval required.");
        admitted = true;
        approvedBy = approvedByValue(approved.approvedBy);
        const result = await qualify(() => {
          scopeEntered = true;
          markEffectStarted();
          return this.ports.execute(action, input, principal, authorized);
        });
        await check();
        const receipt: ManagementReceipt = {
          ...receiptIdentity,
          state: "completed",
          ...(approvedBy ? { approvedBy } : {}),
          result,
        };
        await this.ports.saveReceipt(key, receipt);
        return { requestId: input.requestId, ...receipt };
      } catch (error) {
        const receipt: ManagementReceipt = {
          ...receiptIdentity,
          state: admitted ? "uncertain" : "failed",
          ...(approvedBy ? { approvedBy } : {}),
          error: error instanceof Error ? error.message : "Management operation failed.",
        };
        await this.ports.saveReceipt(key, receipt);
        if (!scopeEntered && (await authorized())) return readReceipt();
        return { requestId: input.requestId, ...receipt };
      }
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, { ...receiptIdentity, saved: pendingSaved, promise: operation });
    if (acknowledgeAfterMs === undefined) return operation;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        (async () => {
          // Room disclosure needs the original qualified project provenance before returning.
          await effectStarted;
          await new Promise<void>((resolve) => {
            timer = setTimeout(resolve, acknowledgeAfterMs);
          });
          await check();
          return pendingResult;
        })(),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

export function managementPage<T>(items: T[], input: Record<string, unknown>) {
  const offset = Number(input.offset ?? 0),
    limit = Number(input.limit ?? 30);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new Error(
      "Invalid management page. Expected integer offset >= 0 and integer limit from 1 to 100.",
    );
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    nextOffset: offset + limit < items.length ? offset + limit : null,
  };
}

export function pageDesktopManagementSnapshot(
  value: unknown,
  input: Record<string, unknown>,
): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const result = { ...value } as Record<string, unknown>;
  const pagination: Record<string, unknown> = {};
  for (const key of [
    "templates",
    "accounts",
    "mcp",
    "groups",
    "folders",
    "sessions",
    "sessionIds",
    "loose",
    "pinned",
  ]) {
    if (!Array.isArray(result[key])) continue;
    const page = managementPage(result[key], input);
    result[key] = page.items;
    pagination[key] = { total: page.total, nextOffset: page.nextOffset };
  }
  if (Array.isArray(result.providers))
    result.providers = result.providers.map((entry: Record<string, unknown>) => {
      if (!Array.isArray(entry.models)) return entry;
      const page = managementPage(entry.models, input);
      return {
        ...entry,
        models: page.items,
        modelPagination: { total: page.total, nextOffset: page.nextOffset },
      };
    });
  if (Array.isArray(result.folders))
    result.folders = result.folders.map((entry) =>
      pageDesktopManagementSnapshot(entry, { ...input, offset: input.memberOffset ?? 0 }),
    );
  if (result.order) result.order = pageDesktopManagementSnapshot(result.order, input);
  if (result.snapshot) result.snapshot = pageDesktopManagementSnapshot(result.snapshot, input);
  return { ...result, pagination };
}
