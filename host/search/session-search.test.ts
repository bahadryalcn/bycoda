import { afterEach, expect, it } from "vitest";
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
