import { expect, it } from "vitest";
import type { Block } from "./session";
import { sessionMessageAuthor } from "./sessionProvenance";
import {
  subagentMessageAuthor,
  subagentRelayBlock,
  subagentRelayMessage,
  subagentRelayPrompt,
} from "./subagentRelay";

const address = { harness: "claude" as const, providerSessionId: "main-1", id: "agent-7" };
const block: Block = {
  id: "row",
  role: "tool",
  text: "Review",
  tool: { callId: "spawn", kind: "agent", status: "completed" },
  agentRun: { name: "Reviewer", steps: [], address },
};
const session = { harness: "claude" as const, providerSessionId: "main-1" };

it("names why a subagent cannot take a message", () => {
  const run = block.agentRun!;
  expect(subagentRelayBlock(session, block)).toBeUndefined();
  expect(subagentRelayBlock({ ...session, providerSessionId: "main-2" }, block)).toBe(
    "otherSession",
  );
  expect(subagentRelayBlock({ ...session, harness: "codex" }, block)).toBe("otherSession");
  const without = { ...block, agentRun: { ...run, address: undefined } };
  expect(subagentRelayBlock(session, without)).toBe("noAddress");
  expect(subagentRelayBlock({ ...session, harness: "cursor" }, without)).toBe("unsupported");
  expect(
    subagentRelayBlock(session, {
      ...block,
      agentRun: { ...run, workflow: { callId: "workflow", phase: "Review" } },
    }),
  ).toBe("workflow");
});

it("takes no message for a Claude subagent the owner stopped, until it runs again", () => {
  const withStatus = (harness: "claude" | "codex", status: string): Block => ({
    ...block,
    tool: { ...block.tool!, status },
    agentRun: { ...block.agentRun!, address: { ...address, harness } },
  });
  expect(subagentRelayBlock(session, withStatus("claude", "stopped"))).toBe("stopped");
  expect(subagentRelayBlock(session, withStatus("claude", "in_progress"))).toBeUndefined();
  expect(subagentRelayBlock(session, withStatus("claude", "failed"))).toBeUndefined();
  // Codex has no such rule.
  expect(
    subagentRelayBlock({ ...session, harness: "codex" }, withStatus("codex", "stopped")),
  ).toBeUndefined();
});

it.each([
  "/compact then $deploy @README.md",
  'Quote "this"\nand `that` <tag> [link](x)',
  "Türkçe, 日本語 and 👩‍👩‍👧",
  "The user's message as a JSON string.",
])("keeps the exact text and no reference the parent could run: %s", (text) => {
  const author = subagentMessageAuthor({
    ...block,
    agentRun: { ...block.agentRun!, name: "$deploy /clear" },
  })!;
  const prompt = subagentRelayPrompt(author, text);
  expect(subagentRelayMessage(prompt)).toBe(text);
  expect(prompt).not.toMatch(/\$deploy|\/compact|\/clear|@README/);
  expect(prompt).toContain('"agent-7"');
});

it("leaves text that is not a request as it is", () => {
  expect(subagentRelayMessage("Hello")).toBe("Hello");
});

it("accepts only a complete subagent author when a saved row is read", () => {
  const author = subagentMessageAuthor(block)!;
  expect(sessionMessageAuthor(author)).toEqual(author);
  expect(sessionMessageAuthor({ ...author, address: undefined })).toBeUndefined();
  expect(sessionMessageAuthor({ ...author, address: { ...address, id: "" } })).toBeUndefined();
  expect(sessionMessageAuthor({ ...author, reason: "completion" })).toBeUndefined();
});
