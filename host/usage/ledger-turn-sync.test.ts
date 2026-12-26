import { applyHarnessEvent } from "../../src/integrations/harness/core/apply";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type { Block, Session } from "../../src/features/sessions/model/session";
import {
  BACKGROUND_OWNER_KEY,
  DELEGATION_PARENT_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import { saveProviderAccountStyles } from "../providers/provider-account-styles";
import { HostStore } from "../store";
import { queryUsageLedger, upsertUsageEvents } from "./ledger-store";
import {
  backfillSessionsToLedger,
  extractSessionUsageEvents,
  syncSessionUsageToLedger,
} from "./ledger-turn-sync";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const turn = (id: string, startedAt: number, extra: Partial<Block> = {}): Block =>
  ({ id, role: "user", text: id, startedAt, ...extra }) as Block;
const sessionOf = (id: string, harness: string, blocks: Block[], extra: Partial<Session> = {}) =>
  ({
    id,
    cwd: "/work/app",
    title: `Title ${id}`,
    harness,
    model: `${harness}:default`,
    modelSettings: {},
    runtimeMode: "supervised",
    blocks,
    ...extra,
  }) as unknown as Session;
const hostSession = (
  session: Session,
  projectId: string,
  extra: Partial<HostSession> = {},
): HostSession =>
  ({ projectId, revision: 1, status: "idle", updatedAt: NOW, session, ...extra }) as HostSession;

describe("extractSessionUsageEvents", () => {
  const METRICS = {
    inputTokens: 1000,
    outputTokens: 200,
    cacheReadTokens: 300,
    cacheWriteTokens: 50,
  };

  it.each([
    "claude",
    "grok",
    "antigravity",
    "opencode",
    "pi",
    "omp",
    "fx",
    "cursor",
    "hermes",
    "acp",
  ])("keeps %s counters as reported", (harness) => {
    const [event] = extractSessionUsageEvents({
      session: sessionOf("s", harness, [
        turn("t1", NOW, { durationMs: 4000, turnMetrics: METRICS }),
      ]),
      projectCwd: "/work/app",
    });
    expect(event).toMatchObject({
      source: "host_turn",
      provider: harness,
      model: `${harness}:default`,
      project: "/work/app",
      durationMs: 4000,
      input: 1000,
      output: 200,
      cacheRead: 300,
      cacheWrite5m: 50,
      cacheWrite1h: 0,
      actorKind: "main",
      parentSessionId: null,
    });
  });

  it("keeps unreported Antigravity measurements unknown", () => {
    const [event] = extractSessionUsageEvents({
      session: sessionOf("s", "antigravity", [
        turn("t", NOW, { turnMetrics: { outputTokens: 5 } }),
      ]),
      projectCwd: "",
    });
    expect(event).toMatchObject({ input: null, cacheRead: null, output: 5, cacheWrite5m: null });
  });

  it("removes the cached share from codex input", () => {
    const [event] = extractSessionUsageEvents({
      session: sessionOf("s", "codex", [turn("t1", NOW, { turnMetrics: METRICS })]),
      projectCwd: "",
    });
    expect(event).toMatchObject({ input: 700, output: 200, cacheRead: 300, cacheWrite5m: 50 });
  });

  it("never lets codex input go negative", () => {
    const [event] = extractSessionUsageEvents({
      session: sessionOf("s", "codex", [
        turn("t1", NOW, { turnMetrics: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 99 } }),
      ]),
      projectCwd: "",
    });
    expect(event.input).toBe(0);
  });

  it("uses the turn's own provider and model over the session's", () => {
    const [event] = extractSessionUsageEvents({
      session: sessionOf("s", "claude", [
        turn("t1", NOW, {
          turnModel: { harness: "codex", id: "gpt-x", name: "GPT X" },
          turnMetrics: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 40 },
        }),
      ]),
      projectCwd: "",
    });
    expect(event).toMatchObject({ provider: "codex", model: "gpt-x", input: 60 });
  });

  it("records a turn without metrics with null counters, never zeros", () => {
    const [event] = extractSessionUsageEvents({
      session: sessionOf("s", "cursor", [turn("t1", NOW, { durationMs: 1234 })]),
      projectCwd: "",
    });
    expect(event).toMatchObject({
      durationMs: 1234,
      input: null,
      output: null,
      cacheRead: null,
      cacheWrite5m: null,
      cacheWrite1h: null,
    });
  });

  it("skips drafts, assistant blocks and turns without a start time", () => {
    const events = extractSessionUsageEvents({
      session: sessionOf("s", "claude", [
        turn("draft", NOW, { draft: true }),
        { id: "a", role: "assistant", text: "hi", startedAt: NOW } as Block,
        { id: "none", role: "user", text: "x" } as Block,
        turn("nan", Number.NaN),
        turn("ok", NOW),
      ]),
      projectCwd: "",
    });
    expect(events.map((event) => event.eventKey)).toEqual(["host_turn:s:ok"]);
  });

  it("keys turns deterministically and buckets them into 15-minute slots", () => {
    const startedAt = Date.parse("2026-12-10T10:14:59Z");
    const [event] = extractSessionUsageEvents({
      session: sessionOf("s", "claude", [turn("t1", startedAt)]),
      projectCwd: "",
    });
    expect(event.eventKey).toBe("host_turn:s:t1");
    expect(event.timestampMs).toBe(startedAt);
    expect(event.slot).toBe(Date.parse("2026-12-10T10:00:00Z") / 1000);
  });

  it("falls back to the start time when a turn has no id", () => {
    const [event] = extractSessionUsageEvents({
      session: sessionOf("s", "claude", [turn("", NOW)]),
      projectCwd: "",
    });
    expect(event.eventKey).toBe(`host_turn:s:${NOW}`);
  });

  it("links a delegated child to its parent session", () => {
    const parent = {
      parentSessionId: "parent-1",
      runId: "run-1",
      kind: "subagent",
      model: "claude:sonnet",
      startedAt: NOW,
    };
    const [event] = extractSessionUsageEvents({
      session: sessionOf("child", "claude", [turn("t1", NOW)], {
        title: "Review: L1 + L2 diffs",
        modelSettings: { [DELEGATION_PARENT_KEY]: JSON.stringify(parent) },
      }),
      projectCwd: "",
    });
    expect(event).toMatchObject({
      actorKind: "delegated",
      parentSessionId: "parent-1",
      subagentId: "child",
      subagentLabel: "Review: L1 + L2 diffs",
    });
  });

  it.each([
    ["crew", "crew"],
    ["task", "task"],
    ["goal", "task"],
    ["steward", "task"],
    ["automation", "automation"],
  ] as const)("classifies %s background work as %s", (kind, actorKind) => {
    const owner = { kind, id: "owner-1", role: "worker" };
    const [event] = extractSessionUsageEvents({
      session: sessionOf("bg", "codex", [turn("t1", NOW)], {
        orchestrationLeadId: "lead-1",
        modelSettings: { [BACKGROUND_OWNER_KEY]: JSON.stringify(owner) },
      }),
      projectCwd: "",
    });
    expect(event).toMatchObject({ actorKind, parentSessionId: "lead-1", subagentId: "bg" });
  });

  it("has no parent for background work without a lead", () => {
    const [event] = extractSessionUsageEvents({
      session: sessionOf("bg", "codex", [turn("t1", NOW)], {
        modelSettings: {
          [BACKGROUND_OWNER_KEY]: JSON.stringify({ kind: "task", id: "x", role: "worker" }),
        },
      }),
      projectCwd: "",
    });
    expect(event.parentSessionId).toBeNull();
  });

  it("carries the account label and kind, defaulting to personal", () => {
    const session = sessionOf("s", "claude", [turn("t1", NOW)], { providerAccountId: "work" });
    const [styled] = extractSessionUsageEvents({
      session,
      projectCwd: "",
      accountLabel: "Work",
      accountKind: "work",
    });
    expect(styled).toMatchObject({ accountId: "work", accountLabel: "Work", accountKind: "work" });
    const [plain] = extractSessionUsageEvents({
      session: sessionOf("s", "claude", [turn("t", NOW)]),
      projectCwd: "",
    });
    expect(plain).toMatchObject({ accountId: "default", accountKind: "personal" });
  });
});

