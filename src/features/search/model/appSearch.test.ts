import { describe, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import {
  conversationRowsFrom,
  filterHitsByProject,
  flattenGrouped,
  groupHits,
  groupHitsWithCounts,
  hitsFromContentMatches,
  hitsFromSessionSearch,
  mergeHits,
  recencyBonus,
  searchConversationTitles,
  searchRecentProjects,
  searchSessionMessages,
  snippetAround,
  type AppSearchHit,
} from "./appSearch";

function summary(id: string, cwd: string, title: string, updatedAt = 1): SessionSummary {
  return {
    id,
    cwd,
    harness: "cursor",
    model: "gpt-5",
    runtimeMode: "supervised",
    title,
    createdAt: updatedAt,
    updatedAt,
    additions: 0,
    deletions: 0,
  };
}

describe("snippetAround", () => {
  it("keeps a short string", () => {
    expect(snippetAround("hello world", "hello")).toBe("hello world");
  });

  it("trims around a later match", () => {
    const text = `${"alpha ".repeat(20)}sidebar chips ${"omega ".repeat(20)}`;
    const snippet = snippetAround(text, "sidebar");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet).toContain("sidebar chips");
  });

  it("aligns offsets after 60 Turkish dotted prefixes and matches both directions", () => {
    const text = `${"İstanbul ".repeat(60)}target_token trailing`;
    const snippet = snippetAround(text, "target_token");
    expect(snippet).toContain("target_token");
    expect(snippetAround("İstanbul merkez", "istanbul")).toBe("İstanbul merkez");
    expect(snippetAround("istanbul merkez", "İstanbul")).toBe("istanbul merkez");
  });
});

describe("loaded result limits", () => {
  const content: AppSearchHit[] = Array.from({ length: 49 }, (_, index) => ({
    id: `content:/repo/file:${index + 1}`,
    kind: "content",
    path: "/repo/file",
    relative: "file",
    name: "file",
    line: index + 1,
    column: 1,
    preview: "needle",
  }));

  it("includes another file before repeated lines fill All without changing Files order", () => {
    const other = { ...content[0], id: "other", path: "/repo/other" };
    const rows = [...content, other];
    const result = groupHitsWithCounts(rows, "all");
    expect(result.grouped.content[1]).toBe(other);
    expect(result.counts.content).toEqual({ available: 50, shown: 12, omitted: 38 });
    expect(groupHits(rows, "files").content[1]).toBe(content[1]);
  });

  it("reports local omissions below a backend cap without changing exact locations", () => {
    const result = groupHitsWithCounts(content, "files");
    expect(result.counts.content).toEqual({ available: 49, shown: 48, omitted: 1 });
    expect(result.omitted).toBe(1);
    expect(result.grouped.content[47]).toMatchObject({ path: "/repo/file", line: 48, column: 1 });
    expect(groupHits(content, "files")).toEqual(result.grouped);
  });

  it("does not describe intentionally excluded categories as omitted results", () => {
    const result = groupHitsWithCounts(content, "projects");
    expect(result.counts.content).toEqual({ available: 0, shown: 0, omitted: 0 });
    expect(result.omitted).toBe(0);
    expect(flattenGrouped(result.grouped)).toEqual([]);
  });
});

