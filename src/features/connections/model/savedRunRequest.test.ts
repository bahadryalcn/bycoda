import { expect, it } from "vitest";
import type { UserQuestionPrompt } from "../../../shared/model/userQuestion";
import type { HostCommand, HostSession } from "./protocol";
import { questionReplyText, savedRunRequest, savedSendState } from "./savedRunRequest";

const answer = {
  type: "answer",
  commandId: "c",
  sessionId: "s",
  runId: "run",
  requestId: 3,
  reply: { kind: "answered", answers: { first: ["yes"] } },
} as HostCommand;
const approve = {
  type: "approve",
  commandId: "c",
  sessionId: "s",
  runId: "run",
  requestId: 3,
  decision: "allow",
} as HostCommand;
const cancel = { type: "cancel", commandId: "c", sessionId: "s", runId: "run" } as HostCommand;

function host(
  state: Partial<Pick<HostSession, "status" | "runId">> = {},
  question?: Partial<UserQuestionPrompt>,
) {
  return {
    status: "running",
    runId: "run",
    ...state,
    session: {
      id: "s",
      ...(question
        ? { pendingQuestion: { requestId: 3, questions: [{ id: "first" }], ...question } }
        : {}),
    },
  } as HostSession;
}

it("requires a committed user block in the same chat and authority to confirm a saved send", () => {
  const send = {
    type: "send",
    commandId: "msg",
    sessionId: "s",
    text: "same",
    authorityGeneration: 2,
  } as const;
  const snapshot = { ...host({ status: "idle" }), authorityGeneration: 2 };
  const block = { id: "msg", role: "user", text: "same" } as const;
  snapshot.session.blocks = [{ ...block, id: "other" }];
  expect(savedSendState(send, snapshot)).toBe("idle");
  snapshot.session.blocks = [{ ...block, draft: true }];
  expect(savedSendState(send, snapshot)).toBeUndefined();
  snapshot.session.blocks = [{ ...block, role: "assistant" }];
  expect(savedSendState(send, snapshot)).toBeUndefined();
  snapshot.session.blocks = [block];
  expect(savedSendState(send, snapshot)).toBe("delivered");
  expect(savedSendState({ ...send, sessionId: "other" }, snapshot)).toBeUndefined();
  expect(savedSendState(send, { ...snapshot, authorityGeneration: 3 })).toBeUndefined();
  expect(savedSendState(send, undefined)).toBeUndefined();
  expect(
    savedSendState({ ...send, commandId: "request-" + "a".repeat(64) }, snapshot),
  ).toBeUndefined();
});

it.each([answer, approve, cancel])("is over once its run ended or was replaced: $type", (saved) => {
  expect(savedRunRequest(saved, host({ status: "idle" }, {}))).toBe("over");
  expect(savedRunRequest(saved, host({ status: "interrupted" }))).toBe("over");
  expect(savedRunRequest(saved, host({ runId: "newer" }, {}))).toBe("over");
});

it("is over when its question was resolved or another one is open", () => {
  expect(savedRunRequest(answer, host())).toBe("over");
  expect(savedRunRequest(answer, host({}, { requestId: 4 }))).toBe("over");
});

it("can be sent again while its own question waits for an answer", () => {
  expect(savedRunRequest(answer, host({}, {}))).toBe("open");
  expect(savedRunRequest(answer, host({}, { delivery: "failed" }))).toBe("open");
  const skipped = { ...answer, reply: { kind: "skipped" } } as HostCommand;
  expect(savedRunRequest(skipped, host({}, {}))).toBe("open");
});

it.each(["sending", "queued", "unknown"] as const)(
  "stays unknown while the Host is delivering an answer (%s)",
  (delivery) => {
    expect(savedRunRequest(answer, host({}, { delivery }))).toBe("unknown");
  },
);

it("never fits an answer to a different question that reuses the request number", () => {
  expect(savedRunRequest(answer, host({}, { questions: [{ id: "other" }] as never }))).toBe(
    "unknown",
  );
});

it("stays unknown when the Host's state cannot prove anything", () => {
  // Still running: the approval or Stop may be on its way.
  expect(savedRunRequest(approve, host())).toBe("unknown");
  expect(savedRunRequest(cancel, host())).toBe("unknown");
  // Another conversation, and a run the Host does not name.
  expect(savedRunRequest({ ...answer, sessionId: "other" } as HostCommand, host())).toBe("unknown");
  expect(savedRunRequest(answer, host({ status: "idle", runId: undefined }))).toBe("unknown");
  // A shell command is not tied to a run.
  const shell = { type: "shell", commandId: "c", sessionId: "s", line: "ls" } as HostCommand;
  expect(savedRunRequest(shell, host({ status: "idle" }))).toBe("unknown");
});

it("keeps every choice, own answer and note readable", () => {
  expect(
    questionReplyText({
      kind: "answered",
      answers: { first: ["One", "Two"], second: [] },
      custom: { second: "My own", third: " " },
      notes: { first: "A note" },
    }),
  ).toBe("One · Two · A note · My own");
  expect(questionReplyText({ kind: "skipped" })).toBe("");
});