async function openStore() {
  const directory = mkdtempSync(join(tmpdir(), "ledger-turn-sync-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await store.ready;
  const project = await store.addProject(directory, "Ledger");
  return { store, project, directory };
}

const eventCount = async (store: HostStore, where = "1=1", ...params: string[]) =>
  Number(
    (await store.db.prepare(`SELECT count(*) AS n FROM usage_events WHERE ${where}`).get(...params))
      ?.n,
  );

describe("syncSessionUsageToLedger", () => {
  it("replaces a local Antigravity snapshot with direct counters on the same persisted turn", async () => {
    const { store, project } = await openStore();
    const base = sessionOf("host", "antigravity", [turn("t1", NOW - 1000)], {
      providerSessionId: "native",
    });
    const local = applyHarnessEvent(base, {
      type: "turn.metrics",
      inputTokens: 120,
      cacheReadTokens: 200,
      outputTokens: 15,
    });
    const sync = (session: Session) =>
      syncSessionUsageToLedger(store, hostSession(session, project.id), NOW);
    const total = () =>
      store.db
        .prepare(
          "SELECT count(*) AS n,sum(input_tokens+cache_read_tokens+output_tokens) AS tokens FROM usage_events WHERE source='host_turn'",
        )
        .get();
    await sync(local);
    await sync(local);
    expect(await total()).toMatchObject({ n: 1, tokens: 335 });
    const direct = applyHarnessEvent(local, {
      type: "turn.metrics",
      inputTokens: 130,
      cacheReadTokens: 200,
      outputTokens: 15,
    });
    await sync(direct);
    await sync(direct);
    expect(await total()).toMatchObject({ n: 1, tokens: 345 });
  });

  it("writes each turn once however often the session is synced", async () => {
    const { store, project, directory } = await openStore();
    const value = hostSession(
      sessionOf("s1", "claude", [
        turn("t1", NOW - 3600_000, {
          durationMs: 1000,
          turnMetrics: { inputTokens: 10, outputTokens: 5 },
        }),
        turn("t2", NOW - 1800_000),
      ]),
      project.id,
    );
    expect(await syncSessionUsageToLedger(store, value, NOW)).toBe(2);
    expect(await syncSessionUsageToLedger(store, value, NOW)).toBe(0);
    // A different nowMs changes nothing either: keys are deterministic.
    const changed = hostSession(
      sessionOf("s1", "claude", [
        turn("t1", NOW - 3600_000, {
          durationMs: 1000,
          turnMetrics: { inputTokens: 10, outputTokens: 5 },
        }),
        turn("t2", NOW - 1800_000, { turnMetrics: { inputTokens: 7, outputTokens: 1 } }),
      ]),
      project.id,
    );
    // Only t2 changed. Keep t1 and its historical slot untouched.
    expect(await syncSessionUsageToLedger(store, changed, NOW + 1)).toBe(1);
    expect(await syncSessionUsageToLedger(store, changed, NOW + 2)).toBe(0);
    expect(
      await store.db
        .prepare("SELECT updated_at FROM usage_events WHERE event_key=?")
        .get("host_turn:s1:t1"),
    ).toEqual({ updated_at: NOW });
    expect(await eventCount(store)).toBe(2);
    const row = await store.db
      .prepare("SELECT input_tokens, project FROM usage_events WHERE event_key=?")
      .get("host_turn:s1:t2");
    expect(row).toMatchObject({ input_tokens: 7, project: directory });
  });

  it("counts turns once after the chat moves to another provider", async () => {
    const { store, project, directory } = await openStore();
    const first = turn("t1", NOW - 3600_000, {
      turnModel: { harness: "antigravity", id: "antigravity:gemini-4-neon", name: "Gemini" },
      turnMetrics: { inputTokens: 10, outputTokens: 5 },
    });
    const running = hostSession(
      sessionOf("live", "antigravity", [first], { providerSessionId: "agy-1" }),
      project.id,
    );
    await syncSessionUsageToLedger(store, running, NOW);
    const second = turn("t2", NOW - 60_000, {
      turnModel: { harness: "claude", id: "claude:opus", name: "Opus" },
    });
    const moved = (id: string) =>
      hostSession(
        sessionOf(id, "claude", [first, second], {
          providerSessionId: "claude-1",
          providerAccountId: "work",
        }),
        project.id,
      );
    await syncSessionUsageToLedger(store, moved("live"), NOW);
    // This chat was only ever recorded after the move.
    await syncSessionUsageToLedger(store, moved("late"), NOW);
    const identities = await store.db
      .prepare(
        "SELECT event_key, account_id, provider_session_id FROM usage_events ORDER BY event_key",
      )
      .all();
    expect(identities.map((row) => Object.values(row))).toEqual([
      ["host_turn:late:t1", "default", ""],
      ["host_turn:late:t2", "work", "claude-1"],
      ["host_turn:live:t1", "default", "agy-1"],
      ["host_turn:live:t2", "work", "claude-1"],
    ]);
    const [turnEvent] = extractSessionUsageEvents({
      session: running.session,
      projectCwd: directory,
    });
    await upsertUsageEvents(
      store.db,
      [{ ...turnEvent!, eventKey: "cli:1", source: "cli_log", accountId: "other", input: 900 }],
      NOW,
    );
    const { rollups } = await queryUsageLedger(
      store.db,
      "host",
      { sinceMs: NOW - DAY, untilMs: NOW },
      NOW,
    );
    const input = rollups.filter((row) => row.provider === "antigravity").map((row) => row.input);
    // The late chat's turn is the provider record's; the live one ran in another account's session.
    expect(input.sort((a, b) => a - b)).toEqual([10, 900]);
  });

  it("resolves the account label and kind from the owner's styles", async () => {
    const { store, project } = await openStore();
    await saveProviderAccountStyles(store, {
      codex: {
        work: { label: "Acme Work", kind: "work" },
        shared1: { label: "Team", kind: "shared" },
      },
    });
    const sync = (id: string, account?: string) =>
      syncSessionUsageToLedger(
        store,
        hostSession(
          sessionOf(id, "codex", [turn("t", NOW - 1000)], { providerAccountId: account }),
          project.id,
        ),
        NOW,
      );
    await sync("a", "work");
    await sync("b", "shared1");
    await sync("c");
    const read = async (id: string) =>
      store.db
        .prepare(
          "SELECT account_id, account_label, account_kind FROM usage_events WHERE session_id=?",
        )
        .get(id);
    expect(await read("a")).toMatchObject({ account_label: "Acme Work", account_kind: "work" });
    expect(await read("b")).toMatchObject({ account_label: "Team", account_kind: "shared" });
    expect(await read("c")).toMatchObject({ account_id: "default", account_kind: "personal" });
  });

  it("records a registered sub-folder under its repository and never a raw profile id", async () => {
    const { store, directory } = await openStore();
    const nested = await store.addProject(join(directory, "src-tauri"), "src-tauri");
    const raw = "account-2910468d-e6d4-42be-afd4-a9b5ee27433e";
    await syncSessionUsageToLedger(
      store,
      hostSession(
        sessionOf("nested", "claude", [turn("t", NOW - 1000)], { providerAccountId: raw }),
        nested.id,
      ),
      NOW,
    );
    expect(
      await store.db
        .prepare("SELECT project, account_label FROM usage_events WHERE session_id=?")
        .get("nested"),
    ).toEqual({ project: directory, account_label: "Account" });
  });

  it("stores delegated and background actors with their parents", async () => {
    const { store, project } = await openStore();
    await syncSessionUsageToLedger(
      store,
      hostSession(
        sessionOf("child", "claude", [turn("t", NOW - 1000)], {
          providerSessionId: "cli-child",
          modelSettings: {
            [DELEGATION_PARENT_KEY]: JSON.stringify({
              parentSessionId: "main-1",
              runId: "r",
              kind: "subagent",
              model: "m",
              startedAt: NOW,
            }),
          },
        }),
        project.id,
      ),
      NOW,
    );
    expect(
      await store.db
        .prepare(
          "SELECT actor_kind, parent_session_id, provider_session_id FROM usage_events WHERE session_id=?",
        )
        .get("child"),
    ).toMatchObject({
      actor_kind: "delegated",
      parent_session_id: "main-1",
      provider_session_id: "cli-child",
    });
  });

  it("never throws into the caller when the ledger is unavailable", async () => {
    const { store, project } = await openStore();
    await store.db.exec("DROP TABLE usage_events");
    await expect(
      syncSessionUsageToLedger(
        store,
        hostSession(sessionOf("s", "claude", [turn("t", NOW - 1000)]), project.id),
        NOW,
      ),
    ).resolves.toBe(0);
  });

  it("mirrors a settled save into the ledger without being asked", async () => {
    const { store, project } = await openStore();
    const startedAt = Date.now() - 60_000;
    await store.save(
      hostSession(
        sessionOf("auto", "claude", [
          turn("t1", startedAt, { turnMetrics: { inputTokens: 3, outputTokens: 2 } }),
        ]),
        project.id,
        { updatedAt: Date.now() },
      ),
      {},
    );
    await expect.poll(() => eventCount(store, "session_id=?", "auto")).toBe(1);
  });
});

describe("backfillSessionsToLedger", () => {
  it("scans the last 365 days once and marks it done", async () => {
    const { store, project } = await openStore();
    const save = (id: string, ageDays: number, harness = "claude") =>
      store.save(
        hostSession(
          sessionOf(id, harness, [
            turn(`${id}-t`, NOW - ageDays * DAY, {
              turnMetrics: { inputTokens: 5, outputTokens: 1 },
            }),
          ]),
          project.id,
          // Running saves are not mirrored live, so only the backfill can fill the ledger.
          { status: "running", updatedAt: NOW - ageDays * DAY },
        ),
        {},
      );
    await save("recent", 1);
    await save("year", 300, "codex");
    await save("ancient", 400);

    const first = await backfillSessionsToLedger(store, NOW);
    expect(first).toEqual({ sessionsScanned: 2, eventsUpserted: 2 });
    expect(await eventCount(store, "session_id IN ('recent','year')")).toBe(2);
    expect(await eventCount(store, "session_id='ancient'")).toBe(0);
    expect(
      await store.db.prepare("SELECT value FROM usage_ledger_meta WHERE key='backfill_done'").get(),
    ).toMatchObject({ value: "v3" });

    await save("late", 2);
    expect(await backfillSessionsToLedger(store, NOW)).toEqual({
      sessionsScanned: 0,
      eventsUpserted: 0,
    });
    expect(await eventCount(store, "session_id='late'")).toBe(0);
  });

  it("walks more sessions than one batch holds", async () => {
    const { store, project } = await openStore();
    for (let index = 0; index < 45; index++)
      await store.save(
        hostSession(
          sessionOf(`bulk-${index}`, "pi", [turn(`t${index}`, NOW - index * 60_000)]),
          project.id,
          // Equal timestamps exercise the id tiebreak of the cursor.
          { status: "running", updatedAt: NOW - Math.floor(index / 3) * 60_000 },
        ),
        {},
      );
    expect(await backfillSessionsToLedger(store, NOW)).toEqual({
      sessionsScanned: 45,
      eventsUpserted: 45,
    });
    expect(await eventCount(store, "provider='pi'")).toBe(45);
  });
});
