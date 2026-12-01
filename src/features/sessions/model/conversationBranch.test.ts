import { describe, expect, it } from "vitest";
import { DELEGATION_PARENT_KEY } from "../../../shared/model/host-contracts/delegation";
import { BRANCH_TITLE_MARK, branchBlockedReason, branchTitle } from "./conversationBranch";
import { formatSessionTitle, newSession, type Block, type Session } from "./session";

const turn: Block[] = [
  { id: "ask", role: "user", text: "Add filters" },
  { id: "reply", role: "assistant", text: "Filters added." },
];
const source = (overrides: Partial<Session> = {}): Session => ({
  ...newSession("claude", "/shop"),
  title: formatSessionTitle("claude", "Shop search"),
  blocks: turn,
  ...overrides,
});

describe("branching a reply", () => {
  it("is offered in Host chats, with part of the history and in managed workspaces", () => {
    expect(branchBlockedReason(source(), turn)).toBeUndefined();
    expect(
      branchBlockedReason(
        source({ historyPartial: true, continuingElsewhere: true, workspaceId: "workspace" }),
        turn,
      ),
    ).toBeUndefined();
  });

  it("is not offered where other work owns the chat or its checkout was removed", () => {
    const parent = JSON.stringify({
      parentSessionId: "lead",
      runId: "run",
      kind: "subagent",
      model: "claude:test",
      startedAt: 1,
    });
    for (const owned of [
      source({ orchestrationLeadId: "lead" }),
      source({ modelSettings: { [DELEGATION_PARENT_KEY]: parent } }),
    ])
      expect(branchBlockedReason(owned, turn)).toBe("unavailable");
    expect(branchBlockedReason(source({ worktreeRemoved: true }), turn)).toBe("removed");
  });

  it("waits for the reply and its approvals", () => {
    const approval: Block = {
      id: "approval",
      role: "approval",
      text: "Run tests",
      approval: { requestId: 1 },
    };
    expect(branchBlockedReason(source(), [turn[0], approval, turn[1]])).toBe("approval");
    expect(branchBlockedReason(source(), [turn[0], { ...turn[1], streaming: true }])).toBe(
      "unavailable",
    );
    expect(branchBlockedReason(source(), [])).toBe("unavailable");
  });
});

it("marks the title once, also when a branch is branched", () => {
  const title = branchTitle(source());
  expect(title).toBe(formatSessionTitle("claude", `${BRANCH_TITLE_MARK} Shop search`));
  expect(branchTitle({ title, harness: "claude" })).toBe(title);
  expect(branchTitle({ title: "", harness: "claude" })).toBe(
    formatSessionTitle("claude", BRANCH_TITLE_MARK),
  );
});
