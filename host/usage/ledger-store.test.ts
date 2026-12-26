import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_LEDGER_RETENTION_DAYS } from "../../src/shared/model/host-contracts/usage-ledger";
import { StoreDatabase } from "../store-db";
import { initUsageLedgerTables } from "./ledger-schema";
import {
  createUsageProjectResolver,
  migrateCliUsageIdentities,
  migrateUsageProjects,
  pruneUsageLedger,
  queryUsageLedger,
  upsertUsageEvents,
  usageAccountLabel,
  type UsageEventInput,
} from "./ledger-store";

const slot = 1_800_000_000;
const timestampMs = slot * 1000 + 5000;
const now = timestampMs + 10_000;
const window = { sinceMs: timestampMs - 5, untilMs: now };

function event(eventKey: string, fields: Partial<UsageEventInput> = {}): UsageEventInput {
  return {
    eventKey,
    source: "host_turn",
    slot,
    timestampMs,
    provider: "claude",
    accountId: "default",
    accountLabel: "Default",
    accountKind: "personal",
    model: "opus",
    project: "/project",
    sessionId: "main",
    parentSessionId: null,
    actorKind: "main",
    subagentId: null,
    subagentLabel: null,
    title: "Main session",
    durationMs: 420,
    input: 100,
    output: 50,
    cacheRead: null,
    cacheWrite5m: null,
    cacheWrite1h: null,
    ...fields,
  };
}

