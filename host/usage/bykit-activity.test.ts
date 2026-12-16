import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as antigravity from "../providers/antigravity-usage";
import { StoreDatabase } from "../store-db";
import { readBykitActivity } from "./bykit-activity";
import { initUsageLedgerTables } from "./ledger-schema";

const now = 1_800_000_000_000;
let db: StoreDatabase;
beforeEach(async () => {
  db = new StoreDatabase(":memory:");
  await initUsageLedgerTables(db);
  await db.exec(`
   CREATE TABLE sessions(id TEXT PRIMARY KEY, snapshot TEXT, revision INTEGER);
   CREATE TABLE session_journal(session_id TEXT PRIMARY KEY, revision INTEGER, block_ids TEXT);
   CREATE TABLE session_journal_blocks(session_id TEXT,block_id TEXT,payload TEXT);
 `);
});
afterEach(async () => db.close());

it("uses verified rewrites once even if the visible title says Find, without guessing retries", async () => {
  const hook = (id: string) => {
    const entry = call(id, "Find private");
    entry.tool.detail =
      "A pre-tool hook changed the arguments of this tool call before it ran. Changed: CommandLine.\n\nbykit read secret";
    return entry;
  };
  await save("s", [user("owner"), hook("a"), hook("b"), hook("unknown")]);
  await usage("s", "owner");
  await db.exec(
    "UPDATE usage_events SET provider='antigravity',provider_session_id='conversation',account_id='default'",
  );
  const lookup = vi.spyOn(antigravity, "readAntigravityRewrites").mockResolvedValue(
    new Map([
      ["a", "bykit find"],
      ["b", "bykit find"],
    ]),
  );
  try {
    const report = await readBykitActivity(db, now);
    expect(lookup).toHaveBeenCalledWith("conversation", "default", ["a", "b", "unknown"]);
    expect(report.partial).toBe(true);
    expect(report.rows).toMatchObject([
      { calls: { "bykit find": 2 }, tokens: 10, turns: 1, repeated: 0 },
    ]);
    expect(JSON.stringify(report)).not.toContain("secret");
  } finally {
    lookup.mockRestore();
  }
});

const user = (id: string, startedAt = now - 1) => ({
  role: "user",
  id,
  startedAt,
  text: "bykit private prompt",
});
const call = (id: string, title: string, status = "completed", kind = "execute") => ({
  role: "tool",
  id,
  tool: { callId: id, title, status, kind, detail: "private response" },
});
async function save(id: string, blocks: unknown[]) {
  await db
    .prepare("INSERT INTO sessions VALUES(?,?,1)")
    .run(id, JSON.stringify({ session: { blocks } }));
}
async function usage(
  id: string,
  block: string,
  model = "terra",
  tokens: number | null = 3,
  at = now - 1,
  source = "host_turn",
) {
  await db
    .prepare(`INSERT INTO usage_events(event_key,source,slot,timestamp_ms,provider,account_id,account_label,account_kind,model,project,session_id,actor_kind,title,input_tokens,output_tokens,cache_read_tokens,cache_write_5m,cache_write_1h,updated_at)
 VALUES(?,?,0,?,'codex','private','private','personal',?,'private',?,'main','private',?,2,5,0,0,0)`)
    .run(source + ":" + id + ":" + block, source, at, model, id, tokens);
}

it("recognizes Antigravity process failures without treating output as an exit notice", async () => {
  const cmd = "bykit read sample.rs";
  const first = call("one", cmd);
  first.tool.detail = "Command exited with code 2.\n\nCommand output:\nprivate";
  const retry = call("two", cmd);
  retry.tool.detail = "Command exited with code 0.\n\nCommand output:\nCommand exited with code 1.";
  const rewritten = call("three", "Find private");
  rewritten.tool.detail =
    "A pre-tool hook changed the arguments of this tool call before it ran. Changed: CommandLine.\r\n\r\nCommand exited with code 124.\r\n\r\nCommand output:\nprivate";
  const other = call("four", "python -c test");
  other.tool.detail = first.tool.detail;
  await save("s", [user("owner"), first, retry, rewritten, other]);
  await usage("s", "owner");
  await db.exec(
    "UPDATE usage_events SET provider='antigravity',provider_session_id='conversation',account_id='default'",
  );
  const lookup = vi
    .spyOn(antigravity, "readAntigravityRewrites")
    .mockResolvedValue(new Map([["three", "bykit find"]]));
  try {
    const report = await readBykitActivity(db, now);
    expect(report.rows).toMatchObject([
      {
        calls: { "bykit read": 2, "bykit find": 1 },
        failed: 2,
        repeatedAfterFailure: 1,
        repeated: 1,
        turns: 1,
        tokens: 10,
      },
    ]);
    expect(JSON.stringify(report)).not.toContain("private");
  } finally {
    lookup.mockRestore();
  }
});

