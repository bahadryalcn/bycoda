import { useRef, useState } from "react";
import type { Block } from "../model/session";
import type { SubagentMessageOutcome, SubagentMessageRequest } from "../model/subagentRelay";

type Deliver = (message: SubagentMessageRequest) => Promise<SubagentMessageOutcome>;
type Entry = {
  draft: string;
  status?: "sending" | SubagentMessageOutcome["state"];
  /** Why the request was refused or could not be checked. */
  reason?: string;
  /** The request that may have arrived. Its text is only ever sent again with its own id. */
  pending?: SubagentMessageRequest;
};
const EMPTY: Entry = { draft: "" };

async function requestOutcome(
  deliver: Deliver,
  message: SubagentMessageRequest,
): Promise<SubagentMessageOutcome> {
  try {
    return await deliver(message);
  } catch (error) {
    return { state: "unknown", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Kept in the pane so closing or swapping sheets preserves each agent's draft. */
export function useSubagentRelay({
  sessionId,
  block,
  blocked,
  deliver,
}: {
  sessionId: string;
  block?: Block;
  blocked: boolean;
  deliver: Deliver;
}) {
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const entriesRef = useRef(entries);
  const key = JSON.stringify([sessionId, block?.id]);
  const entry = entries[key] ?? EMPTY;
  const read = () => entriesRef.current[key] ?? EMPTY;
  const update = (value: Entry) => {
    entriesRef.current = { ...entriesRef.current, [key]: value };
    setEntries(entriesRef.current);
  };
  const request = async (message: SubagentMessageRequest, repeated: boolean) => {
    update({ draft: message.text, status: "sending", pending: message });
    const outcome = await requestOutcome(deliver, message);
    if (!("reason" in outcome)) update({ draft: "", status: outcome.state });
    else if (outcome.state === "refused" && !repeated)
      update({ draft: message.text, status: "refused", reason: outcome.reason });
    // A refused repeat says nothing about the first request, which may still have arrived.
    else
      update({
        draft: message.text,
        status: "unknown",
        reason: outcome.reason,
        pending: message,
      });
  };
  const send = () => {
    const agentId = block?.agentRun?.address?.id;
    const { draft, pending } = read();
    if (blocked || !block || !agentId || pending || !draft.trim()) return;
    void request(
      { blockId: block.id, agentId, messageId: crypto.randomUUID(), text: draft },
      false,
    );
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
      if (read().status === "unknown") update(EMPTY);
    },
  };
}
