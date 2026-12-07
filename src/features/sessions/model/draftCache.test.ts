import { describe, expect, it } from "vitest";
import {
  clearComposerDraft,
  getComposerDraft,
  getComposerMcpTags,
  discardComposerDraft,
  hasUnsentComposerDraft,
  markUnsentRow,
  resolveUnsentChats,
  setComposerDraft,
  setComposerMcpTags,
} from "./draftCache";
import { newMcpTag } from "./mcpPicker";

describe("draftCache", () => {
  it("counts a chat's unsent messages for its tab, and keeps them when the composer is emptied", () => {
    resolveUnsentChats((tab) => (tab === "shop-tab" ? ["shop-chat"] : []));
    markUnsentRow("unsent:message:shop-chat", true);
    expect(hasUnsentComposerDraft("shop-tab")).toBe(true);
    expect(hasUnsentComposerDraft("other-tab")).toBe(false);
    discardComposerDraft("shop-chat");
    expect(hasUnsentComposerDraft("shop-chat")).toBe(true);
    clearComposerDraft("shop-chat");
    expect(hasUnsentComposerDraft("shop-tab")).toBe(false);
    resolveUnsentChats(() => []);
  });

  it("returns undefined for a session that never had a draft", () => {
    expect(getComposerDraft("never-seen")).toBeUndefined();
  });

  it("gives back the last text set for a session, across separate reads", () => {
    // This is the actual bug: SessionPane used to keep the composer's text
    // in a component-local ref, so closing a session's pane (unmounting
    // SessionPane) and reopening it - a fresh component instance calling
    // getComposerDraft again - lost whatever was typed. A module-level
    // cache has to answer the same text back on a later, independent read.
    setComposerDraft("s1", "half-typed message");

    expect(getComposerDraft("s1")).toBe("half-typed message");
  });

  it("keeps drafts for different sessions apart", () => {
    setComposerDraft("s2", "draft for session two");
    setComposerDraft("s3", "draft for session three");

    expect(getComposerDraft("s2")).toBe("draft for session two");
    expect(getComposerDraft("s3")).toBe("draft for session three");
  });

  it("treats setting an empty string as clearing the draft", () => {
    setComposerDraft("s4", "something");
    setComposerDraft("s4", "");

    expect(getComposerDraft("s4")).toBeUndefined();
  });

  it("clearComposerDraft removes a stored draft", () => {
    setComposerDraft("s5", "will be cleared");
    clearComposerDraft("s5");

    expect(getComposerDraft("s5")).toBeUndefined();
  });

  it("keeps MCP tag metadata with its session draft", () => {
    const tag = newMcpTag(
      {
        provider: "codex",
        name: "docs",
        scope: "user",
        configPath: "/config.toml",
        transport: "stdio",
      },
      [],
    );
    setComposerDraft("mcp-one", `Ask ${tag.token}`);
    setComposerMcpTags("mcp-one", [tag]);
    setComposerDraft("mcp-two", "Another draft");
    expect(getComposerMcpTags("mcp-one")).toEqual([tag]);
    expect(getComposerMcpTags("mcp-two")).toEqual([]);
    setComposerDraft("mcp-one", "");
    expect(getComposerMcpTags("mcp-one")).toEqual([]);
  });
});

