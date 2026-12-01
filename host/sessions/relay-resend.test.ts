import { expect, it } from "vitest";
import type { Block } from "../../src/features/sessions/model/session";
import {
  subagentMessageAuthor,
  subagentRelayPrompt,
} from "../../src/features/sessions/model/subagentRelay";
import { HostDomainRefusalError } from "../domains/context";
import { refuseRelayResend } from "./relay-resend";

const agent: Block = {
  id: "agent-row",
  role: "tool",
  text: "Review",
  tool: { callId: "spawn", kind: "agent", status: "completed" },
  agentRun: {
    name: "Reviewer",
    steps: [],
    address: { harness: "codex", providerSessionId: "thread-1", id: "child-1" },
  },
};
const author = subagentMessageAuthor(agent)!;
const request = subagentRelayPrompt(author, "Check the shop");
const blocks: Block[] = [agent, { id: "sent", role: "user", text: request, author }];

it.each([request, `${request}\n\nAlso check the cart`, `First\n\n${request}`])(
  "refuses the text an older phone's Retry sends as the owner's",
  (text) => {
    expect(() => refuseRelayResend(text, { blocks })).toThrow(HostDomainRefusalError);
  },
);

it("accepts the owner's own text, also when it quotes a part of the request", () => {
  for (const text of ["Check the shop", request.split("\n\n").at(-1)!])
    expect(() => refuseRelayResend(text, { blocks })).not.toThrow();
  // Not this chat's request.
  expect(() => refuseRelayResend(request, { blocks: [agent] })).not.toThrow();
});
