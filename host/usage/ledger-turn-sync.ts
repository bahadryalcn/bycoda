import { createHash } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type { Session } from "../../src/features/sessions/model/session";
import {
  DELEGATION_PARENT_KEY,
  decodeDelegationParent,
  sessionBackgroundOwner,
} from "../../src/shared/model/host-contracts/delegation";
import {
  USAGE_LEDGER_RETENTION_DAYS,
  USAGE_LEDGER_SLOT_SECONDS,
  type UsageAccountKind,
  type UsageActorKind,
} from "../../src/shared/model/host-contracts/usage-ledger";
import {
  readProviderAccountStyles,
  type ProviderAccountStyles,
} from "../providers/provider-account-styles";
import type { HostStore } from "../store";
import {
  createUsageProjectResolver,
  EARLIER_PROVIDER_SESSION,
  upsertUsageEvents,
  usageAccountLabel,
  type UsageEventInput,
  type UsageProjectResolver,
} from "./ledger-store";

const DAY_MS = 86_400_000;
/** Bumped when the backfill rules change so the next start scans the window again. */
const BACKFILL_VERSION = "v3";
const BACKFILL_KEY = "backfill_done";
const BACKFILL_BATCH = 20;
const STYLES_TTL_MS = 30_000;
const FINGERPRINTS_MAX = 10_000;

const counter = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

type ExtractInput = {
  session: Session;
  projectCwd: string;
  accountLabel?: string;
  accountKind?: UsageAccountKind;
};

type Actor = Pick<
  UsageEventInput,
  "actorKind" | "parentSessionId" | "subagentId" | "subagentLabel"
>;

function actorOf(session: Session): Actor {
  const delegated = decodeDelegationParent(session.modelSettings?.[DELEGATION_PARENT_KEY]);
  if (delegated)
    return {
      actorKind: "delegated",
      parentSessionId: delegated.parentSessionId,
      subagentId: session.id,
      subagentLabel: session.title || null,
    };
  const owner = sessionBackgroundOwner(session);
  if (owner) {
    const actorKind: UsageActorKind =
      owner.kind === "crew" ? "crew" : owner.kind === "automation" ? "automation" : "task";
    return {
      actorKind,
      parentSessionId: session.orchestrationLeadId ?? null,
      subagentId: session.id,
      subagentLabel: session.title || null,
    };
  }
  return { actorKind: "main", parentSessionId: null, subagentId: null, subagentLabel: null };
}

/**
 * One ledger event per submitted user turn. A turn without provider metrics keeps its token
 * counters `null` (never 0) so rollups can tell "not reported" from "nothing used".
 */
export function extractSessionUsageEvents(input: ExtractInput): UsageEventInput[] {
  const { session, projectCwd } = input;
  const actor = actorOf(session);
  const events: UsageEventInput[] = [];
  for (const block of session.blocks) {
    const startedAt = block.startedAt;
    if (
      block.role !== "user" ||
      block.draft ||
      typeof startedAt !== "number" ||
      !Number.isFinite(startedAt)
    )
      continue;
    const provider = block.turnModel?.harness ?? session.harness ?? "";
    // The session names only its current provider's account and conversation.
    const current = !session.harness || provider === session.harness;
    const metrics = block.turnMetrics;
    const rawInput = counter(metrics?.inputTokens);
    const rawOutput = counter(metrics?.outputTokens);
    const agy = provider === "antigravity";
    const metered = rawInput !== null || rawOutput !== null;
    const cacheRead = counter(metrics?.cacheReadTokens) ?? 0;
    // Codex reports `inputTokens` including its cached share; every other provider excludes it.
    const uncached =
      provider === "codex" ? Math.max(0, (rawInput ?? 0) - cacheRead) : (rawInput ?? 0);
    events.push({
      eventKey: `host_turn:${session.id}:${block.id || startedAt}`,
      source: "host_turn",
      slot: Math.floor(startedAt / 1000 / USAGE_LEDGER_SLOT_SECONDS) * USAGE_LEDGER_SLOT_SECONDS,
      timestampMs: startedAt,
      provider,
      accountId: (current && session.providerAccountId) || "default",
      accountLabel: input.accountLabel ?? "",
      accountKind: input.accountKind ?? "personal",
      model: block.turnModel?.id ?? session.model ?? "",
      project: projectCwd,
      sessionId: session.id,
      providerSessionId: current ? session.providerSessionId || null : EARLIER_PROVIDER_SESSION,
      ...actor,
      title: session.title ?? "",
      durationMs: counter(block.durationMs),
      input: agy ? rawInput : metered ? uncached : null,
      output: agy ? rawOutput : metered ? (rawOutput ?? 0) : null,
      cacheRead: agy ? counter(metrics?.cacheReadTokens) : metered ? cacheRead : null,
      cacheWrite5m: agy
        ? counter(metrics?.cacheWriteTokens)
        : metered
          ? (counter(metrics?.cacheWriteTokens) ?? 0)
          : null,
      cacheWrite1h: metered && (!agy || counter(metrics?.cacheWriteTokens) !== null) ? 0 : null,
    });
  }
  return events;
}