describe("draftCache persistence hooks", () => {
  it("restores a saved draft but never over text typed in this run", async () => {
    const { clearComposerDraft, restoreComposerDraft, getComposerDraft } =
      await import("./draftCache");
    clearComposerDraft("r1");
    expect(restoreComposerDraft("r1", { text: "saved", mcpTags: [], attachments: [] })).toBe(true);
    expect(getComposerDraft("r1")).toBe("saved");

    setComposerDraft("r2", "typed now");
    expect(restoreComposerDraft("r2", { text: "saved", mcpTags: [], attachments: [] })).toBe(false);
    expect(getComposerDraft("r2")).toBe("typed now");
  });

  it("tells subscribers which session changed, and not for no-ops", async () => {
    const { subscribeComposerDrafts } = await import("./draftCache");
    const seen: string[] = [];
    const stop = subscribeComposerDrafts((id) => seen.push(id));
    setComposerDraft("n1", "a");
    setComposerDraft("n1", "a");
    setComposerDraft("n1", "");
    setComposerDraft("n1", "");
    stop();
    setComposerDraft("n1", "b");
    expect(seen).toEqual(["n1", "n1"]);
  });

  it("tells presence listeners about typed and restored drafts", async () => {
    const {
      clearComposerDraft,
      hasUnsentComposerDraft,
      restoreComposerDraft,
      subscribeComposerDraftPresence,
    } = await import("./draftCache");
    clearComposerDraft("p1");
    let calls = 0;
    const stop = subscribeComposerDraftPresence(() => calls++);
    setComposerDraft("p1", "half");
    expect(hasUnsentComposerDraft("p1")).toBe(true);
    clearComposerDraft("p1");
    expect(hasUnsentComposerDraft("p1")).toBe(false);
    // Drafts loaded from disk skip the persistence listeners but must still reach lists.
    restoreComposerDraft("p1", { text: "saved", mcpTags: [], attachments: [] });
    expect(hasUnsentComposerDraft("p1")).toBe(true);
    stop();
    setComposerDraft("p1", "");
    expect(calls).toBe(3);
  });

  it("hands a restore notice out once", async () => {
    const { restoreComposerDraft, takeComposerNotice, clearComposerDraft } =
      await import("./draftCache");
    clearComposerDraft("m1");
    restoreComposerDraft("m1", {
      text: "x",
      mcpTags: [],
      attachments: [],
      droppedAttachments: ["lost.png"],
    });
    expect(takeComposerNotice("m1")).toContain("lost.png");
    expect(takeComposerNotice("m1")).toBeUndefined();
  });

  it("words a restore notice in the language active when it is shown, not when it was restored", async () => {
    const { setLanguagePreference } = await import("../../../shared/i18n");
    const { restoreComposerDraft, takeComposerNotice } = await import("./draftCache");
    clearComposerDraft("m2");
    await setLanguagePreference("en");
    restoreComposerDraft("m2", {
      text: "x",
      mcpTags: [],
      attachments: [],
      droppedAttachments: ["lost.png"],
    });
    try {
      await setLanguagePreference("de");
      expect(takeComposerNotice("m2")).toBe(
        "Ein Anhang aus deinem gespeicherten Entwurf ist nicht mehr verfügbar und wurde entfernt: lost.png.",
      );
    } finally {
      await setLanguagePreference("en");
    }
  });

  it("keeps the selected work mode across a remount until the draft is cleared", async () => {
    const { getComposerWorkMode, setComposerWorkMode, clearComposerDraft } =
      await import("./draftCache");
    setComposerWorkMode("w1", "plan");
    expect(getComposerWorkMode("w1")).toBe("plan");
    setComposerWorkMode("w1", undefined);
    expect(getComposerWorkMode("w1")).toBeUndefined();
    setComposerWorkMode("w1", "orchestrator");
    clearComposerDraft("w1");
    expect(getComposerWorkMode("w1")).toBeUndefined();
  });

  it("tells presence listeners only when a draft flips between empty and unsent", async () => {
    // Regression for #985: every keystroke used to notify all presence listeners,
    // which made each one rescan every open session. Only the flip should reach them.
    const { clearComposerDraft, setComposerDraftMode, subscribeComposerDraftPresence } =
      await import("./draftCache");
    clearComposerDraft("k1");
    let calls = 0;
    const stop = subscribeComposerDraftPresence(() => calls++);
    setComposerDraft("k1", "h");
    setComposerDraft("k1", "he");
    setComposerDraft("k1", "hel");
    setComposerDraftMode("k1", "save");
    expect(calls).toBe(1);
    setComposerDraft("k1", "   ");
    expect(calls).toBe(2);
    setComposerDraft("k1", "   x");
    expect(calls).toBe(3);
    stop();
  });

  it("does not count whitespace-only text as an unsent draft", async () => {
    const { clearComposerDraft, hasUnsentComposerDraft } = await import("./draftCache");
    clearComposerDraft("k2");
    setComposerDraft("k2", " \n\t ");
    expect(hasUnsentComposerDraft("k2")).toBe(false);
    clearComposerDraft("k2");
  });
});
