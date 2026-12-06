import { afterEach, expect, it, vi } from "vitest";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import { terminalResultFixture } from "../../src/features/sessions/model/terminalResult.fixture";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { SessionSearch } from "./session-search";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it("finds a terminal result by its command and replaces an index with raw markers", async () => {
  const { engine, store, id, turns, waitForTurnStart } = await setup();
  const receipt = await engine.command({
    type: "send",
    commandId: "search-result",
    sessionId: id,
    text: withChatCitations("Why does [quote1] fail?", [terminalResultFixture]),
  });
  await waitForTurnStart();
  turns[0].input.onEvent({ type: "turn.started" });
  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);

  const search = new SessionSearch(store);
  const snippets = async (query: string) =>
    (await search.searchContent({ query })).sessions.flatMap((session) =>
      session.hits.map((hit) => hit.snippet),
    );
  try {
    expect(await snippets("pnpm test")).toEqual(["Why does pnpm test fail?"]);
    expect(await snippets("bycoda-citation")).toEqual([]);

    // The index an older version wrote: raw text, and a stamp without the index version.
    await store.db.prepare("UPDATE session_search_fts SET text='[x](bycoda-citation:y)'").run();
    await store.db
      .prepare("UPDATE session_search_docs SET stamp=substr(stamp, instr(stamp, ':') + 1)")
      .run();
    expect(await snippets("bycoda-citation")).toEqual([]);
    expect(await snippets("pnpm test")).toEqual(["Why does pnpm test fail?"]);
  } finally {
    search.close();
  }
});

it("indexes a long conversation in short transactions that let other requests through", async () => {
  // One transaction for a whole conversation held the writer queue for 2.5 s after start.
  const { store, id } = await setup();
  const value = await store.session(id);
  const blocksOf = (word: string) =>
    Array.from({ length: 120 }, (_, index) => ({
      id: `b${index}`,
      role: index % 2 ? "assistant" : "user",
      text: `${word} ${index} ${"lorem ipsum dolor ".repeat(250)}`,
    }));
  let blocks = blocksOf("alpha");
  const queuedBehind: Promise<number>[] = [];
  vi.spyOn(store, "session").mockImplementation(async () => {
    // Queued once indexing has started: it must not wait for the whole conversation.
    setImmediate(() =>
      queuedBehind.push(
        store.db.scope(async () =>
          Number(
            (
              await store.db
                .prepare("SELECT count(*) AS n FROM session_search_docs WHERE session_id=?")
                .get(id)
            )?.n,
          ),
        ),
      ),
    );
    return { ...value, session: { ...value.session, blocks } } as never;
  });
  const search = new SessionSearch(store);
  const catchUp = () => (search as unknown as { catchUp(): Promise<void> }).catchUp();
  const count = async (sql: string) => Number((await store.db.prepare(sql).get())?.n);
  try {
    await catchUp();
    expect(await queuedBehind[0]).toBe(0);
    const hits = await search.searchContent({ query: "alpha 119" });
    expect(hits.sessions.map((session) => session.sessionId)).toEqual([id]);

    // Reindexing swaps in the new range and clears the old one in steps.
    blocks = blocksOf("bravo");
    await store.db.prepare("UPDATE session_search_docs SET stamp='old'").run();
    await catchUp();
    expect(await queuedBehind[1]).toBe(1);
    expect((await search.searchContent({ query: "alpha" })).sessions).toEqual([]);
    expect((await search.searchContent({ query: "bravo 7" })).sessions).toHaveLength(1);
    expect(await count("SELECT count(*) AS n FROM session_search_fts")).toBe(blocks.length);
    expect(await count("SELECT count(*) AS n FROM session_search_garbage")).toBe(0);
  } finally {
    search.close();
  }
});

it("finds words with a capital İ typed either way and keeps highlight offsets", async () => {
  const { store, id } = await setup();
  const value = await store.session(id);
  vi.spyOn(store, "session").mockImplementation(
    async () =>
      ({
        ...value,
        session: {
          ...value.session,
          title: "İstanbul API",
          blocks: [{ id: "b1", role: "user", text: "İstanbul ofisi için deploy planı" }],
        },
      }) as never,
  );
  const search = new SessionSearch(store);
  try {
    for (const query of ["İstanbul", "istanbul", "ISTANBUL"]) {
      const result = await search.searchContent({ query });
      expect(result.sessions.map((session) => session.sessionId)).toEqual([id]);
      expect(result.sessions[0]!.hits[0]!.ranges).toEqual([[0, 8]]);
    }
    const byTitle = await search.searchContent({ query: "API" });
    expect(byTitle.sessions[0]!.titleRanges).toEqual([[9, 12]]);
    expect(byTitle.truncated).toBe(false);
  } finally {
    search.close();
  }
});

it("clears the rows of an indexing run that stopped before it finished", async () => {
  const { store, id } = await setup();
  const search = new SessionSearch(store);
  try {
    await search.ready;
    // What a stop between two index steps leaves: rows no doc names, recorded as garbage.
    await store.transaction(async () => {
      await store.db
        .prepare(
          "INSERT INTO session_search_fts(rowid,text,session_id,block_id,role) VALUES(?,?,?,?,?)",
        )
        .runMany([
          [1, "orphan text", id, "b1", "user"],
          [2, "orphan text", id, "b2", "user"],
        ]);
      await store.db
        .prepare("INSERT INTO session_search_garbage(first_rowid,last_rowid) VALUES(1,2)")
        .run();
    });
    expect((await search.searchContent({ query: "orphan" })).sessions).toEqual([]);
    await (search as unknown as { catchUp(): Promise<void> }).catchUp();
    expect(
      Number(
        (
          await store.db
            .prepare("SELECT count(*) AS n FROM session_search_fts WHERE rowid<=2")
            .get()
        )?.n,
      ),
    ).toBe(0);
  } finally {
    search.close();
  }
});
