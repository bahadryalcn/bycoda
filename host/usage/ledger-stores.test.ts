import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StoreDatabase } from "../store-db";
import { initUsageLedgerTables } from "./ledger-schema";
import {
  createUsageProjectResolver,
  queryUsageLedger,
  upsertUsageEvents,
  type UsageEventInput,
} from "./ledger-store";
import { indexUsageStores, usageStoreRoots, type UsageStoreRoot } from "./ledger-stores";

const now = Date.parse("2026-12-10T12:00:00Z");
const at = now - 60_000;
const projects = createUsageProjectResolver([]);
const conversation = "00000000-0000-4000-8000-000000000001";

const varint = (value: number): number[] =>
  value < 128 ? [value] : [(value % 128) | 128, ...varint(Math.floor(value / 128))];
const field = (id: number, value: number | number[]): number[] =>
  typeof value === "number"
    ? [...varint(id * 8), ...varint(value)]
    : [...varint(id * 8 + 2), ...varint(value.length), ...value];
const bytes = (value: string) => [...Buffer.from(value)];

function generation(
  step: number,
  counts: { input: number; output: number; cache: number },
  messages = 1,
) {
  const usage = [
    ...field(1, 9),
    ...field(2, counts.input),
    ...field(3, counts.output),
    ...field(5, counts.cache),
    ...field(10, counts.output),
  ];
  return Buffer.from([
    ...field(1, [
      ...Array.from({ length: messages }, () => field(2, bytes("m"))).flat(),
      ...field(4, usage),
      ...field(19, bytes("gemini-4-neon")),
    ]),
    ...field(2, varint(step)),
  ]);
}