describe("usage ledger store", () => {
  let db: StoreDatabase;
  beforeEach(async () => {
    db = new StoreDatabase(":memory:");
    await initUsageLedgerTables(db);
  });
  afterEach(async () => db.close());

  it("covers project discovery and affected slots with one index", async () => {
    for (const sql of [
      "SELECT DISTINCT project FROM usage_events",
      "SELECT DISTINCT slot FROM usage_events WHERE project IN (SELECT json_extract(value, '$[0]') FROM json_each('[]')) ORDER BY slot",
    ]) {
      const plan = await db.prepare("EXPLAIN QUERY PLAN " + sql).all();
      expect(
        plan.some((row) => String(row.detail).includes("COVERING INDEX usage_events_project_slot")),
      ).toBe(true);
    }
  });

  it("uses the first event key on a latest timestamp tie without dropping earlier usage", async () => {
    await upsertUsageEvents(
      db,
      [
        event("a", { title: "older" }),
        event("z", { title: "later key", timestampMs: timestampMs + 1 }),
        event("b", { title: "winner", timestampMs: timestampMs + 1 }),
      ],
      now,
    );
    const result = await queryUsageLedger(db, "host", window, now);
    expect(result.sessions).toMatchObject([
      { title: "winner", input: 300, startedAt: timestampMs, lastActivityAt: timestampMs + 1 },
    ]);
  });

  it("keeps latest metadata within the selected parent, account and session on ties", async () => {
    await upsertUsageEvents(
      db,
      [
        event("a", { parentSessionId: "old", title: "other parent" }),
        event("b", { parentSessionId: "lead", accountId: "another", title: "other account" }),
        event("c", { parentSessionId: "lead", sessionId: "sibling", title: "other child" }),
        event("d", { parentSessionId: "lead", title: "selected" }),
        event("e", { parentSessionId: "lead", title: "later key" }),
      ],
      now,
    );
    const result = await queryUsageLedger(db, "host", { ...window, sessionId: "lead" }, now);
    expect(result.sessions).toHaveLength(3);
    expect(
      result.sessions.find((row) => row.sessionId === "main" && row.accountId === "default"),
    ).toMatchObject({ title: "selected", parentSessionId: "lead", input: 200 });
  });

  it("adds the provider session column to an existing ledger without losing events", async () => {
    await upsertUsageEvents(db, [event("legacy")], now);
    await db.exec(`
      DROP INDEX idx_usage_events_provider_session;
      DROP INDEX idx_usage_events_cli_session;
      DROP INDEX idx_usage_events_host_session;
      ALTER TABLE usage_events DROP COLUMN provider_session_id;
    `);
    await initUsageLedgerTables(db);
    await initUsageLedgerTables(db);
    expect(
      await db.prepare("SELECT event_key, provider_session_id FROM usage_events").get(),
    ).toEqual({ event_key: "legacy", provider_session_id: null });
  });

  it.each(["claude", "codex"])(
    "unifies %s sessions across slots and projects",
    async (provider) => {
      const identity = { provider, providerSessionId: "external" };
      const later = { slot: slot + 900, timestampMs: timestampMs + 900_000 };
      const host = event("host", {
        ...identity,
        sessionId: "delegated",
        parentSessionId: "lead",
        actorKind: "delegated",
        title: "Review",
        subagentLabel: "Reviewer",
        accountLabel: "Team",
        accountKind: "work",
      });
      const cli = event("cli", {
        ...identity,
        ...later,
        source: "cli_log",
        project: "/project/worktree",
        sessionId: "external",
        input: 25,
      });
      await upsertUsageEvents(db, [host], now);
      await upsertUsageEvents(
        db,
        [
          cli,
          {
            ...cli,
            eventKey: "agent",
            sessionId: "agent",
            actorKind: "provider_subagent",
            parentSessionId: "external",
            input: 10,
          },
          event("untied", {
            ...identity,
            ...later,
            providerSessionId: "unrelated",
            sessionId: "unrelated",
            project: cli.project,
          }),
        ],
        now,
      );
      const range = { sinceMs: slot * 1000, untilMs: (slot + 1800) * 1000 };
      const result = await queryUsageLedger(db, "host", range, now);
      expect(result.rollups.reduce((sum, row) => sum + row.input, 0)).toBe(135);
      expect(result.rollups).toContainEqual(
        expect.objectContaining({
          slot: slot + 900,
          input: 25,
          actorKind: "delegated",
          accountKind: "work",
        }),
      );
      const filtered = await queryUsageLedger(
        db,
        "host",
        { ...range, sessionId: "delegated" },
        now,
      );
      expect(filtered.sessions).toHaveLength(2);
      expect(filtered.sessions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sessionId: "delegated",
            title: "Review",
            actorKind: "delegated",
            parentSessionId: "lead",
            subagentLabel: "Reviewer",
            accountLabel: "Team",
            accountKind: "work",
            input: 25,
            durationMs: 420,
            timedTurns: 1,
          }),
          expect.objectContaining({ sessionId: "agent", parentSessionId: "delegated", input: 10 }),
        ]),
      );
    },
  );

  it("uses CLI tokens per covered provider and account, retaining Host duration", async () => {
    const events = [
      event("host"),
      event("other-account", { accountId: "work", accountKind: "work" }),
      event("other-provider", { provider: "grok" }),
      event("other-provider-cli", {
        provider: "grok",
        source: "cli_log",
        durationMs: 999,
        input: 900,
      }),
      event("cli", {
        source: "cli_log",
        durationMs: null,
        input: 18,
        cacheWrite5m: 7,
        cacheWrite1h: 12,
      }),
    ];
    await upsertUsageEvents(db, events, now);
    await upsertUsageEvents(db, events, now);
    const result = await queryUsageLedger(
      db,
      "host",
      { sinceMs: slot * 1000, untilMs: (slot + 900) * 1000 },
      now,
    );
    expect(result.rollups).toEqual([
      expect.objectContaining({
        provider: "claude",
        accountId: "default",
        input: 18,
        cacheWrite5m: 7,
        cacheWrite1h: 12,
        durationMs: 420,
        turns: 1,
        meteredTurns: 1,
      }),
      expect.objectContaining({
        provider: "claude",
        accountId: "work",
        input: 100,
        durationMs: 420,
      }),
      expect.objectContaining({ provider: "grok", input: 900, durationMs: 420 }),
    ]);
    expect(
      result.sessions.find(
        (session) => session.provider === "claude" && session.accountId === "default",
      ),
    ).toMatchObject({ input: 18, durationMs: 420, timedTurns: 1, meteredTurns: 1 });
  });

  it("replaces event dimensions and recomputes both previous and new slots", async () => {
    await upsertUsageEvents(
      db,
      [event("host"), event("move", { source: "cli_log", input: 30 })],
      now,
    );
    await upsertUsageEvents(
      db,
      [
        event("move", {
          slot: slot + 900,
          timestampMs: timestampMs + 900_000,
          source: "cli_log",
          provider: "codex",
          input: 40,
        }),
      ],
      now,
    );
    const result = await queryUsageLedger(db, "host", { ...window, untilMs: now + 900_000 }, now);
    expect(result.rollups).toEqual([
      expect.objectContaining({ slot: slot + 900, provider: "codex", input: 40, durationMs: 0 }),
      expect.objectContaining({ slot, provider: "claude", input: 100, durationMs: 420 }),
    ]);
  });

  it("filters partial slots and includes matching child sessions", async () => {
    await upsertUsageEvents(
      db,
      [
        event("old", { timestampMs: timestampMs - 10 }),
        event("host"),
        event("child", {
          source: "cli_log",
          sessionId: "main/subagent/agent",
          parentSessionId: "main",
          subagentId: "agent",
          subagentLabel: "agent",
          actorKind: "provider_subagent",
          durationMs: null,
          input: 23,
          timestampMs: timestampMs + 1,
        }),
        event("other", { provider: "grok", sessionId: "other", input: 900 }),
        event("future", { timestampMs: now, durationMs: 10_000 }),
      ],
      now,
    );
    const result = await queryUsageLedger(db, "host", { ...window, sessionId: "main" }, now);
    expect(result.sessions).toEqual([
      expect.objectContaining({
        sessionId: "main/subagent/agent",
        parentSessionId: "main",
        actorKind: "provider_subagent",
        subagentLabel: "agent",
        input: 23,
        timedTurns: 0,
      }),
      expect.objectContaining({ sessionId: "main", input: 0, durationMs: 420, timedTurns: 1 }),
    ]);
    expect(result.rollups.reduce((sum, row) => sum + row.durationMs, 0)).toBe(420);
    expect(
      (await queryUsageLedger(db, "host", { ...window, includeSessions: false }, now)).sessions,
    ).toEqual([]);
  });

  it("drops expired inputs and preserves the retained portion of the boundary slot", async () => {
    const cutoff = timestampMs;
    const pruneAt = cutoff + USAGE_LEDGER_RETENTION_DAYS * 86_400_000;
    const oldSlot = event("old-slot", { slot: slot - 900, timestampMs: timestampMs - 900_000 });
    const boundary = event("old-boundary", { timestampMs: cutoff - 1 });
    await upsertUsageEvents(db, [oldSlot, boundary, event("retained", { input: 12 })], now);
    expect(
      await upsertUsageEvents(db, [event("expired", { timestampMs: cutoff - 1 })], pruneAt),
    ).toBe(0);
    expect(await pruneUsageLedger(db, pruneAt)).toEqual({ deletedEvents: 2, deletedRollups: 1 });
    const result = await queryUsageLedger(db, "host", { sinceMs: 0 }, pruneAt);
    expect(result.sinceMs).toBe(cutoff);
    expect(result.rollups).toEqual([expect.objectContaining({ slot, input: 12, turns: 1 })]);
    expect(await db.prepare("SELECT input_tokens FROM usage_rollups_15m").get()).toEqual({
      input_tokens: 12,
    });
  });

  it("handles thousands of events sharing one provider_session_id without quadratic join blowup", async () => {
    const count = 4_000;
    const sessionId = "heavy-session";
    const host = event("host-heavy", {
      provider: "claude",
      providerSessionId: sessionId,
      sessionId: "host-main",
      actorKind: "delegated",
      parentSessionId: "lead",
      title: "Heavy review",
      accountLabel: "Work",
      accountKind: "work",
      durationMs: 750,
      input: 999,
      output: 500,
    });
    const cliEvents: UsageEventInput[] = Array.from({ length: count }, (_, index) => {
      const slotOffset = (index % 8) * 900;
      return event(`cli-heavy-${index}`, {
        source: "cli_log",
        provider: "claude",
        providerSessionId: sessionId,
        sessionId,
        slot: slot + slotOffset,
        timestampMs: timestampMs + slotOffset * 1000 + index,
        durationMs: null,
        input: 3,
        output: 2,
      });
    });

    await upsertUsageEvents(db, [host], now);

    const startMs = performance.now();
    const upserted = await upsertUsageEvents(db, cliEvents, now);
    // Re-upsert a batch to exercise both pre- and post-upsert related-slot lookups on a populated session.
    await upsertUsageEvents(db, cliEvents.slice(0, 500), now);
    const elapsedMs = performance.now() - startMs;

    expect(upserted).toBe(count);
    // Pre-fix cartesian self-join on 4,000 events (16M rows x 2) took many seconds; deduplicated query is fast.
    expect(elapsedMs).toBeLessThan(5_000);

    const result = await queryUsageLedger(
      db,
      "host",
      { sinceMs: slot * 1000, untilMs: (slot + 8 * 900) * 1000 },
      now,
    );
    expect(result.rollups.reduce((sum, row) => sum + row.input, 0)).toBe(count * 3);
    expect(result.rollups.reduce((sum, row) => sum + row.output, 0)).toBe(count * 2);
    expect(result.rollups.reduce((sum, row) => sum + row.durationMs, 0)).toBe(750);
    expect(
      result.rollups.every((row) => row.actorKind === "delegated" && row.accountKind === "work"),
    ).toBe(true);
  });

  it("folds stored worktree and sub-folder projects into their repository once", async () => {
    const repo = "G:\\code\\app";
    await upsertUsageEvents(
      db,
      [
        event("root", { project: repo }),
        event("sub", { project: `${repo}\\src-tauri`, source: "cli_log", sessionId: "cli" }),
        event("tree", {
          project: "C:\\Users\\me\\.bycoda\\worktrees\\app\\feat-review-d4bd8befc6390e53",
          source: "cli_log",
          sessionId: "cli-2",
          slot: slot + 900,
          timestampMs: timestampMs + 900_000,
        }),
      ],
      now + 900_000,
    );
    const resolver = createUsageProjectResolver([repo, `${repo}\\src-tauri`]);
    expect(await migrateUsageProjects(db, resolver, now + 900_000)).toBe(2);
    const prepare = vi.spyOn(db, "prepare");
    expect(await migrateUsageProjects(db, resolver, now + 900_000)).toBe(0);
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockRestore();
    await migrateCliUsageIdentities(db, now + 900_000);
    const exec = vi.spyOn(db, "exec");
    await migrateCliUsageIdentities(db, now + 900_000);
    expect(exec).not.toHaveBeenCalled();
    exec.mockRestore();

    const result = await queryUsageLedger(
      db,
      "host",
      { sinceMs: timestampMs - 5, untilMs: now + 900_000 },
      now + 900_000,
    );
    expect(new Set(result.rollups.map((row) => row.project))).toEqual(new Set([repo]));
    expect(new Set(result.sessions.map((row) => row.project))).toEqual(new Set([repo]));
    expect(
      await db.prepare("SELECT COUNT(DISTINCT project) AS n FROM usage_rollups_15m").get(),
    ).toEqual({ n: 1 });
  });

  it("never shows a raw profile id as the account label", async () => {
    const raw = "account-ee4f0373-d06c-406a-9eb3-135f622ab501";
    await upsertUsageEvents(
      db,
      [
        event("raw", { accountId: raw, accountLabel: raw }),
        event("named", { accountId: "work", accountLabel: "Acme", sessionId: "other" }),
      ],
      now,
    );
    const plain = await queryUsageLedger(db, "host", window, now);
    expect(plain.sessions.map((row) => [row.accountId, row.accountLabel]).sort()).toEqual([
      [raw, "Account"],
      ["work", "Acme"],
    ]);
    expect(plain.rollups.find((row) => row.accountId === raw)?.accountLabel).toBe("Account");
    const renamed = await queryUsageLedger(
      db,
      "host",
      window,
      now,
      new Map([[`claude:${raw}`, "Personal"]]),
    );
    expect(renamed.rollups.find((row) => row.accountId === raw)?.accountLabel).toBe("Personal");
    expect(usageAccountLabel("default", "")).toBe("Default");
    expect(usageAccountLabel(raw, "Former Client")).toBe("Former Client");
  });
});

