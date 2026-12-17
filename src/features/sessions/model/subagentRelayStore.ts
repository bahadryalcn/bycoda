import { remoteSessionFor } from "../../connections/public/connections";
import { localHostRequest } from "../../connections/public/localHost";
import { markUnsentRow, UNSENT_ROW_PREFIX } from "./draftCache";
import type { SubagentMessageRequest } from "./subagentRelay";

/**
 * Messages for subagents that may have arrived, saved on this computer's Host beside the composer
 * drafts. After a reload they can only be repeated with their own id, so the Host never adds one
 * twice. Each has its own row, so windows never overwrite each other's. They are not in the list
 * of unsent messages: that list is for messages that certainly did not go out.
 */
export type RelayStorage = {
  /** The saved request of this subagent row, if any. Rejects when it cannot be read. */
  find(sessionId: string, blockId: string): Promise<SubagentMessageRequest | undefined>;
  /** Rejects when the request may not be saved. It must not be sent then. */
  save(sessionId: string, request: SubagentMessageRequest): Promise<void>;
  /** The request is settled or given up on. A failed removal only brings it back after a reload. */
  remove(sessionId: string, messageId: string): void;
};

/** Settled here. A list that was read before its row was removed must not bring it back. */
const settled = new Set<string>();

/** Starts like the unsent rows and ends with the chat's id, so it is marked and deleted with the
 * chat. A tab id changes when the chat is opened again, so the Host's id is used. */
function rowOf(sessionId: string, messageId: string): string {
  return `${UNSENT_ROW_PREFIX}relay-${messageId}:${remoteSessionFor(sessionId) ?? sessionId}`;
}

function restoreRequest(raw: unknown): SubagentMessageRequest | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { blockId, agentId, messageId, text } = raw as Partial<
    Record<keyof SubagentMessageRequest, unknown>
  >;
  return typeof blockId === "string" &&
    typeof agentId === "string" &&
    typeof messageId === "string" &&
    typeof text === "string"
    ? { blockId, agentId, messageId, text }
    : undefined;
}

type RelayRow = { sessionId?: unknown; draft?: { relay?: unknown } };

export async function readRelayDrafts() {
  const { drafts } = await localHostRequest<{ drafts: RelayRow[] }>("composerDrafts.list", {
    scope: "unsent",
  });
  return drafts;
}

export function findSavedRelay(drafts: RelayRow[], sessionId: string, blockId: string) {
  for (const { sessionId: row, draft } of drafts) {
    const request = restoreRequest(draft?.relay);
    if (
      request?.blockId === blockId &&
      row === rowOf(sessionId, request.messageId) &&
      !settled.has(request.messageId)
    )
      return request;
  }
  return undefined;
}

export const savedRelays: RelayStorage = {
  async find(sessionId, blockId) {
    return findSavedRelay(await readRelayDrafts(), sessionId, blockId);
  },
  async save(sessionId, request) {
    const row = rowOf(sessionId, request.messageId);
    markUnsentRow(row, true);
    try {
      await localHostRequest("composerDrafts.set", { sessionId: row, draft: { relay: request } });
    } catch (error) {
      // It may have been saved after all. It is not sent, so nothing may offer it later.
      savedRelays.remove(sessionId, request.messageId);
      throw error;
    }
  },
  remove(sessionId, messageId) {
    const row = rowOf(sessionId, messageId);
    settled.add(messageId);
    markUnsentRow(row, false);
    void localHostRequest("composerDrafts.clear", { sessionId: row }).catch((error: unknown) =>
      console.warn("A settled message for a subagent could not be removed", error),
    );
  },
};