describe("usage of providers that keep a store instead of a log", () => {
  let db: StoreDatabase;
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "usage-stores-"));
    db = new StoreDatabase(":memory:");
    await initUsageLedgerTables(db);
  });
  afterEach(async () => {
    await db.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const store = (provider: UsageStoreRoot["provider"]): UsageStoreRoot => ({
    provider,
    accountId: "default",
    label: "Default",
    kind: "personal",
    path: root,
  });
  const index = (provider: UsageStoreRoot["provider"]) =>
    indexUsageStores(db, [store(provider)], projects, now);
  const ledger = () =>
    queryUsageLedger(db, "host", { sinceMs: now - 3_600_000, untilMs: now + 1 }, now);

  async function grokSession(id: string, turns: object[]) {
    const dir = join(root, "sessions", "C%3A%5Cwork", id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "usage.json"), JSON.stringify({ sessionId: id, turns }));
    await writeFile(
      join(dir, "summary.json"),
      JSON.stringify({ info: { id, cwd: "/work/app" }, generated_title: "Fix login" }),
    );
  }
  const grokTurn = (turnNumber: number) => ({
    turnNumber,
    endedAt: new Date(at).toISOString(),
    modelUsage: {
      "grok-4.7-build": { inputTokens: 1000, cachedReadTokens: 800, outputTokens: 50 },
    },
  });

  it("adds Grok sessions with cached input apart, once, and again only after a change", async () => {
    await grokSession("s1", [grokTurn(1)]);
    expect(await index("grok")).toEqual({ filesScanned: 1, eventsUpserted: 1 });
    expect(await index("grok")).toEqual({ filesScanned: 0, eventsUpserted: 0 });
    await grokSession("s1", [grokTurn(1), grokTurn(2)]);
    await index("grok");
    const { sessions } = await ledger();
    expect(sessions).toEqual([
      expect.objectContaining({
        title: "Fix login",
        project: "/work/app",
        model: "grok-4.7-build",
        input: 400,
        cacheRead: 1600,
        output: 100,
        turns: 2,
      }),
    ]);
  });

  it("counts a session run in the app once, keeping its title and agent time", async () => {
    const turn: UsageEventInput = {
      eventKey: "host_turn:app:1",
      source: "host_turn",
      slot: Math.floor(at / 900_000) * 900,
      timestampMs: at - 5000,
      provider: "grok",
      accountId: "default",
      accountLabel: "Default",
      accountKind: "personal",
      model: "grok:grok-4.7",
      project: "/work/app",
      sessionId: "app",
      providerSessionId: "s1",
      parentSessionId: null,
      actorKind: "main",
      subagentId: null,
      subagentLabel: null,
      title: "Named in the app",
      durationMs: 4000,
      input: 1000,
      output: 50,
      cacheRead: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
    };
    await upsertUsageEvents(db, [turn], now);
    await grokSession("s1", [grokTurn(1)]);
    await index("grok");
    const { sessions } = await ledger();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      sessionId: "app",
      title: "Named in the app",
      input: 200,
      cacheRead: 800,
      durationMs: 4000,
    });
  });

  it("reads Antigravity calls, long conversations included, and skips an aborted one", async () => {
    const dir = join(root, "antigravity-cli", "conversations");
    await mkdir(dir, { recursive: true });
    const file = new DatabaseSync(join(dir, `${conversation}.db`));
    file.exec(`CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);
      CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE trajectory_metadata_blob(id TEXT, data BLOB)`);
    const stamp = Buffer.from(field(1, field(1, Math.floor(at / 1000))));
    for (const step of [1, 3, 5]) file.prepare("INSERT INTO steps VALUES (?,?)").run(step, stamp);
    const insert = file.prepare("INSERT INTO gen_metadata VALUES (?,?)");
    insert.run(0, generation(1, { input: 100, output: 10, cache: 900 }));
    insert.run(1, generation(3, { input: 20, output: 5, cache: 1000 }, 600));
    insert.run(2, generation(5, { input: 0, output: 0, cache: 0 }));
    file.close();
    expect(await index("antigravity")).toEqual({ filesScanned: 1, eventsUpserted: 2 });
    const { rollups } = await ledger();
    expect(rollups).toEqual([
      expect.objectContaining({
        provider: "antigravity",
        model: "gemini-4-neon",
        input: 120,
        output: 15,
        cacheRead: 1900,
        meteredTurns: 2,
      }),
    ]);
  });

  it("keeps an unreadable conversation for the next pass and still reads the others", async () => {
    const dir = join(root, "antigravity-cli", "conversations");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "broken.db"), "not a database");
    await grokSession("s1", [grokTurn(1)]);
    const roots = [store("antigravity"), store("grok")];
    expect(await indexUsageStores(db, roots, projects, now)).toMatchObject({ filesScanned: 1 });
    const saved = await db.prepare("SELECT file_path FROM usage_scan_checkpoints").all();
    expect(saved.map((row) => String(row.file_path)).join()).not.toContain("broken.db");
  });

  it("reads OpenCode messages with reasoning as output and child sessions under their parent", async () => {
    const file = new DatabaseSync(join(root, "opencode.db"));
    file.exec(`CREATE TABLE session_v2(id TEXT, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER);
      CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
      INSERT INTO session_v2 VALUES ('p',NULL,'/work/app','Parent',0),('c','p','/work/app','Child',0),
        ('fork',NULL,'/work/app','Fork',${at + 1})`);
    const data = JSON.stringify({
      model: { id: "glm-5.3", providerID: "opencode" },
      tokens: { input: 10, output: 4, reasoning: 6, cache: { read: 30, write: 0 } },
    });
    const insert = file.prepare("INSERT INTO session_message VALUES (?,?,'assistant',?,?)");
    insert.run("m1", "p", at, data);
    insert.run("m2", "c", at, data);
    insert.run("copy", "fork", at, data);
    insert.run("m3", "p", at, JSON.stringify({ model: { id: "failed" } }));
    file.close();
    expect(await index("opencode")).toEqual({ filesScanned: 1, eventsUpserted: 2 });
    const { sessions } = await ledger();
    expect(sessions).toHaveLength(2);
    expect(sessions).toContainEqual(
      expect.objectContaining({
        sessionId: "c",
        parentSessionId: "p",
        actorKind: "provider_subagent",
        model: "opencode/glm-5.3",
        input: 10,
        output: 10,
        cacheRead: 30,
      }),
    );
  });

  it("finds account profiles beside each provider's own profile", async () => {
    await mkdir(join(root, "provider-accounts", "antigravity", "work"), { recursive: true });
    const roots = await usageStoreRoots(
      [root],
      { antigravity: { work: { label: "Client", kind: "work" } } },
      { GROK_HOME: "/grok", GEMINI_HOME: "/gemini", XDG_DATA_HOME: "/data" },
    );
    expect(roots).toEqual([
      expect.objectContaining({ provider: "grok", accountId: "default", path: "/grok" }),
      expect.objectContaining({ provider: "antigravity", accountId: "default", path: "/gemini" }),
      expect.objectContaining({ provider: "opencode", path: join("/data", "opencode") }),
      {
        provider: "antigravity",
        accountId: "work",
        label: "Client",
        kind: "work",
        path: join(root, "provider-accounts", "antigravity", "work", ".gemini"),
      },
    ]);
  });
});