describe("usage project resolver", () => {
  const monorepo = "G:\\Projects\\monorepo";
  const resolver = createUsageProjectResolver([
    "G:\\Projects",
    monorepo,
    "G:/Projects/monorepo",
    `${monorepo}\\mobile`,
    `${monorepo}\\src-tauri`,
    "C:\\Users\\me\\.bycoda\\worktrees\\monorepo\\by-618c4cba-6bb188e9568886fc",
    "/home/me/studio",
  ]);

  it.each([
    [`${monorepo}\\src`, monorepo],
    [`${monorepo}\\src-tauri\\src`, monorepo],
    [`${monorepo}\\temp\\local\\film`, monorepo],
    [`${monorepo}\\.claude\\worktrees\\ui-hardening\\src`, monorepo],
    [
      "C:\\Users\\me\\.bycoda\\worktrees\\monorepo\\feat-document-review-d4bd8befc6390e53",
      monorepo,
    ],
    [
      "C:\\Users\\me\\.bycoda\\worktrees\\monorepo\\by-618c4cba-6bb188e9568886fc\\mobile",
      `${monorepo}\\mobile`,
    ],
    ["G:\\Projects\\monorepo-worktrees\\wtm-integration", monorepo],
    ["G:\\Projects\\monorepo-wt-quota", monorepo],
    ["g:/projects/MONOREPO/", monorepo],
    [`${monorepo}\\mobile\\src\\features`, `${monorepo}\\mobile`],
    ["/home/me/.codex/worktrees/1a2b/studio/src", "/home/me/studio"],
    ["/home/me/.cursor/worktrees/unknown/feat-x", "/home/me/.cursor/worktrees/unknown"],
    ["/home/me/other/src-tauri/src", "/home/me/other"],
  ])("folds %s", (path, expected) => {
    expect(resolver.resolve(path)).toBe(expected);
  });

  it.each([
    "G:\\Projects\\Firisbe\\ui-tests",
    `${monorepo}\\mobile`,
    "/home/me/src/tool",
    "",
    "/project",
  ])("keeps %s", (path) => {
    expect(resolver.resolve(path)).toBe(path);
  });

  it("changes its fingerprint only with the repositories it anchors", () => {
    expect(createUsageProjectResolver([monorepo, `${monorepo}\\src`]).fingerprint).toBe(
      createUsageProjectResolver([monorepo]).fingerprint,
    );
    expect(createUsageProjectResolver([monorepo, "/x"]).fingerprint).not.toBe(
      createUsageProjectResolver([monorepo]).fingerprint,
    );
  });
});
