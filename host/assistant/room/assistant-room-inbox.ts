import { createHash } from "node:crypto";
import { parseRemoteInboxOperation } from "../../../src/features/inbox/model/remoteInbox";
import { roomOperationInput } from "./assistant-room-operation-input";
import { scrubRuntimeLogText } from "../../execution/runtime-logs";

export type RoomInboxSource = {
  environmentId: string;
  threadId: string;
  projectId?: string;
  projectCwd?: string;
  deviceHash: string;
};
type Receipt = {
  signature: string;
  source: RoomInboxSource;
  provider: string;
  accountProof?: string;
  /** Pinned by a native board snapshot or carrying only connection state, not a discovery. */
  direct?: true;
  state: "pending" | "completed" | "uncertain" | "failed";
  result?: unknown;
  /** Scrubbed reason of a failed read; a failed write stays uncertain. */
  error?: string;
};
/** Reads change nothing, so their failure is a known "nothing happened", not an unknown effect. */
const READS = new Set([
  "inbox.providers.list",
  "inbox.providers.connections",
  "inbox.details",
  "inbox.thread",
  "inbox.reviewContext",
  "inbox.jira.boards",
  "inbox.jira.board",
  "inbox.jira.transitions",
]);
const failureMessage = (reason: unknown) =>
  scrubRuntimeLogText(reason instanceof Error ? reason.message : String(reason), 500);
/** Room tools that need no prior discovery; native pins Jira board work to its snapshot. */
const DIRECT: Partial<Record<string, string>> = {
  "inbox.providers.connections": "providers",
  "inbox.jira.boards": "jira-boards",
  "inbox.jira.board": "jira-board-read",
  "inbox.jira.transitions": "jira-issue-transitions",
  "inbox.jira.transition": "jira-board-transition",
  "inbox.jira.move": "jira-board-move",
};
const actions = new Set([
  ...Object.keys(DIRECT),
  "inbox.providers.list",
  "inbox.details",
  "inbox.thread",
  "inbox.comment",
  "inbox.reviewContext",
  "inbox.review",
  "inbox.prAction",
  "inbox.result",
]);
export const isRoomInboxAction = (action: string) => actions.has(action);

/** Native owns credential snapshots, exact record discovery, review and physical I/O. */
export class AssistantRoomInbox {
  private readonly active = new Map<string, { signature: string; result: Promise<unknown> }>();
  constructor(
    private readonly ports: {
      read(key: string): Promise<Receipt | undefined>;
      write(key: string, receipt: Receipt): Promise<void>;
      execute(
        input: Record<string, unknown>,
        source: RoomInboxSource,
        authorized: () => Promise<boolean>,
      ): Promise<unknown>;
    },
  ) {}

