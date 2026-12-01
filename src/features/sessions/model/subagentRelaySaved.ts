import { errorText } from "../../../shared/lib/errors";
import { localHostRequest } from "../../connections/public/localHost";
import { markUnsentRow, UNSENT_ROW_PREFIX } from "./draftCache";
import { savedRelays, type RelayStorage } from "./subagentRelayStore";

/**
 * The saved requests as all windows of this computer share them. The window that settles a
 * request removes its row, and no other window may send that request afterwards. A row is found
 * by its request's id: a tab that was closed or cleared no longer says which chat it was in.
 */
export type RelayRequests = Omit<RelayStorage, "remove"> & {
  /** Whether no window has settled it yet. Rejects when the rows cannot be read. */
  isSaved(messageId: string): Promise<boolean>;
  /** Rejects when the row may still be there. Another window could then still send it. */
  remove(sessionId: string, messageId: string): Promise<void>;
  /** Runs one step of a request at a time, so a check waits until a running send is settled. */
  exclusive(messageId: string, step: () => Promise<void>): Promise<void>;
};

const RELAY_ROW = `${UNSENT_ROW_PREFIX}relay-`;
/** The rows this window has seen. When one is gone, another window settled it. */
const seen = new Set<string>();

async function relayRows(): Promise<string[]> {
  const { drafts } = await localHostRequest<{ drafts: { sessionId?: unknown }[] }>(
    "composerDrafts.list",
  );
  const rows = new Set(
    drafts.flatMap(({ sessionId: row }) =>
      typeof row === "string" && row.startsWith(RELAY_ROW) ? [row] : [],
    ),
  );
  for (const row of [...seen])
    if (!rows.has(row)) {
      seen.delete(row);
      markUnsentRow(row, false);
    }
  for (const row of rows) seen.add(row);
  return [...rows];
}

const rowsOf = async (messageId: string) =>
  (await relayRows()).filter((row) => row.startsWith(`${RELAY_ROW}${messageId}:`));

export const relayRequests: RelayRequests = {
  find: async (sessionId, blockId) => {
    // Also takes away the marks of requests that another window settled.
    await relayRows();
    return savedRelays.find(sessionId, blockId);
  },
  async save(sessionId, request) {
    try {
      await savedRelays.save(sessionId, request);
    } catch (error) {
      // It may have been saved after all, under a chat this tab no longer names.
      await relayRequests
        .remove(sessionId, request.messageId)
        .catch((reason: unknown) =>
          console.warn("An unsent message for a subagent could not be removed", errorText(reason)),
        );
      throw error;
    }
  },
  isSaved: async (messageId) => (await rowsOf(messageId)).length > 0,
  async remove(sessionId, messageId) {
    // Keeps an older list in this window from bringing it back.
    savedRelays.remove(sessionId, messageId);
    for (const row of await rowsOf(messageId)) {
      await localHostRequest("composerDrafts.clear", { sessionId: row });
      seen.delete(row);
      markUnsentRow(row, false);
    }
  },
  async exclusive(messageId, step) {
    if (typeof navigator === "undefined" || !navigator.locks) return step();
    let entered = false;
    try {
      await navigator.locks.request(`bycoda.subagent-relay:${messageId}`, () => {
        entered = true;
        return step();
      });
    } catch (error) {
      // Without locks the step still runs, but a step that failed is never repeated.
      if (entered) throw error;
      await step();
    }
  },
};