describe("searchConversationTitles", () => {
  it("puts an exact project and literal file content ahead of scattered title letters", () => {
    const titles = searchConversationTitles(
      [summary("s", "/repo", "Büyük ekran kod inceleme raporu")],
      "bekir",
    );
    expect(titles).toHaveLength(1);
    const projects = searchRecentProjects([{ path: "/repo/BEKİR", openedAt: 1 }], "bekir", {});
    const rows = groupHits(
      [
        ...titles,
        ...projects,
        ...hitsFromContentMatches([
          { path: "/repo/a", relative: "a", line: 1, column: 1, preview: "bekir" },
        ]),
      ],
      "all",
    );
    expect(flattenGrouped(rows, "bekir").map((hit) => hit.kind)).toEqual([
      "project",
      "content",
      "conversation",
    ]);
  });

  it("keeps a literal Turkish title above a more recent fuzzy match", () => {
    const hits = searchConversationTitles(
      [summary("recent", "/repo", "Bek ir", Date.now()), summary("exact", "/repo", "BEKİR")],
      "bekir",
    );
    expect(hits[0]).toMatchObject({ sessionId: "exact", positions: [0, 1, 2, 3, 4] });
  });

  it("still finds a provider prefix hidden from the display title", () => {
    const hits = searchConversationTitles(
      [{ id: "s", cwd: "/tmp", harness: "cursor", title: "cursor · Fix sidebar", updatedAt: 1 }],
      "cursor",
    );
    expect(hits).toMatchObject([{ sessionId: "s", title: "Fix sidebar", positions: [] }]);
  });

  it("fuzzy-matches display titles", () => {
    const hits = searchConversationTitles(
      [
        {
          id: "s1",
          cwd: "/tmp/a",
          harness: "cursor",
          title: "cursor · Fix sidebar search",
          updatedAt: 10,
        },
        {
          id: "s2",
          cwd: "/tmp/a",
          harness: "cursor",
          title: "cursor · Unrelated",
          updatedAt: 11,
        },
      ],
      "side srch",
    );
    expect(hits.map((hit) => hit.sessionId)).toEqual(["s1"]);
    expect(hits[0]?.title).toBe("Fix sidebar search");
  });
});

describe("searchSessionMessages", () => {
  it("finds matching user and assistant text", () => {
    const session = newSession("cursor", "/tmp/a");
    session.blocks = [
      { id: "u1", role: "user", text: "Please search the sidebar filter chips" },
      { id: "a1", role: "assistant", text: "Opening the explorer next." },
      { id: "r1", role: "reasoning", text: "sidebar internals" },
    ];
    const hits = searchSessionMessages(
      [
        {
          id: session.id,
          cwd: session.cwd,
          harness: session.harness,
          title: session.title,
          updatedAt: 1,
          blocks: session.blocks,
        },
      ],
      "sidebar",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.blockId).toBe("u1");
    expect(hits[0]?.preview.toLowerCase()).toContain("sidebar");
  });

  it("matches Turkish text in both directions and aligns positions after 60 dotted prefixes", () => {
    const session = newSession("cursor", "/tmp/a");
    session.blocks = [
      { id: "tr", role: "user", text: "İstanbul için not" },
      { id: "ascii", role: "assistant", text: "istanbul icin not" },
      { id: "long", role: "assistant", text: `${"İstanbul ".repeat(60)}target_token end` },
    ];
    const input = [
      {
        id: session.id,
        cwd: session.cwd,
        harness: session.harness,
        title: session.title,
        updatedAt: 1,
        blocks: session.blocks,
      },
    ];
    expect(searchSessionMessages(input, "istanbul").map((hit) => hit.blockId)).toEqual([
      "tr",
      "ascii",
      "long",
    ]);
    expect(searchSessionMessages(input, "İstanbul").map((hit) => hit.blockId)).toEqual([
      "tr",
      "ascii",
      "long",
    ]);
    const [longHit] = searchSessionMessages(input, "target_token");
    expect(longHit?.preview).toContain("target_token");
    expect(longHit?.positions?.map((pos) => longHit.preview[pos]).join("")).toBe("target_token");
  });
});

