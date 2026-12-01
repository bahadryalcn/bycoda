import type { SessionMessageAuthor } from "./session";

/**
 * One author of every kind, with and without the optional fields. The Record makes a new kind a
 * type error here until it has an example, so the tests that use it cover every kind.
 */
const examples: {
  [Kind in SessionMessageAuthor["kind"]]: (SessionMessageAuthor & { kind: Kind })[];
} = {
  "assistant-room": [
    {
      kind: "assistant-room",
      name: "Assistant",
      threadId: "room",
      reason: "message",
      operationId: "request",
    },
  ],
  "assistant-manual": [
    {
      kind: "assistant-manual",
      name: "Assistant",
      supervisionId: "grant",
      reason: "answer",
      operationId: "request",
    },
    {
      kind: "assistant-manual",
      name: "Assistant",
      supervisionId: "grant",
      reason: "nudge",
      operationId: "request",
      activityId: "activity",
    },
  ],
  assistant: [
    {
      kind: "assistant",
      name: "Assistant",
      jobId: "job",
      reason: "steer",
      operationId: "request",
    },
    {
      kind: "assistant",
      name: "Assistant",
      jobId: "job",
      reason: "kickoff",
      operationId: "request",
      activityId: "activity",
    },
  ],
  delegation: [
    { kind: "delegation", runId: "run", title: "Check the shop", reason: "completion" },
    { kind: "delegation", runId: "run", title: "Long title ".repeat(100), reason: "message" },
  ],
  subagent: [
    {
      kind: "subagent",
      name: "Reviewer",
      blockId: "block",
      address: { harness: "claude", providerSessionId: "main", id: "agent" },
      reason: "message",
    },
  ],
  task: [{ kind: "task", id: "task", name: "Shop task", reason: "continue" }],
  automation: [
    { kind: "automation", id: "automation", name: "Nightly", reason: "Long reason ".repeat(100) },
  ],
  steward: [{ kind: "steward", id: "steward", name: "Steward", reason: "", operationId: "run" }],
  conversation: [
    {
      kind: "conversation",
      id: "source",
      name: "Long name ".repeat(100),
      reason: "message",
      operationId: "request",
    },
    { kind: "conversation", id: "source", name: "", reason: "message" },
  ],
};

export const MESSAGE_AUTHORS: SessionMessageAuthor[] = Object.values(examples).flat();