it("reports the whole recorded turn once, only identical CLI repeats, no raw commands and no CLI-ledger duplicates", async () => {
  const cmd = "bykit find private .";
  await save("private session", [
    user("a"),
    call("c1", cmd, "failed"),
    call("c2", cmd),
    call("c3", cmd),
    call("c4", "bykit find other ."),
    call("c5", "bykit:bykit_find", "failed", "other"),
    call("c6", "mcp__bykit__bykit_find", "completed", "other"),
    call("c7", "echo ./bykit find"),
    call("c8", "bykit unknown private"),
    user("b"),
    call("c9", cmd),
    user("no-call"),
  ]);
  for (const id of ["a", "b", "no-call"]) await usage("private session", id);
  await usage("private session", "a", "terra", 100000, now - 1, "cli_log");
  const result = await readBykitActivity(db, now);
  expect(result.partial).toBe(false);
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]).toMatchObject({
    calls: { "bykit find": 5, bykit_find: 2 },
    turns: 2,
    tokens: 20,
    failed: 2,
    repeated: 2,
    repeatedAfterFailure: 1,
  });
  expect(JSON.stringify(result)).not.toContain("private");
});
it("recognizes native Antigravity MCP titles and counts failed calls once without reading arguments", async () => {
  const title = "Run mcp_bykit_bykit_json";
  const disguised = call("disguised", "MCP Tool bykit_json");
  await save("native", [
    user("a"),
    call("one", title, "failed", "other"),
    call("two", title, "completed", "other"),
    call("three", "MCP Tool bykit_json", "failed", "execute"),
    call("unqualified", "bykit_json", "completed", "execute"),
    call("injected", "MCP Tool bykit_json extra", "completed", "execute"),
    {
      ...disguised,
      tool: {
        ...disguised.tool,
        preview: { inspection: { kind: "command", text: "private", truncated: true } },
      },
    },
    call("shell", title),
    call("suffix", title + " private", "completed", "other"),
    call("foreign", "Run mcp_other_bykit_json", "completed", "other"),
    call("unknown", "Run mcp_bykit_bykit_unknown", "completed", "other"),
    call("page", "Run mcp_bykit_bykit_page", "completed", "other"),
  ]);
  await usage("native", "a", "hydrogen");
  await db.exec("UPDATE usage_events SET provider='antigravity'");
  await save("other", [user("b"), call("one", title, "completed", "other")]);
  await usage("other", "b");
  const report = await readBykitActivity(db, now);
  expect(report.rows).toMatchObject([
    {
      calls: { bykit_json: 3 },
      failed: 2,
      tokens: 10,
      turns: 1,
      repeated: 0,
      repeatedAfterFailure: 0,
    },
  ]);
  expect(JSON.stringify(report)).not.toContain("private");
});

it("separates sessions and per-turn model changes, missing counts, and ignored out-of-window events", async () => {
  for (const id of ["one", "two"]) {
    await save(id, [
      user("a"),
      call("x", "pwsh.exe -Command 'bykit read f -s NAME'"),
      user("b"),
      call("y", "bykit json f z"),
      user("stale", now - 90000000),
      call("z", "bykit run -- x"),
    ]);
    await usage(id, "a");
    await usage(id, "b", "hydrogen", null);
    await usage(id, "stale", "terra", 5, now - 90000000);
  }
  const { rows } = await readBykitActivity(db, now);
  expect(rows).toHaveLength(4);
  expect(new Set(rows.map((r) => r.sessionId)).size).toBe(2);
  expect(rows.filter((r) => r.model === "terra")).toMatchObject([
    { tokens: 10, calls: { "bykit read": 1 } },
    { tokens: 10 },
  ]);
  expect(rows.filter((r) => r.model === "hydrogen").map((r) => r.tokens)).toEqual([null, null]);
});
it("reads current journal blocks once in journal order and marks missing snapshots partial", async () => {
  await save("one", [user("a"), call("x", "bykit read old"), call("y", "bykit sql old")]);
  await usage("one", "a");
  await usage("deleted", "a");
  await db.prepare("INSERT INTO session_journal VALUES('one',2,?)").run(JSON.stringify(["a", "y"]));
  await db
    .prepare("INSERT INTO session_journal_blocks VALUES('one','y',?)")
    .run(JSON.stringify(call("y", "bykit sql new")));
  const report = await readBykitActivity(db, now);
  expect(report.partial).toBe(true);
  expect(report.rows.map((r) => r.calls)).toEqual([{ "bykit sql": 1 }]);
});

it("deduplicates one call ID and never infers retries from clipped previews", async () => {
  const clipped = call("first", "bykit read truncated");
  const tool = {
    ...clipped.tool,
    preview: { inspection: { kind: "command", text: "bykit read truncated", truncated: true } },
  };
  await save("one", [
    user("a"),
    { ...clipped, tool },
    { ...clipped, id: "other-block", tool },
    { ...clipped, id: "second", tool: { ...tool, callId: "second" } },
  ]);
  await usage("one", "a");
  const report = await readBykitActivity(db, now);
  expect(report.rows[0]).toMatchObject({
    calls: { "bykit read": 2 },
    repeated: 0,
    repeatedAfterFailure: 0,
    tokens: 10,
  });
});
