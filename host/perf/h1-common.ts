import type { HostSession } from "../../src/features/connections/model/protocol";
import { H1Client, type Sub } from "./h1-client";
import type { H1Host } from "./h1-host";
import { Probe } from "./h1-probe";
import type { DrivenTurn } from "./h1-stream";
import type { Ctx, Integrity } from "./h1-types";
import {
  H1Error,
  distribution,
  emptyBag,
  nowMs,
  putDist,
  putValue,
  sleep,
  type MetricBag,
} from "./h1-util";

export async function waitFor<T>(
  what: string,
  read: () => T | undefined | false,
  timeoutMs = 15_000,
  stepMs = 5,
): Promise<T> {
  const start = nowMs();
  for (;;) {
    const value = read();
    if (value) return value as T;
    if (nowMs() - start > timeoutMs) throw new H1Error(`timed out waiting for ${what}`);
    await sleep(stepMs);
  }
}

export async function connectClient(
  host: H1Host,
  name: string,
  wsBase = host.wsBase,
  httpBase = host.base,
): Promise<H1Client> {
  const client = new H1Client({
    wsBase,
    httpBase,
    token: host.token,
    environmentId: host.store.environmentId,
    clientId: `h1-${name}`,
  });
  await client.connect();
  return client;
}

/** The subscriptions a desktop window holds: environment, project list and each open session. */
export async function subscribeStandard(
  client: H1Client,
  host: H1Host,
  sessionIds: string[],
  options: { projectList?: boolean } = {},
): Promise<{ environment: Sub; project?: Sub; sessions: Sub[] }> {
  const environment = await client.subscribe({ kind: "environment" });
  const project =
    options.projectList === false
      ? undefined
      : await client.subscribe({ kind: "project", projectId: host.projectId, delta: true });
  const sessions: Sub[] = [];
  for (const sessionId of sessionIds)
    sessions.push(await client.subscribe({ kind: "session", sessionId, tail: true }));
  const subs = [environment, ...(project ? [project] : []), ...sessions];
  for (const sub of subs) await client.whenApplied(sub, (s) => s.snapshots > 0, 60_000);
  return { environment, project, sessions };
}

/** Sends one turn per session and waits until the fake provider holds it. */
export async function startTurns(
  host: H1Host,
  sessionIds: string[],
  tag: string,
): Promise<Map<string, string | undefined>> {
  const before = new Map(
    sessionIds.map((id) => [id, host.provider.bySession.get(id)?.length ?? 0]),
  );
  const receipts = await Promise.all(
    sessionIds.map((sessionId) =>
      host.engine.command({
        type: "send",
        sessionId,
        commandId: `h1-send-${tag}-${sessionId}`,
        text: `h1 turn ${tag}`,
      }),
    ),
  );
  for (const sessionId of sessionIds)
    await waitFor(
      `turn start of ${sessionId}`,
      () => (host.provider.bySession.get(sessionId)?.length ?? 0) > before.get(sessionId)!,
      30_000,
    );
  return new Map(
    sessionIds.map((id, index) => [id, (receipts[index] as { runId?: string }).runId]),
  );
}

export type Baseline = Map<string, Set<string>>;

export async function baselineOf(host: H1Host, sessionIds: string[]): Promise<Baseline> {
  const map: Baseline = new Map();
  for (const id of sessionIds)
    map.set(id, new Set((await host.store.session(id)).session.blocks.map((b) => b.id)));
  return map;
}

function newBlocks(session: HostSession, base: Set<string>) {
  return session.session.blocks.filter((block) => !base.has(block.id));
}

/**
 * Compares what the fake provider emitted with the Host's stored transcript and with what each
 * client holds. Lost or repeated text, or a missing tool block, is reported by session.
 */
export async function checkIntegrity(
  host: H1Host,
  driven: DrivenTurn[],
  base: Baseline,
  clients: Array<{ name: string; subs: Map<string, Sub> }>,
): Promise<Integrity> {
  const problems: string[] = [];
  const checked = { sessions: 0, clientViews: 0, deltas: 0, toolBlocks: 0 };
  for (const turn of driven) {
    checked.sessions++;
    checked.deltas += turn.deltas;
    checked.toolBlocks += turn.toolBlocks;
    const baseline = base.get(turn.sessionId)!;
    const truth = await host.store.session(turn.sessionId);
    const hostNew = newBlocks(truth, baseline);
    const hostText = hostNew
      .filter((b) => b.role === "assistant")
      .map((b) => b.text)
      .join("");
    const hostTools = hostNew.filter((b) => b.role === "tool").length;
    if (hostText !== turn.text)
      problems.push(
        `${turn.sessionId}: Host text ${hostText.length} != emitted ${turn.text.length} (${hostText.length < turn.text.length ? "lost" : hostText.length > turn.text.length ? "duplicated" : "reordered or altered"})`,
      );
    if (hostTools !== turn.toolBlocks)
      problems.push(
        `${turn.sessionId}: Host tool blocks ${hostTools} != emitted ${turn.toolBlocks}`,
      );
    for (const client of clients) {
      for (const sub of client.subs.values()) {
        if (sub.target.kind !== "session" || sub.target.sessionId !== turn.sessionId) continue;
        checked.clientViews++;
        const known = sub.known as HostSession | undefined;
        if (!known) {
          problems.push(
            `${client.name}/${turn.sessionId}: no applied view (${sub.applyErrors} apply errors, last: ${sub.lastError ?? "none"}, ${sub.resyncs} resyncs, ${sub.snapshots} snapshots, ${sub.deltas} deltas)`,
          );
          continue;
        }
        const clientNew = newBlocks(known, baseline);
        const clientText = clientNew
          .filter((b) => b.role === "assistant")
          .map((b) => b.text)
          .join("");
        const clientTools = clientNew.filter((b) => b.role === "tool").length;
        if (clientText !== turn.text)
          problems.push(
            `${client.name}/${turn.sessionId}: client text ${clientText.length} != emitted ${turn.text.length} (${clientText.length < turn.text.length ? "lost" : clientText.length > turn.text.length ? "duplicated" : "reordered or altered"})`,
          );
        if (clientTools !== turn.toolBlocks)
          problems.push(
            `${client.name}/${turn.sessionId}: client tool blocks ${clientTools} != emitted ${turn.toolBlocks}`,
          );
        if (sub.applyErrors)
          problems.push(
            `${client.name}/${turn.sessionId}: ${sub.applyErrors} delta(s) did not apply and forced a resync (${sub.lastError})`,
          );
      }
    }
  }
  return { ok: problems.length === 0, problems, checked };
}

