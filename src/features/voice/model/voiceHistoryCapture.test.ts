import { expect, it } from "vitest";
import type { VoiceHistoryBinding } from "./voiceHistory";
import { scopedVoiceHistory } from "./voiceHistoryCapture";

/** One answer that names no project, in a conversation that knows a project no longer in the list. */
function shown(options: { remote: boolean; concealed: boolean }) {
  const request = async () => ({
    projects: [
      { id: "open", path: "C:/Open", name: "Open" },
      { id: "gone", path: "C:/Gone", name: "Gone" },
    ],
    messages: [
      {
        id: "answer",
        version: 1,
        threadId: "thread",
        role: "assistant" as const,
        via: "text" as const,
        text: "It costs five.",
        createdAt: 1,
        updatedAt: 1,
        jobIds: [],
        unverifiedToolContext: true,
        visibilityProjectIds: ["open"],
      },
    ],
  });
  const binding = scopedVoiceHistory(
    { request, remote: options.remote } as unknown as VoiceHistoryBinding,
    true,
    ["C:/Open"],
    () => ["C:/Open"],
    () => false,
    () => options.concealed,
  );
  return binding
    .request({
      op: "threads.send",
      via: "text",
      threadId: "thread",
      text: "What does it cost?",
      idempotencyKey: "request",
    })
    .then((result) => ({
      ids: result.messages?.map((message) => message.id),
      withheld: binding.withheld?.(result),
    }));
}

it("shows an unproven answer beside a project that is only gone, unless one is hidden", async () => {
  expect(await shown({ remote: false, concealed: false })).toEqual({
    ids: ["answer"],
    withheld: false,
  });
  // The caller can tell this from an assistant that did not answer.
  expect(await shown({ remote: false, concealed: true })).toEqual({ ids: [], withheld: true });
});

it("does not judge another computer by what this one hides", async () => {
  expect((await shown({ remote: true, concealed: false })).ids).toEqual([]);
});