type Account = { accountLabel: string; accountKind: UsageAccountKind };

/** Owner-given name and kind of a provider account; unstyled accounts stay personal. */
function accountOf(styles: ProviderAccountStyles, provider: string, id: string): Account {
  const byProvider = (styles as Record<string, ProviderAccountStyles[keyof ProviderAccountStyles]>)[
    provider
  ];
  const style = byProvider?.[id];
  const alias =
    id === "default" && style?.duplicateOf ? byProvider?.[style.duplicateOf] : undefined;
  return {
    accountLabel: usageAccountLabel(id, style?.label || alias?.label),
    accountKind:
      style?.kind ?? alias?.kind ?? style?.derivedKind ?? alias?.derivedKind ?? "personal",
  };
}

type SyncStore = Pick<HostStore, "ready" | "db" | "project" | "projects">;
type Lookups = { at: number; styles: ProviderAccountStyles; projects: UsageProjectResolver };
const lookupsCache = new WeakMap<object, Lookups>();

/** Saving a turn must not add settings or project reads; both are re-read at most every 30 s. */
async function cachedLookups(store: SyncStore, nowMs: number): Promise<Lookups> {
  const hit = lookupsCache.get(store.db);
  if (hit && nowMs - hit.at < STYLES_TTL_MS && nowMs >= hit.at) return hit;
  const [styles, roots] = await Promise.all([
    readProviderAccountStyles(store).catch(() => ({}) as ProviderAccountStyles),
    store.projects().then(
      (projects) => projects.map((project) => project.cwd),
      () => [] as string[],
    ),
  ]);
  const lookups = { at: nowMs, styles, projects: createUsageProjectResolver(roots) };
  lookupsCache.set(store.db, lookups);
  return lookups;
}

/** Bound by turn count, independent of how many sessions are open. */
const fingerprints = new WeakMap<object, Map<string, string>>();

function changedTurns(store: object, events: readonly UsageEventInput[]): UsageEventInput[] {
  const known = fingerprints.get(store) ?? new Map<string, string>();
  fingerprints.set(store, known);
  const changed: UsageEventInput[] = [];
  for (const event of events) {
    const print = createHash("sha1").update(JSON.stringify(event)).digest("hex");
    if (known.get(event.eventKey) !== print) changed.push(event);
    known.delete(event.eventKey);
    known.set(event.eventKey, print);
  }
  while (known.size > FINGERPRINTS_MAX) known.delete(known.keys().next().value as string);
  return changed;
}

async function eventsOf(
  store: SyncStore,
  value: HostSession,
  nowMs: number,
): Promise<UsageEventInput[]> {
  const cwd = (await store.project(value.projectId).catch(() => undefined))?.cwd ?? "";
  const { styles, projects } = await cachedLookups(store, nowMs);
  return extractSessionUsageEvents({
    session: value.session,
    projectCwd: projects.resolve(cwd),
  }).map((event) => ({ ...event, ...accountOf(styles, event.provider, event.accountId) }));
}

