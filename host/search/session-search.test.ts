import { afterEach, expect, it, vi } from "vitest";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import { terminalResultFixture } from "../../src/features/sessions/model/terminalResult.fixture";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { SessionSearch } from "./session-search";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it.skipIf(process.env.BYCODA_HOST_READ_POOL === "0")(
  "reads indexed results while the writer is occupied",
  async () => {
    const { store } = await setup();
    const search = new SessionSearch(store);
    await search.ready;
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writer = store.db.scope(async () => {
      enter();
      await blocked;
    });
    await entered;
    try {
      search.start();
      await expect(
        Promise.race([
          search.searchContent({ query: "find" }),
          new Promise((resolve) => setTimeout(() => resolve("writer blocked the reader"), 1200)),
        ]),
      ).resolves.toMatchObject({ sessions: [] });
    } finally {
      release();
      await writer;
      search.close();
      await (search as unknown as { catchUp(): Promise<void> }).catchUp();
    }
  },
);

it("returns indexed matches without waiting for a blocked background transcript", async () => {
  const { store, id } = await setup();
  const search = new SessionSearch(store);
  const value = await store.session(id);
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const load = vi.spyOn(store, "session").mockImplementation(async () => {
    await blocked;
    return {
      ...value,
      session: { ...value.session, blocks: [{ id: "one", role: "user", text: "İş be" }] },
    } as never;
  });
  try {
    search.start();
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    const first = await Promise.race([
      search.searchContent({ query: "be" }),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 500)),
    ]);
    expect(first).toMatchObject({ pending: 1, sessions: [] });
    release();
    await vi.waitFor(async () =>
      expect((await search.searchContent({ query: "is" })).sessions[0]?.sessionId).toBe(id),
    );
    const prepare = vi.spyOn(store.db, "prepare");
    await search.searchContent({ query: "be" });
    expect(
      prepare.mock.calls.some(([sql]) =>
        String(sql).includes("SELECT DISTINCT session_id FROM session_search_rows"),
      ),
    ).toBe(false);
    const cancelled = AbortSignal.abort();
    await expect(search.searchContent({ query: "be" }, cancelled)).rejects.toMatchObject({
      name: "AbortError",
    });
    await store.db
      .prepare("UPDATE session_search_docs SET stamp='stale' WHERE session_id=?")
      .run(id);
    expect((await search.searchContent({ query: "be" })).sessions).toEqual([]);
  } finally {
    release();
    await (search as unknown as { catchUp(): Promise<void> }).catchUp();
    search.close();
  }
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

    // The index an older version wrote: raw text, rows hashed under an older index version,
    // and a stamp without the index version.
    await store.db.prepare("UPDATE session_search_fts SET text='[x](bycoda-citation:y)'").run();
    await store.db
      .prepare("UPDATE session_search_rows SET hash='0:'||substr(hash, instr(hash, ':') + 1)")
      .run();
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

    // Every message changed: the old rows are replaced in steps.
    blocks = blocksOf("bravo");
    await store.db.prepare("UPDATE session_search_docs SET stamp='old'").run();
    await catchUp();
    expect(await queuedBehind[1]).toBe(1);
    expect((await search.searchContent({ query: "alpha" })).sessions).toEqual([]);
    expect((await search.searchContent({ query: "bravo 7" })).sessions).toHaveLength(1);
    expect(await count("SELECT count(*) AS n FROM session_search_fts")).toBe(blocks.length);
    expect(await count("SELECT count(*) AS n FROM session_search_rows")).toBe(blocks.length);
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

