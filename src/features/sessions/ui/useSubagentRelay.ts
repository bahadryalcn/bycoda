import { useEffect, useRef, useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import type { Block } from "../model/session";
import type { SubagentMessageOutcome, SubagentMessageRequest } from "../model/subagentRelay";
import { relayRequests, type RelayRequests } from "../model/subagentRelaySaved";

type Deliver = (message: SubagentMessageRequest) => Promise<SubagentMessageOutcome>;
type Entry = {
  draft: string;
  status?: "sending" | "settledElsewhere" | SubagentMessageOutcome["state"];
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
  storage: RelayRequests,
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

/** The reason when the request's row may still be saved. */
async function removeFailure(
  storage: RelayRequests,
  sessionId: string,
  messageId: string,
): Promise<string | undefined> {
  try {
    await storage.remove(sessionId, messageId);
  } catch (error) {
    console.warn("A settled message for a subagent could not be removed", error);
    return errorText(error);
  }
}

/** Whether another window settled the request, or why that cannot be told. */
async function savedState(
  storage: RelayRequests,
  messageId: string,
): Promise<{ saved?: boolean; failure?: string }> {
  try {
    return { saved: await storage.isSaved(messageId) };
  } catch (error) {
    return { failure: errorText(error) };
  }
}

/**
 * Kept in the pane so closing or swapping sheets preserves each agent's draft. A request that may
 * have arrived also survives a reload, with its id. Only one window at a time sends or checks it,
 * and none does once it is settled.
 */
export function useSubagentRelay({
  sessionId,
  block,
  blocked,
  deliver,
  storage = relayRequests,
}: {
  sessionId: string;
  block?: Block;
  blocked: boolean;
  deliver: Deliver;
  storage?: RelayRequests;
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

  // Runs inside `storage.exclusive`.
  const request = async (message: SubagentMessageRequest, repeated: boolean) => {
    const { later = "" } = read();
    const outcome = await requestOutcome(deliver, message);
    const unknown = (reason: string) =>
      update({ draft: message.text, status: "unknown", reason, pending: message, later });
    if (!("reason" in outcome)) {
      // If the row stays, a check only repeats the same id, which the Host adds once.
      await removeFailure(storage, sessionId, message.messageId);
      update({ draft: later, status: outcome.state });
    } else if (outcome.state === "refused" && !repeated) {
      // A new id is only possible once no window can send this one any more.
      const failure = await removeFailure(storage, sessionId, message.messageId);
      if (failure === undefined)
        update({ draft: message.text, status: "refused", reason: outcome.reason });
      else unknown(failure);
    }
    // A refused repeat says nothing about the first request, which may still have arrived.
    else unknown(outcome.reason);
  };
  const start = async (message: SubagentMessageRequest) => {
    const { earlier, failure } = await saveFirst(storage, sessionId, message);
    if (failure !== undefined) update({ draft: message.text, status: "refused", reason: failure });
    else if (earlier)
      update({ draft: earlier.text, status: "unknown", pending: earlier, later: message.text });
    else await request(message, false);
  };
  const repeat = async (message: SubagentMessageRequest) => {
    const { saved, failure } = await savedState(storage, message.messageId);
    const { later = "" } = read();
    if (failure !== undefined)
      update({ draft: message.text, status: "unknown", reason: failure, pending: message, later });
    else if (!saved) update({ draft: later, status: "settledElsewhere" });
    else await request(message, true);
  };
  const run = (message: SubagentMessageRequest, step: typeof start) => {
    const { later } = read();
    update({ draft: message.text, status: "sending", pending: message, later });
    storage
      .exclusive(message.messageId, () => step(message))
      .catch((error: unknown) =>
        update({
          draft: message.text,
          status: "unknown",
          reason: errorText(error),
          pending: message,
          later,
        }),
      );
  };
  const send = () => {
    const agentId = block?.agentRun?.address?.id;
    const { draft, pending } = read();
    if (blocked || !block || !agentId || pending || !draft.trim()) return;
    run({ blockId: block.id, agentId, messageId: crypto.randomUUID(), text: draft }, start);
  };
  const giveUp = async (message: SubagentMessageRequest) => {
    const failure = await removeFailure(storage, sessionId, message.messageId);
    const shown = read();
    if (shown.pending?.messageId !== message.messageId || shown.status !== "unknown") return;
    update(failure === undefined ? { draft: shown.later ?? "" } : { ...shown, reason: failure });
  };
  return {
    ...entry,
    setDraft: (draft: string) => {
      if (!read().pending) update({ draft });
    },
    send,
    /**
     * Repeats the request under its own id, so the Host adds the message at most once. Sends
     * nothing when another window settled it or when that cannot be read.
     */
    check: () => {
      const { pending, status } = read();
      if (pending && status === "unknown") run(pending, repeat);
    },
    /** Gives up on a request that may have arrived, so a new message can be written. */
    discard: () => {
      const { pending, status } = read();
      if (pending && status === "unknown") void giveUp(pending);
    },
  };
}
