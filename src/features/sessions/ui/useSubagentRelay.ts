import { useEffect, useRef, useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import type { Block } from "../model/session";
import type { SubagentMessageOutcome, SubagentMessageRequest } from "../model/subagentRelay";
import { savedRelays, type RelayStorage } from "../model/subagentRelayStore";

type Deliver = (message: SubagentMessageRequest) => Promise<SubagentMessageOutcome>;
type Entry = {
  draft: string;
  status?: "sending" | SubagentMessageOutcome["state"];
  /** Why the request was refused or could not be checked. */
  reason?: string;
  /** The request that may have arrived. Its text is only ever sent again with its own id. */
  pending?: SubagentMessageRequest;
  /** Typed before a saved request was found. It comes back once that request is settled. */
  later?: string;
};
const EMPTY: Entry = { draft: "" };

async function requestOutcome(
  deliver: Deliver,
  message: SubagentMessageRequest,
): Promise<SubagentMessageOutcome> {
  try {
    return await deliver(message);
  } catch (error) {
    return { state: "unknown", reason: errorText(error) };
  }
}

/** Saves the request before it is sent, unless an earlier one may still have arrived. */
async function saveFirst(
  storage: RelayStorage,
  sessionId: string,
  message: SubagentMessageRequest,
): Promise<{ earlier?: SubagentMessageRequest; failure?: string }> {
  try {
    const earlier = await storage.find(sessionId, message.blockId);
    if (!earlier) await storage.save(sessionId, message);
    return { earlier };
  } catch (error) {
    return { failure: errorText(error) };
  }
}

/**
 * Kept in the pane so closing or swapping sheets preserves each agent's draft. A request that may
 * have arrived also survives a reload, with its id.
 */
export function useSubagentRelay({
  sessionId,
  block,
  blocked,
  deliver,
  storage = savedRelays,
}: {
  sessionId: string;
  block?: Block;
  blocked: boolean;
  deliver: Deliver;
  storage?: RelayStorage;
}) {
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const entriesRef = useRef(entries);
  const blockId = block?.id;
  const key = JSON.stringify([sessionId, blockId]);
  const entry = entries[key] ?? EMPTY;
  const read = () => entriesRef.current[key] ?? EMPTY;
  const update = (value: Entry) => {
    entriesRef.current = { ...entriesRef.current, [key]: value };
    setEntries(entriesRef.current);
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads this subagent's saved request from the Host, so its text is locked after a reload.
  useEffect(() => {
    if (!blockId) return;
    let current = true;
    storage
      .find(sessionId, blockId)
      .then((pending) => {
        const shown = entriesRef.current[key] ?? EMPTY;
        if (!current || !pending || shown.pending) return;
        entriesRef.current = {
          ...entriesRef.current,
          [key]: { draft: pending.text, status: "unknown", pending, later: shown.draft },
        };
        setEntries(entriesRef.current);
      })
      // `send` reads it again and sends nothing while it cannot be read.
      .catch((error: unknown) =>
        console.warn("The saved message for a subagent could not be read", error),
      );
    return () => {
      current = false;
    };
  }, [sessionId, blockId, key, storage]);

  const request = async (message: SubagentMessageRequest, repeated: boolean) => {
    const later = read().later ?? "";
    update({ draft: message.text, status: "sending", pending: message, later });
    const outcome = await requestOutcome(deliver, message);
    if (!("reason" in outcome)) {
      storage.remove(sessionId, message.messageId);
      update({ draft: later, status: outcome.state });
    } else if (outcome.state === "refused" && !repeated) {
      storage.remove(sessionId, message.messageId);
      update({ draft: message.text, status: "refused", reason: outcome.reason });
    }
    // A refused repeat says nothing about the first request, which may still have arrived.
    else
      update({
        draft: message.text,
        status: "unknown",
        reason: outcome.reason,
        pending: message,
        later,
      });
  };
  const start = async (message: SubagentMessageRequest) => {
    update({ draft: message.text, status: "sending", pending: message });
    const { earlier, failure } = await saveFirst(storage, sessionId, message);
    if (failure !== undefined) update({ draft: message.text, status: "refused", reason: failure });
    else if (earlier)
      update({ draft: earlier.text, status: "unknown", pending: earlier, later: message.text });
    else await request(message, false);
  };
  const send = () => {
    const agentId = block?.agentRun?.address?.id;
    const { draft, pending } = read();
    if (blocked || !block || !agentId || pending || !draft.trim()) return;
    void start({ blockId: block.id, agentId, messageId: crypto.randomUUID(), text: draft });
  };
  return {
    ...entry,
    setDraft: (draft: string) => {
      if (!read().pending) update({ draft });
    },
    send,
    /** Repeats the request under its own id, so the Host adds the message at most once. */
    check: () => {
      const { pending, status } = read();
      if (pending && status === "unknown") void request(pending, true);
    },
    /** Gives up on a request that may have arrived, so a new message can be written. */
    discard: () => {
      const { pending, status, later = "" } = read();
      if (!pending || status !== "unknown") return;
      storage.remove(sessionId, pending.messageId);
      update({ draft: later });
    },
  };
}