/**
 * A stored turn keeps the account and provider conversation it ran in: the chat may have moved to
 * another provider, account or conversation since.
 */
async function keepTurnIdentity(
  store: SyncStore,
  events: UsageEventInput[],
): Promise<UsageEventInput[]> {
  if (!events.length) return events;
  const rows = await store.db
    .prepare(
      `SELECT event_key, provider, account_id, account_label, account_kind, provider_session_id
       FROM usage_events
       WHERE provider_session_id IS NOT NULL AND event_key IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(events.map((event) => event.eventKey)));
  const stored = new Map(rows.map((row) => [String(row.event_key), row]));
  return events.map((event) => {
    const row = stored.get(event.eventKey);
    if (!row || row.provider !== event.provider) return event;
    return {
      ...event,
      providerSessionId: String(row.provider_session_id),
      ...(row.account_id === event.accountId
        ? {}
        : {
            accountId: String(row.account_id),
            accountLabel: String(row.account_label),
            accountKind: row.account_kind as UsageAccountKind,
          }),
    };
  });
}

/**
 * Mirrors one saved session's turns into the ledger. Idempotent (turn keys are deterministic) and
 * never throws: a ledger failure must not reach the chat turn that triggered the save.
 */
export async function syncSessionUsageToLedger(
  store: SyncStore,
  value: HostSession,
  nowMs: number = Date.now(),
): Promise<number> {
  try {
    await store.ready;
    const changed = changedTurns(store.db, await eventsOf(store, value, nowMs));
    const events = await keepTurnIdentity(store, changed);
    if (!events.length) return 0;
    return await upsertUsageEvents(store.db, events, nowMs);
  } catch {
    // A failed mirror is repaired by the next save of the session; the turn itself is stored.
    fingerprints.delete(store.db);
    return 0;
  }
}

/**
 * One-time scan of the last 365 days of stored conversations, in small batches so the Host stays
 * responsive. Marked done only after the whole window was written.
 */
export async function backfillSessionsToLedger(
  store: HostStore,
  nowMs: number = Date.now(),
): Promise<{ sessionsScanned: number; eventsUpserted: number }> {
  await store.ready;
  const done = await store.db
    .prepare("SELECT value FROM usage_ledger_meta WHERE key=?")
    .get(BACKFILL_KEY);
  if (done?.value === BACKFILL_VERSION) return { sessionsScanned: 0, eventsUpserted: 0 };
  const since = nowMs - USAGE_LEDGER_RETENTION_DAYS * DAY_MS;
  let sessionsScanned = 0;
  let eventsUpserted = 0;
  let cursor = { updatedAt: since, id: "" };
  for (;;) {
    const rows = await store.db
      .prepare(
        `SELECT id, updated_at FROM session_state
         WHERE updated_at>=? AND (updated_at>? OR (updated_at=? AND id>?))
         ORDER BY updated_at, id LIMIT ?`,
      )
      .all(since, cursor.updatedAt, cursor.updatedAt, cursor.id, BACKFILL_BATCH);
    if (!rows.length) break;
    const events: UsageEventInput[] = [];
    for (const row of rows) {
      const id = String(row.id);
      cursor = { updatedAt: Number(row.updated_at), id };
      const value = await store.session(id).catch(() => undefined);
      if (!value) continue;
      sessionsScanned++;
      for (const event of await eventsOf(store, value, nowMs))
        if (event.timestampMs >= since) events.push(event);
    }
    if (events.length) eventsUpserted += await upsertUsageEvents(store.db, events, nowMs);
    if (rows.length < BACKFILL_BATCH) break;
    // Yield so live sessions are served between batches.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  await store.db
    .prepare(
      "INSERT INTO usage_ledger_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
    .run(BACKFILL_KEY, BACKFILL_VERSION);
  return { sessionsScanned, eventsUpserted };
}