it("finds short words with an i through the index, beyond the newest scanned rows", async () => {
  // Stripping i-letters from the MATCH terms left "git" or "file" without a term, and those
  // searches only scanned the newest 5,000 rows.
  const { store, id } = await setup();
  const value = await store.session(id);
  vi.spyOn(store, "session").mockImplementation(
    async () =>
      ({
        ...value,
        session: {
          ...value.session,
          title: "Görüş",
          blocks: [
            { id: "b1", role: "user", text: "fix the git file" },
            { id: "b2", role: "assistant", text: "Görüş notları İçin" },
          ],
        },
      }) as never,
  );
  const search = new SessionSearch(store);
  const blockIdsFor = async (query: string) => {
    const result = await search.searchContent({ query });
    return {
      blocks: result.sessions.flatMap((session) => session.hits.map((hit) => hit.blockId)),
      truncated: result.truncated,
    };
  };
  try {
    await (search as unknown as { catchUp(): Promise<void> }).catchUp();
    // Rows that a scan reads before the messages above (lower position, same conversation).
    const filler = Array.from({ length: 5_100 }, (_, index) => 100_000 + index);
    await store.transaction(async () => {
      await store.db
        .prepare(
          "INSERT INTO session_search_fts(rowid,text,session_id,block_id,role) VALUES(?,?,?,?,?)",
        )
        .runMany(filler.map((rowid) => [rowid, "lorem ipsum", id, `f${rowid}`, "user"]));
      await store.db
        .prepare(
          "INSERT INTO session_search_rows(fts_rowid,session_id,block_id,seq,hash) VALUES(?,?,?,?,?)",
        )
        .runMany(filler.map((rowid) => [rowid, id, `f${rowid}`, -rowid, "filler"]));
    });
    expect(await blockIdsFor("zz")).toEqual({ blocks: [], truncated: true });
    for (const query of ["git", "file", "FILE git"])
      expect(await blockIdsFor(query)).toEqual({ blocks: ["b1"], truncated: false });
    // Folded messages match like titles do, and show their text as written.
    for (const query of ["gorus", "görüş", "icin", "İÇİN"])
      expect((await blockIdsFor(query)).blocks).toEqual(["b2"]);
    const hit = (await search.searchContent({ query: "notlari" })).sessions[0]!.hits[0]!;
    expect(hit.snippet).toBe("Görüş notları İçin");
    expect(hit.ranges).toEqual([[6, 13]]);
  } finally {
    search.close();
  }
});

it("rebuilds an index that holds messages unfolded", async () => {
  const { store, id } = await setup();
  const value = await store.session(id);
  vi.spyOn(store, "session").mockImplementation(
    async () =>
      ({
        ...value,
        session: { ...value.session, blocks: [{ id: "b1", role: "user", text: "Kişi listesi" }] },
      }) as never,
  );
  await store.db.scope(() =>
    store.db.exec(`CREATE VIRTUAL TABLE session_search_fts USING fts5(
        text, session_id UNINDEXED, block_id UNINDEXED, role UNINDEXED, tokenize='trigram');
      CREATE TABLE session_search_rows (fts_rowid INTEGER PRIMARY KEY, session_id TEXT NOT NULL,
        block_id TEXT NOT NULL, seq INTEGER NOT NULL, hash TEXT NOT NULL);
      INSERT INTO session_search_fts(rowid,text,session_id,block_id,role) VALUES(1,'Kişi listesi','${id}','b1','user');
      INSERT INTO session_search_rows VALUES(1,'${id}','b1',0,'3:old');`),
  );
  const search = new SessionSearch(store);
  try {
    const result = await search.searchContent({ query: "kisi" });
    expect(result.sessions.flatMap((session) => session.hits.map((hit) => hit.blockId))).toEqual([
      "b1",
    ]);
    expect(
      await store.db
        .prepare(
          "SELECT 1 AS found FROM pragma_table_info('session_search_fts') WHERE name='shown'",
        )
        .get(),
    ).toBeDefined();
  } finally {
    search.close();
  }
});

it("clears the rows of an indexing run that stopped before it finished", async () => {
  const { store, id } = await setup();
  const search = new SessionSearch(store);
  try {
    await search.ready;
    // What a stop between two index steps leaves: rows without a doc row, for a live
    // conversation whose messages since changed and for one deleted since.
    await store.transaction(async () => {
      await store.db
        .prepare(
          "INSERT INTO session_search_fts(rowid,text,session_id,block_id,role) VALUES(?,?,?,?,?)",
        )
        .runMany([
          [1, "orphan text", id, "b1", "user"],
          [2, "orphan text", "deleted", "b2", "user"],
        ]);
      await store.db
        .prepare(
          "INSERT INTO session_search_rows(fts_rowid,session_id,block_id,seq,hash) VALUES(?,?,?,?,?)",
        )
        .runMany([
          [1, id, "b1", 0, "stale"],
          [2, "deleted", "b2", 0, "stale"],
        ]);
    });
    await (search as unknown as { catchUp(): Promise<void> }).catchUp();
    expect((await search.searchContent({ query: "orphan" })).sessions).toEqual([]);
    for (const table of ["session_search_fts", "session_search_rows"])
      expect(Number((await store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get())?.n)).toBe(
        0,
      );
  } finally {
    search.close();
  }
});