  async call(
    action: string,
    input: Record<string, unknown>,
    source: RoomInboxSource,
    requestId: string,
    authorized: () => Promise<boolean>,
  ) {
    if (
      !actions.has(action) ||
      !source.environmentId ||
      !source.threadId ||
      !source.deviceHash ||
      (source.projectId === undefined) !== (source.projectCwd === undefined) ||
      source.projectId === "" ||
      source.projectCwd === "" ||
      !(await authorized())
    )
      throw new Error("Room Inbox source unavailable.");
    const originalId = String(input.requestId ?? "");
    if (
      !originalId ||
      originalId.length > 200 ||
      originalId.includes("\0") ||
      (action !== "inbox.result" && originalId !== requestId)
    )
      throw new Error("Inbox original operation identity changed.");
    const key = `room-inbox:${createHash("sha256")
      .update(JSON.stringify([source.environmentId, source.threadId, source.projectId, originalId]))
      .digest("hex")}`;
    const currentResult = async (receipt: Receipt) => {
      if (!(await authorized())) throw new Error("Room Inbox authority changed.");
      if (
        ["environmentId", "threadId", "projectId", "projectCwd", "deviceHash"].some(
          (field) =>
            receipt.source[field as keyof RoomInboxSource] !==
            source[field as keyof RoomInboxSource],
        )
      )
        throw new Error("Original Inbox source identity changed.");
      if (receipt.state === "failed")
        return { requestId: originalId, state: "failed", error: receipt.error ?? "" };
      if (receipt.state !== "completed") return { requestId: originalId, state: "uncertain" };
      if (receipt.direct)
        return { requestId: originalId, state: "completed", result: receipt.result };
      const proof =
        receipt.accountProof ?? (receipt.result as { accountProof?: unknown })?.accountProof;
      if (typeof proof !== "string" || !proof)
        throw new Error("Refresh the original provider discovery; account source is unavailable.");
      const checked = await this.ports.execute(
        {
          requestId,
          provider: receipt.provider,
          accountProof: proof,
          operation: { action: "source-check", cwd: source.projectCwd ?? "" },
        },
        source,
        authorized,
      );
      if (
        !checked ||
        typeof checked !== "object" ||
        Array.isArray(checked) ||
        Object.keys(checked).length !== 1 ||
        (checked as { current?: unknown }).current !== true
      )
        throw new Error("Room Inbox account source could not be verified.");
      if (!(await authorized())) throw new Error("Room Inbox authority changed.");
      return { requestId: originalId, state: "completed", result: receipt.result };
    };
    if (action === "inbox.result") {
      const receipt = await this.ports.read(key);
      return receipt ? currentResult(receipt) : { requestId: originalId, state: "unknown" };
    }
    const item = input.item as { provider?: unknown; projectPath?: unknown } | undefined;
    if (item?.projectPath !== undefined && item.projectPath !== source.projectCwd)
      throw new Error("Inbox record belongs to another project.");
    const direct = DIRECT[action];
    const provider = direct
      ? direct === "providers"
        ? "all"
        : "jira"
      : action === "inbox.providers.list"
        ? input.provider
        : item?.provider;
    if (provider !== "github" && provider !== "jira" && provider !== "all")
      throw new Error("Choose the GitHub or Jira provider for this Room request.");
    if (direct && input.accountProof !== undefined)
      throw new Error("This Room Inbox request takes no accountProof.");
    const projectId = source.projectId ?? "room-global";
    const cwd = source.projectCwd ?? "";
    const board = direct?.startsWith("jira-") === true;
    const operation = parseRemoteInboxOperation(
      direct === "providers"
        ? { action: "providers" }
        : direct
          ? { ...input, projectId, action: direct }
          : {
              ...input,
              ...(item ? { item: { ...item, projectPath: cwd } } : {}),
              ...(source.projectId || item ? { projectId } : {}),
              action:
                action === "inbox.providers.list"
                  ? "list"
                  : action === "inbox.prAction"
                    ? "pr-action"
                    : action === "inbox.reviewContext"
                      ? "review-context"
                      : action.slice(6),
              ...(action === "inbox.providers.list"
                ? {
                    query: {
                      assignedToMe: input.assignedToMe,
                      state: input.state,
                      search: input.search,
                      githubKinds: input.githubKinds,
                    },
                  }
                : {}),
            },
      source.projectId || item || board ? [{ id: projectId, cwd }] : [],
    );
    const accountProof = typeof input.accountProof === "string" ? input.accountProof : undefined;
    if (!direct && action !== "inbox.providers.list" && !accountProof)
      throw new Error("Use the accountProof returned by the original provider list.");
    const signature = createHash("sha256")
      .update(
        JSON.stringify([
          action,
          roomOperationInput(input, originalId),
          [
            source.environmentId,
            source.threadId,
            source.projectId,
            source.projectCwd,
            source.deviceHash,
          ],
        ]),
      )
      .digest("hex");
    const previous = await this.ports.read(key);
    if (previous) {
      if (previous.signature !== signature)
        throw new Error("Inbox request identity was reused with changed input.");
      return currentResult(previous);
    }
    const active = this.active.get(key);
    if (active) {
      if (active.signature !== signature)
        throw new Error("Inbox request identity was reused with changed input.");
      return { requestId: originalId, state: "uncertain" };
    }
    const work = async () => {
      const receipt: Receipt = {
        signature,
        source: { ...source },
        provider,
        ...(accountProof ? { accountProof } : {}),
        ...(direct && (source.projectId || !board) ? { direct: true as const } : {}),
        state: "pending",
      };
      await this.ports.write(key, receipt);
      try {
        if (!(await authorized())) throw new Error("Room Inbox authority changed.");
        let result = await this.ports.execute(
          { requestId: originalId, provider, operation, ...(accountProof ? { accountProof } : {}) },
          source,
          authorized,
        );
        if (!(await authorized())) throw new Error("Room Inbox authority changed.");
        if (board && !source.projectId) {
          const output = result as { accountProof?: unknown; result?: unknown } | undefined;
          if (
            typeof output?.accountProof !== "string" ||
            !output.accountProof ||
            output.result === undefined
          )
            throw new Error("Room Jira board source proof is unavailable.");
          receipt.accountProof = output.accountProof;
          result = output.result;
        }
        const completed: Receipt = { ...receipt, state: "completed", result };
        await this.ports.write(key, completed);
        return { requestId: originalId, state: "completed", result };
      } catch (reason) {
        if (READS.has(action)) {
          const error = failureMessage(reason);
          await this.ports.write(key, { ...receipt, state: "failed", error });
          return { requestId: originalId, state: "failed", error };
        }
        await this.ports.write(key, { ...receipt, state: "uncertain" });
        return { requestId: originalId, state: "uncertain" };
      }
    };
    const pending = { signature, result: work() };
    this.active.set(key, pending);
    try {
      return await pending.result;
    } finally {
      if (this.active.get(key) === pending) this.active.delete(key);
    }
  }
}
