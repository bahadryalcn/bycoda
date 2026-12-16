import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readAntigravityUsage, readAntigravityRewrites } from "./antigravity-usage";

const id = "00000000-0000-4000-8000-000000000001";
const range = { id, accountId: "default", startedAt: 1000, endedAt: 1999, prompts: 1 };
let root: string, file: string;
let db: DatabaseSync | undefined;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "agy-usage-")));
  vi.stubEnv("GEMINI_HOME", root);
  for (const key of ["AGY_ACCOUNT", "ANTIGRAVITY_GEMINI_DIR", "ANTIGRAVITY_APP_DATA_DIR"])
    vi.stubEnv(key, undefined);
  const dir = join(root, "antigravity-acp", "conversations");
  mkdirSync(dir, { recursive: true });
  file = join(dir, id + ".db");
});
afterEach(() => {
  db?.close();
  db = undefined;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function create() {
  db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER,status INTEGER,metadata BLOB); CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB)",
  );
  db.prepare("INSERT INTO trajectory_meta VALUES (?)").run(id);
  db.exec(
    "INSERT INTO steps VALUES (0,14,3,x'0A020801'),(1,15,3,NULL),(2,132,3,NULL),(3,15,3,NULL)",
  );
  return db;
}
function generation(idx: number, step: number, input: number, cache: number, output: number) {
  const counters = [
    8,
    1,
    16,
    input,
    24,
    output,
    40,
    ...(cache < 128 ? [cache] : [(cache & 127) | 128, cache >> 7]),
    72,
    output - 1,
    80,
    1,
  ];
  db!
    .prepare("INSERT INTO gen_metadata VALUES (?,?)")
    .run(
      idx,
      Buffer.from([10, counters.length + 2, 34, counters.length, ...counters, 18, 1, step]),
    );
}
const first = { inputTokens: 120, cacheReadTokens: 200, outputTokens: 15 };
it("matches the executed command to its original call and never returns arguments", async () => {
  const sql = create();
  const tool = (tag: number, callId: string, command: string) => {
    const parts = [callId, "run_command", JSON.stringify({ CommandLine: command })];
    const payload = Buffer.concat(
      parts.map((s, index) => Buffer.from([10 + index * 8, s.length, ...Buffer.from(s)])),
    );
    return Buffer.from([...(tag === 4 ? [34] : [234, 1]), payload.length, ...payload]);
  };
  const rewrite = (to: string) =>
    Buffer.concat([tool(4, "call_1", "rg secret"), tool(29, to, "bykit find secret")]);
  const update = sql.prepare("UPDATE steps SET metadata=? WHERE idx=2");
  update.run(rewrite("call_1"));
  expect(await readAntigravityRewrites(id, "default", ["call_1", "call_2"])).toEqual(
    new Map([["call_1", "bykit find"]]),
  );
  update.run(rewrite("call_2"));
  expect((await readAntigravityRewrites(id, "default", ["call_1"]))?.size ?? 0).toBe(0);
  update.run(rewrite("call_1"));
  sql.prepare("INSERT INTO steps VALUES (4,132,3,?)").run(rewrite("call_1"));
  expect((await readAntigravityRewrites(id, "default", ["call_1"]))?.size ?? 0).toBe(0);
});
it("counts all calls once, waits for a late commit and isolates the next prompt after reopening", async () => {
  const database = create();
  generation(0, 1, 100, 50, 10);
  // The first snapshot can still hold a read lock when the delayed writer commits.
  database.exec("PRAGMA busy_timeout = 3000");
  const pending = readAntigravityUsage(range);
  await delay(100);
  generation(1, 3, 20, 150, 5);
  expect(await pending).toEqual(first);
  expect(await readAntigravityUsage(range)).toEqual(first);
  database.exec("INSERT INTO steps VALUES (4,14,3,x'0A020802'),(5,15,3,NULL)");
  generation(2, 5, 17, 2, 4);
  database.close();
  db = undefined;
  expect(await readAntigravityUsage({ ...range, startedAt: 2000, endedAt: 2999 })).toEqual({
    inputTokens: 17,
    cacheReadTokens: 2,
    outputTokens: 4,
  });
  expect(await readAntigravityUsage(range)).toBeUndefined();
  expect(await readAntigravityUsage({ ...range, endedAt: 2999 })).toBeUndefined();
  expect(await readAntigravityUsage({ ...range, endedAt: 2999, prompts: 2 })).toEqual({
    inputTokens: 137,
    cacheReadTokens: 202,
    outputTokens: 19,
  });
});
it("does not substitute another account, session, malformed id or mismatched generation", async () => {
  const database = create();
  generation(0, 1, 100, 50, 10);
  generation(1, 3, 20, 150, 5);
  expect(
    await readAntigravityUsage({ ...range, accountId: "missing-test-profile-1216" }),
  ).toBeUndefined();
  expect(await readAntigravityUsage({ ...range, id: "../" + id })).toBeUndefined();
  database.exec("UPDATE trajectory_meta SET cascade_id='other'");
  expect(await readAntigravityUsage(range)).toBeUndefined();
  database.prepare("UPDATE trajectory_meta SET cascade_id=?").run(id);
  database.exec("UPDATE gen_metadata SET data=x'0A0C220A08011014180528024801120103' WHERE idx=1");
  expect(await readAntigravityUsage(range)).toBeUndefined();
});
it("fails closed for absent, corrupt and exclusively locked files", async () => {
  expect(await readAntigravityUsage(range)).toBeUndefined();
  writeFileSync(file, "invalid");
  expect(await readAntigravityUsage(range)).toBeUndefined();
  rmSync(file);
  const database = create();
  generation(0, 1, 100, 50, 10);
  generation(1, 3, 20, 150, 5);
  database.exec("BEGIN EXCLUSIVE");
  expect(await readAntigravityUsage(range)).toBeUndefined();
  database.exec("ROLLBACK");
});
it("rejects a redirected profile directory", async () => {
  create();
  generation(0, 1, 100, 50, 10);
  generation(1, 3, 20, 150, 5);
  const other = join(root, "other");
  mkdirSync(other);
  symlinkSync(join(root, "antigravity-acp"), join(other, "antigravity-cli"), "junction");
  vi.stubEnv("GEMINI_HOME", other);
  expect(await readAntigravityUsage(range)).toBeUndefined();
});