it("indexes only the messages that were added, changed or removed", async () => {
  // Every revision move re-indexed the whole conversation, so each streamed flush of a long
  // running conversation rewrote all of its messages.
  const { store, id } = await setup();
  const value = await store.session(id);
  let blocks = Array.from({ length: 40 }, (_, index) => ({
    id: `b${index}`,
    role: index % 2 ? "assistant" : "user",
    text: `message ${index} kiwi`,
  }));
  vi.spyOn(store, "session").mockImplementation(
    async () => ({ ...value, session: { ...value.session, blocks } }) as never,
  );
  const search = new SessionSearch(store);
  const catchUp = () => (search as unknown as { catchUp(): Promise<void> }).catchUp();
  const rowids = async () =>
    new Map(
      (
        await store.db
          .prepare("SELECT fts_rowid, block_id FROM session_search_rows WHERE session_id=?")
          .all(id)
      ).map((row) => [String(row.block_id), Number(row.fts_rowid)]),
    );
  const blockIdsFor = async (query: string) =>
    (await search.searchContent({ query })).sessions.flatMap((session) =>
      session.hits.map((hit) => hit.blockId),
    );
  try {
    await catchUp();
    const before = await rowids();
    expect(before.size).toBe(40);

    const insert = vi.spyOn(store.db, "prepare");
    const inserted = () =>
      insert.mock.calls.filter(([sql]) => String(sql).startsWith("INSERT INTO session_search_fts"))
        .length;
    // A streamed flush: the first message's text changed, one message was appended and the
    // last one removed. The stamp moves as a save would move it.
    blocks = [
      { ...blocks[0]!, text: "message 0 kiwi mango" },
      ...blocks.slice(1, 39),
      { id: "b40", role: "assistant", text: "message 40 kiwi" },
    ];
    await store.db
      .prepare("UPDATE session_search_docs SET stamp='moved' WHERE session_id=?")
      .run(id);
    await catchUp();
    expect(inserted()).toBe(1);
    const after = await rowids();
    expect(after.size).toBe(40);
    for (let index = 1; index < 39; index++)
      expect(after.get(`b${index}`)).toBe(before.get(`b${index}`));
    expect(after.get("b0")).not.toBe(before.get("b0"));
    expect(after.has("b39")).toBe(false);
    expect(await blockIdsFor("mango")).toEqual(["b0"]);
    // Hits keep message order, though the changed first message has the newest row.
    expect((await blockIdsFor("kiwi")).slice(0, 3)).toEqual(["b0", "b1", "b2"]);
    expect(
      Number((await store.db.prepare("SELECT count(*) AS n FROM session_search_fts").get())?.n),
    ).toBe(40);
  } finally {
    search.close();
  }
});

it("rebuilds an index written before incremental indexing", async () => {
  const { store, id } = await setup();
  const value = await store.session(id);
  vi.spyOn(store, "session").mockImplementation(
    async () =>
      ({
        ...value,
        session: { ...value.session, blocks: [{ id: "b1", role: "user", text: "papaya plan" }] },
      }) as never,
  );
  // The ranged schema: docs name a rowid range, with a garbage table beside them.
  await store.db.scope(() =>
    store.db.exec(`CREATE TABLE session_search_docs (
        session_id TEXT PRIMARY KEY, stamp TEXT NOT NULL, cwd TEXT NOT NULL, cwd_key TEXT NOT NULL,
        harness TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
        first_rowid INTEGER NOT NULL, last_rowid INTEGER NOT NULL);
      CREATE VIRTUAL TABLE session_search_fts USING fts5(
        text, session_id UNINDEXED, block_id UNINDEXED, role UNINDEXED, tokenize='trigram');
      CREATE TABLE session_search_garbage (first_rowid INTEGER PRIMARY KEY, last_rowid INTEGER NOT NULL);
      INSERT INTO session_search_fts(rowid,text,session_id,block_id,role) VALUES(1,'stale papaya','${id}','old','user');
      INSERT INTO session_search_docs VALUES('${id}','2:0:0','','','','',0,0,0,1,1);`),
  );
  const search = new SessionSearch(store);
  try {
    const result = await search.searchContent({ query: "papaya" });
    expect(result.sessions.flatMap((session) => session.hits.map((hit) => hit.blockId))).toEqual([
      "b1",
    ]);
    expect(
      await store.db
        .prepare("SELECT name FROM sqlite_master WHERE name='session_search_garbage'")
        .get(),
    ).toBeUndefined();
  } finally {
    search.close();
  }
});
