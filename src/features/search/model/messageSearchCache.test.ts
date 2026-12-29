import { describe, expect, it } from "vitest";
import { SessionMessageSearch } from "./appSearch";
import { registerStreamingTextUpdate } from "../../sessions/model/stableBlocks";
import type { Block } from "../../sessions/model/session";

const session = (blocks: Block[]) => ({
  id: "s",
  cwd: "/project",
  harness: "codex" as const,
  title: "Search",
  updatedAt: 1,
  blocks,
});

describe("incremental message search", () => {
  it("skips excluded blocks on refinement and restores them on backspace", () => {
    let visits = 0;
    const other: Block = {
      id: "other",
      text: "other",
      get role() {
        visits++;
        return "assistant" as const;
      },
    };
    const rows = [session([other, { id: "target", role: "user", text: "test" }])];
    const search = new SessionMessageSearch();
    const ids = (query: string) => search.search(rows, query).map((hit) => hit.blockId);
    expect(ids("te")).toEqual(["target"]);
    const initial = visits;
    expect(ids("TEST")).toEqual(["target"]);
    expect(ids("testing")).toEqual([]);
    expect(visits).toBe(initial);
    const appended: Block = { id: "new", role: "user", text: "testing again" };
    expect(search.search([session([...rows[0].blocks, appended])], "testing again")).toMatchObject([
      { blockId: "new" },
    ]);
    expect(ids("t")).toEqual(["other", "target"]);
    expect(ids("other")).toEqual(["other"]);
  });
  it("does not read unchanged historical text again during streaming", () => {
    let reads = 0;
    const history = Array.from({ length: 200 }, (_, index) => ({
      id: `history-${index}`,
      role: "assistant" as const,
      get text() {
        reads++;
        return "unchanged history";
      },
    }));
    const tail: Block = { id: "tail", role: "assistant", text: "waiting", streaming: true };
    const initial = [...history, tail];
    const search = new SessionMessageSearch();
    expect(search.search([session(initial)], "target")).toEqual([]);
    const initialReads = reads;
    const next = [...history, { ...tail, text: "target" }];
    registerStreamingTextUpdate(initial, next, initial.length - 1);
    expect(search.search([session(next)], "target").map((hit) => hit.blockId)).toEqual(["tail"]);
    expect(reads).toBe(initialReads);
    const final = [...history, { ...tail, text: "no match now" }];
    registerStreamingTextUpdate(next, final, next.length - 1);
    expect(search.search([session(final)], "target")).toEqual([]);
    expect(reads).toBe(initialReads);
  });

  it("reconciles edits, insertions, deletions and query changes", () => {
    const search = new SessionMessageSearch();
    const a: Block = { id: "a", role: "user", text: "alpha" };
    const b: Block = { id: "b", role: "assistant", text: "beta" };
    expect(search.search([session([a, b])], "alpha").map((hit) => hit.blockId)).toEqual(["a"]);
    const edited = { ...b, text: "alpha beta" };
    expect(search.search([session([a, edited])], "alpha").map((hit) => hit.blockId)).toEqual([
      "a",
      "b",
    ]);
    expect(search.search([session([edited])], "alpha").map((hit) => hit.blockId)).toEqual(["b"]);
    expect(search.search([session([edited, a])], "beta").map((hit) => hit.blockId)).toEqual(["b"]);
    expect(search.search([], "beta")).toEqual([]);
    expect(
      search.search([session([{ ...a, text: "beta" }])], "beta").map((hit) => hit.blockId),
    ).toEqual(["a"]);
  });

  it("uses current session metadata for cached matches", () => {
    const search = new SessionMessageSearch();
    const current = session([{ id: "a", role: "assistant", text: "target" }]);
    search.search([current], "target");
    const result = search.search(
      [{ ...current, title: "Renamed", cwd: "/new", updatedAt: 100 }],
      "target",
    );
    expect(result[0]).toMatchObject({ title: "Renamed", cwd: "/new", updatedAt: 100 });
    expect(search.search([current], " ")).toEqual([]);
  });

  it("matches Turkish text in both directions, across streamed updates and long dotted prefixes", () => {
    const search = new SessionMessageSearch();
    const longPrefix = "İstanbul ".repeat(60);
    const initial: Block[] = [
      { id: "tr", role: "user", text: "İstanbul raporu" },
      { id: "ascii", role: "assistant", text: "istanbul plan" },
      { id: "long", role: "assistant", text: `${longPrefix}target_token end` },
      { id: "tail", role: "assistant", text: "waiting", streaming: true },
    ];

    const lowerQuery = search.search([session(initial)], "istanbul");
    expect(lowerQuery.map((hit) => hit.blockId)).toEqual(["tr", "ascii", "long"]);
    expect(lowerQuery[0].positions).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

    const dottedQuery = search.search([session(initial)], "İstanbul");
    expect(dottedQuery.map((hit) => hit.blockId)).toEqual(["tr", "ascii", "long"]);

    const longHits = search.search([session(initial)], "target_token");
    expect(longHits).toHaveLength(1);
    expect(longHits[0].blockId).toBe("long");
    expect(longHits[0].preview).toContain("target_token");
    expect(longHits[0].positions?.map((pos) => longHits[0].preview[pos]).join("")).toBe(
      "target_token",
    );

    const streamed = [...initial.slice(0, -1), { ...initial[3], text: "İstanbul streamed" }];
    registerStreamingTextUpdate(initial, streamed, initial.length - 1);
    const afterStream = search.search([session(streamed)], "istanbul");
    expect(afterStream.map((hit) => hit.blockId)).toEqual(["tr", "ascii", "long", "tail"]);
  });
});