describe("searchRecentProjects", () => {
  it("reads labels once for all candidates and searches their display names", () => {
    const data: Record<string, string> = {
      "bycoda:tab-group:labels": JSON.stringify({ "/work/b": "Alias" }),
      "bycoda:tab-group:key-version": "2",
    };
    const getItem = vi.fn((key: string) => data[key] ?? null);
    vi.stubGlobal("localStorage", { getItem });
    try {
      const recents = ["a", "b", "c", "d"].map((name) => ({ path: `/work/${name}`, openedAt: 1 }));
      const hits = searchRecentProjects(recents, "alias");
      expect(hits).toMatchObject([{ path: "/work/b", name: "Alias", positions: [0, 1, 2, 3, 4] }]);
      // The cached reader checks the key once and parses it once on a miss, never per candidate.
      expect(
        getItem.mock.calls.filter(([key]) => key === "bycoda:tab-group:labels").length,
      ).toBeLessThanOrEqual(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("matches project folder names", () => {
    const hits = searchRecentProjects(
      [
        { path: "/Users/me/code/agent-terminal", openedAt: 2 },
        { path: "/Users/me/code/other", openedAt: 1 },
      ],
      "agent term",
    );
    expect(hits.map((hit) => hit.name)).toEqual(["agent-terminal"]);
  });
});

describe("merge and group", () => {
  it("dedupes by id and keeps the higher score", () => {
    const low: AppSearchHit = {
      id: "conversation:s1",
      kind: "conversation",
      sessionId: "s1",
      cwd: "/tmp/a",
      harness: "cursor",
      title: "One",
      updatedAt: 1,
      score: 4,
      positions: [],
    };
    const high = { ...low, score: 20, title: "Better" };
    const merged = mergeHits([low], [high]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ title: "Better", score: 20 });
  });

  it("keeps message positions paired strictly with the winning snippet in mergeHits", () => {
    const live: AppSearchHit = {
      id: "message:s1:b1",
      kind: "message",
      sessionId: "s1",
      cwd: "/tmp/a",
      harness: "cursor",
      title: "One",
      updatedAt: 1,
      blockId: "b1",
      role: "assistant",
      preview: "live snippet alpha",
      positions: [13, 14, 15, 16, 17],
      score: 20,
    };
    const hostDifferent: AppSearchHit = {
      ...live,
      preview: "alpha ... beta",
      positions: [0, 1, 2, 3, 4, 10, 11, 12, 13],
      score: 16,
    };
    const [winnerLive] = mergeHits([live], [hostDifferent]);
    expect(winnerLive).toMatchObject({
      preview: "live snippet alpha",
      positions: [13, 14, 15, 16, 17],
    });

    const hostWins: AppSearchHit = { ...hostDifferent, score: 30 };
    const [winnerHost] = mergeHits([live], [hostWins]);
    expect(winnerHost).toMatchObject({
      preview: "alpha ... beta",
      positions: [0, 1, 2, 3, 4, 10, 11, 12, 13],
    });

    const sameSnippetNoPos: AppSearchHit = {
      ...hostDifferent,
      positions: undefined,
      score: 25,
    };
    const [winnerSame] = mergeHits([sameSnippetNoPos], [hostDifferent]);
    expect(winnerSame).toMatchObject({
      preview: "alpha ... beta",
      positions: [0, 1, 2, 3, 4, 10, 11, 12, 13],
    });
  });

  it("limits each section for the all scope", () => {
    const files = Array.from({ length: 20 }, (_, index) => ({
      id: `file:${index}`,
      kind: "file" as const,
      path: `/tmp/a/${index}.ts`,
      relative: `${index}.ts`,
      name: `${index}.ts`,
      score: 10,
      positions: [],
    }));
    const grouped = groupHits(files, "all");
    expect(grouped.files).toHaveLength(10);
    expect(flattenGrouped(grouped)).toHaveLength(10);
  });

  it("hides non-file hits in the files scope", () => {
    const grouped = groupHits(
      [
        {
          id: "project:/tmp/a",
          kind: "project",
          path: "/tmp/a",
          name: "a",
          score: 10,
          positions: [],
        },
        {
          id: "file:1",
          kind: "file",
          path: "/tmp/a/one.ts",
          relative: "one.ts",
          name: "one.ts",
          score: 8,
          positions: [],
        },
      ],
      "files",
    );
    expect(grouped.projects).toHaveLength(0);
    expect(grouped.files).toHaveLength(1);
  });
});

describe("hitsFromSessionSearch", () => {
  it("normalizes harness titles", () => {
    const hits = hitsFromSessionSearch([
      {
        kind: "conversation",
        sessionId: "s1",
        cwd: "/tmp/a",
        harness: "cursor",
        title: "cursor · Fix search",
        updatedAt: 1,
        preview: "",
      },
      {
        kind: "message",
        sessionId: "s1",
        cwd: "/tmp/a",
        harness: "cursor",
        title: "cursor · Fix search",
        updatedAt: 1,
        blockId: "u1",
        role: "user",
        preview: "search chips",
      },
    ]);
    expect(hits[0]).toMatchObject({
      kind: "conversation",
      title: "Fix search",
    });
    expect(hits[1]).toMatchObject({
      kind: "message",
      blockId: "u1",
      preview: "search chips",
    });
  });
});

describe("hitsFromContentMatches", () => {
  it("keeps line and preview", () => {
    const hits = hitsFromContentMatches([
      {
        path: "/tmp/a/App.tsx",
        relative: "src/App.tsx",
        line: 12,
        column: 4,
        preview: "const searchOpen = true;",
      },
    ]);
    expect(hits[0]).toMatchObject({
      kind: "content",
      name: "App.tsx",
      line: 12,
      preview: "const searchOpen = true;",
    });
  });
});

describe("conversationRowsFrom", () => {
  it("excludes archived history even when the conversation is still loaded", () => {
    const archived = { ...summary("archived", "/repo", "needle archived"), archived: true };
    const live = newSession("cursor", "/repo");
    live.id = archived.id;
    live.title = "needle live title";
    const visible = summary("visible", "/repo", "needle visible");

    expect(conversationRowsFrom([archived, visible], [live]).map((row) => row.id)).toEqual([
      "visible",
    ]);
  });

  it("prefers live session titles over history", () => {
    const live = newSession("cursor", "/tmp/a");
    live.id = "s1";
    live.title = "cursor · Live title";
    const rows = conversationRowsFrom([summary("s1", "/tmp/a", "cursor · Old title", 5)], [live]);
    expect(rows).toEqual([expect.objectContaining({ id: "s1", title: "cursor · Live title" })]);
  });

  it("gives a live session without history no wall-clock recency", () => {
    const live = newSession("cursor", "/repo");
    live.id = "unsaved";
    const [row] = conversationRowsFrom([], [live]);
    expect(row.updatedAt).toBe(0);
    expect(recencyBonus(row.updatedAt)).toBe(0);
    expect(conversationRowsFrom([], [live])[0].updatedAt).toBe(row.updatedAt);
  });

  it("uses a live session's own recorded timestamp when history lacks it", () => {
    const live = newSession("cursor", "/repo");
    live.id = "unsaved";
    live.blocks = [
      { id: "b1", role: "system", text: "", statusRunningSince: 1_600_000_000_000 },
      { id: "b2", role: "assistant", text: "", turnStoppedAt: 1_700_000_000_000 },
    ];
    const [row] = conversationRowsFrom([], [live]);
    expect(row.updatedAt).toBe(1_700_000_000_000);
  });

  it("keeps history recency for a live session that has a history row", () => {
    const live = newSession("cursor", "/repo");
    live.id = "s1";
    live.blocks = [{ id: "b1", role: "assistant", text: "", turnStoppedAt: 1_800_000_000_000 }];
    const [row] = conversationRowsFrom([summary("s1", "/repo", "Saved", 42)], [live]);
    expect(row.updatedAt).toBe(42);
  });
});

describe("filterHitsByProject", () => {
  it("keeps current-project conversations", () => {
    const hits: AppSearchHit[] = [
      {
        id: "conversation:s1",
        kind: "conversation",
        sessionId: "s1",
        cwd: "/tmp/a",
        harness: "cursor",
        title: "A",
        updatedAt: 1,
        score: 1,
        positions: [],
      },
      {
        id: "conversation:s2",
        kind: "conversation",
        sessionId: "s2",
        cwd: "/tmp/b",
        harness: "cursor",
        title: "B",
        updatedAt: 1,
        score: 1,
        positions: [],
      },
    ];
    expect(filterHitsByProject(hits, "/tmp/a").map((hit) => hit.id)).toEqual(["conversation:s1"]);
  });
});
