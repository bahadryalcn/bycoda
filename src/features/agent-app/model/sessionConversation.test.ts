import { describe, expect, it } from "vitest";
import { newSession, type Block } from "../../sessions/model/session";
import {
  subagentRelayPrompt,
  type SubagentMessageAuthor,
} from "../../sessions/model/subagentRelay";
import { sessionConversationPage } from "./sessionConversation";
import { parseLocalSessionLink } from "../../sessions/model/localSessionReference";

function conversation(blocks: Block[]) {
  return { ...newSession("codex", "/repo"), id: "target", blocks };
}

describe("sessionConversationPage", () => {
  it("returns stable exact-turn references without relaxing prose limits", () => {
    const session = conversation([
      { id: "stable-turn", role: "user", text: "U".repeat(7000) },
      { id: "private", role: "reasoning", text: "never include" },
      { id: "reply", role: "assistant", text: "A".repeat(7000) },
    ]);
    const locator = {
      kind: "host" as const,
      environmentId: "env",
      sessionId: session.id,
    };
    const page = sessionConversationPage(session, { limit: 1, maxChars: 200 }, locator);
    expect(parseLocalSessionLink(page.link!)?.locator).toEqual(locator);
    expect(parseLocalSessionLink(page.turns[0].link!)).toEqual({
      locator,
      turnId: "stable-turn",
    });
    expect(page.turns[0].user.text).toHaveLength(200);
    expect(page.turns[0].assistant?.text).toHaveLength(200);
    expect(JSON.stringify(page)).not.toContain("never include");
  });
  it("returns the newest three exchanges without tools or reasoning, then older pages", () => {
    const blocks: Block[] = [];
    for (let i = 1; i <= 5; i += 1) {
      blocks.push({ id: `u${i}`, role: "user", text: `Question ${i}` });
      blocks.push({ id: `t${i}`, role: "tool", text: "secret tool output" });
      blocks.push({
        id: `r${i}`,
        role: "reasoning",
        text: "private reasoning",
      });
      blocks.push({ id: `a${i}`, role: "assistant", text: `Answer ${i}` });
    }
    const session = conversation(blocks);
    const recent = sessionConversationPage(session);
    expect(recent.turns.map((turn) => turn.turnId)).toEqual(["u3", "u4", "u5"]);
    expect(recent.nextBefore).toBe("u3");
    expect(JSON.stringify(recent)).not.toMatch(/secret tool output|private reasoning/);
    const older = sessionConversationPage(session, {
      before: recent.nextBefore!,
      limit: 2,
    });
    expect(older.turns.map((turn) => turn.turnId)).toEqual(["u1", "u2"]);
    expect(older.nextBefore).toBeNull();
  });

  it("caps individual messages and lets a caller request a larger excerpt", () => {
    const session = conversation([
      { id: "u", role: "user", text: "U".repeat(7000) },
      { id: "a", role: "assistant", text: "A".repeat(7000) },
    ]);
    expect(sessionConversationPage(session).turns[0].assistant).toEqual({
      text: "A".repeat(1200),
      truncated: true,
    });
    expect(sessionConversationPage(session, { maxChars: 6000 }).turns[0].user.text).toHaveLength(
      6000,
    );
    expect(() => sessionConversationPage(session, { limit: 4 })).toThrow("limit");
    expect(() => sessionConversationPage(session, { before: "missing" })).toThrow("before");
  });

  it("shows a request for a subagent only as a record", () => {
    const author: SubagentMessageAuthor = {
      kind: "subagent",
      name: "Reviewer",
      blockId: "agent-row",
      address: { harness: "codex", providerSessionId: "thread-1", id: "child-1" },
      reason: "message",
    };
    const text = subagentRelayPrompt(author, "Check the shop");
    const page = sessionConversationPage(conversation([{ id: "u", role: "user", text, author }]), {
      maxChars: 6000,
    });
    expect(page.turns[0].user.text).toContain("Check the shop");
    expect(JSON.stringify(page)).not.toMatch(/Pass the user's message|child-1/);
  });

  it("omits drafts and shows the latest assistant response in each exchange", () => {
    const session = conversation([
      { id: "u", role: "user", text: "/bycoda list notes" },
      { id: "a1", role: "assistant", text: "Working" },
      { id: "a2", role: "assistant", text: "Done" },
      { id: "draft", role: "user", text: "unsent", draft: true },
    ]);
    const page = sessionConversationPage(session);
    expect(page.hasDraft).toBe(true);
    expect(page.turns).toEqual([
      {
        turnId: "u",
        user: { text: "list notes", truncated: false },
        assistant: { text: "Done", truncated: false },
        earlierAssistantMessages: 1,
      },
    ]);
  });
});