/** Waits until every client view holds all emitted text; returns the convergence time. */
export async function converge(
  clients: H1Client[],
  driven: DrivenTurn[],
  timeoutMs = 30_000,
): Promise<number> {
  const start = nowMs();
  for (const client of clients)
    for (const sub of client.subs.values()) {
      if (sub.target.kind !== "session") continue;
      const sessionId = sub.target.sessionId;
      const turn = driven.find((d) => d.sessionId === sessionId);
      if (!turn) continue;
      await client
        .whenApplied(
          sub,
          () => client.assistantChars(sub) >= turn.text.length,
          Math.max(1000, timeoutMs - (nowMs() - start)),
        )
        .catch(() => undefined);
    }
  return nowMs() - start;
}

/** Latency, bytes and client-cost metrics common to every streaming scenario. */
export function clientMetrics(
  bag: MetricBag,
  clients: H1Client[],
  driven: DrivenTurn[],
  seconds: number,
  prefix = "",
): void {
  const latencies = clients.flatMap((client) =>
    [...client.subs.values()].flatMap((sub) => sub.latencies),
  );
  putDist(bag, `${prefix}delivery`, distribution(latencies), "no delta reached any client");
  const totalDeltas = driven.reduce((sum, d) => sum + d.deltas, 0);
  const sessionBytes = clients.reduce(
    (sum, c) =>
      sum +
      [...c.subs.values()]
        .filter((s) => s.target.kind === "session")
        .reduce((a, s) => a + s.bytes, 0),
    0,
  );
  const emitted = driven.reduce((sum, d) => sum + d.text.length, 0);
  const clientCount = Math.max(1, clients.length);
  putValue(
    bag,
    `${prefix}bytes.perClientPerSec`,
    clients.reduce((s, c) => s + c.stats.bytesIn, 0) / clientCount / seconds,
    "",
  );
  putValue(
    bag,
    `${prefix}bytes.perDelta`,
    totalDeltas ? sessionBytes / clientCount / totalDeltas : null,
    "no deltas emitted",
  );
  putValue(
    bag,
    `${prefix}bytes.perEmittedChar`,
    emitted ? sessionBytes / clientCount / emitted : null,
    "no text emitted",
  );
  putValue(
    bag,
    `${prefix}bytes.environmentTotal`,
    clients.reduce(
      (s, c) =>
        s +
        [...c.subs.values()]
          .filter((x) => x.target.kind === "environment")
          .reduce((a, x) => a + x.bytes, 0),
      0,
    ) / clientCount,
    "",
  );
  putValue(
    bag,
    `${prefix}bytes.projectTotal`,
    clients.reduce(
      (s, c) =>
        s +
        [...c.subs.values()]
          .filter((x) => x.target.kind === "project")
          .reduce((a, x) => a + x.bytes, 0),
      0,
    ) / clientCount,
    "",
  );
  putValue(
    bag,
    `${prefix}client.handlerCpuPctOfOneCore`,
    (clients.reduce((s, c) => s + c.stats.handlerMs, 0) / (seconds * 1000)) * 100,
    "",
  );
  putValue(bag, `${prefix}stream.deltasEmitted`, totalDeltas, "");
  putValue(
    bag,
    `${prefix}stream.resyncs`,
    clients.reduce((s, c) => s + [...c.subs.values()].reduce((a, x) => a + x.resyncs, 0), 0),
    "",
  );
  putValue(
    bag,
    `${prefix}stream.applyErrors`,
    clients.reduce((s, c) => s + [...c.subs.values()].reduce((a, x) => a + x.applyErrors, 0), 0),
    "",
  );
}

/** Runs `work` inside one measured window (and one CPU profile when `--profile` is set). */
export async function measureWindow(
  ctx: Ctx,
  host: H1Host | null,
  label: string,
  work: () => Promise<void>,
): Promise<{
  bag: MetricBag & { info: Record<string, unknown> };
  profile?: { profiles: unknown[]; note: string | null };
}> {
  const probe = new Probe(host);
  if (ctx.profiler) await ctx.profiler.begin(label);
  probe.start();
  try {
    await work();
  } finally {
    // stop() below still runs when work throws; the profile is closed either way.
  }
  const bag = probe.stop();
  const profile = ctx.profiler ? await ctx.profiler.end() : undefined;
  if (profile) bag.info.profile = profile;
  return { bag, profile };
}

export { Probe, emptyBag };
