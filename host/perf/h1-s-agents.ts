// oxlint-disable-next-line no-restricted-imports -- seeds the delegation file of a throwaway test Host before it opens
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openH1Host, type FakeTurn, type H1Host } from "./h1-host";
import { H1Client, type Sub } from "./h1-client";
import { ModelCatalogCache } from "../providers/model-catalog-cache";
import { AssistantQuotaReader } from "../assistant/models/assistant-quota-reader";
import { connectClient, measureWindow, startTurns, waitFor } from "./h1-common";
import { sqlOf } from "./h1-s-stream";
import { Streamer, driveTurn } from "./h1-stream";
import type { Ctx, Integrity, RepeatResult, ScenarioDef } from "./h1-types";
import {
  createRng,
  distribution,
  nowMs,
  putDist,
  putValue,
  sleep,
  tokenText,
  type MetricBag,
} from "./h1-util";

/** Provider-facing fakes: no model catalog discovery and no quota/sign-in reads leave the process. */
export function fakeProviderFacts(): void {
  const catalog = ModelCatalogCache.prototype as unknown as { read: () => Promise<unknown> };
  catalog.read = async () => ({
    models: { codex: [{ id: "codex:test", harness: "codex", name: "Fixture", settings: [] }] },
    errors: {},
  });
  const quota = AssistantQuotaReader.prototype as unknown as {
    warm: () => Promise<void>;
    reading: () => unknown;
  };
  quota.warm = async () => undefined;
  quota.reading = () => ({ unknown: true, reason: "noWindow" });
}

/** Settled receipts already stored before the measurement (the Host keeps up to 1,000). */
export function seedStoredMessages(dir: string, count: number): void {
  const rows = Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    requestKey: `message:old-sender:old-${i}`,
    payloadHash: "0".repeat(64),
    parentSessionId: "old-parent",
    projectId: "old-project",
    senderSessionId: "old-sender",
    targetSessionId: `old-target-${i % 7}`,
    text: `old message ${i} ${"x".repeat(200)}`,
    body: `old message ${i}`,
    mode: "auto",
    state: "settled",
    delivery: "started",
    createdAt: 1_700_000_000_000 + i,
  }));
  mkdirSync(join(dir, "delegation"), { recursive: true });
  writeFileSync(join(dir, "delegation", "messages.json"), JSON.stringify(rows));
}

export type ToolReply = { result?: any; error?: string };
export const tool = async (
  host: H1Host,
  token: string,
  action: string,
  input: Record<string, unknown>,
): Promise<ToolReply & { ms: number }> => {
  const start = nowMs();
  const reply = await host.call("conversation.tools.call", { action, input }, token);
  return { ...(reply.value as ToolReply), ms: nowMs() - start };
};

type MessageTrace = {
  seq: number;
  peer: number;
  sentAt: number;
  persistedAt?: number;
  deliveredAt?: number;
  turnStartAt?: number;
  resultAt?: number;
  staleWaits: number;
  /** Waits that answered with the result of an earlier message of the same peer. */
  earlierAnswerWaits: number;
  failure?: "lost" | "noAnswer";
  error?: string;
};

/** S12: one parent, eight streaming children, four idle peers, messages at 5/s. */
export const s12: ScenarioDef = {
  id: "s12",
  defaultRepeats: 3,
  variants: (ctx) =>
    (ctx.options.params.stored !== undefined
      ? [ctx.param("stored", 10)]
      : [ctx.param("storedA", 10), ctx.param("storedB", 100), ctx.param("storedC", 1000)]
    ).map((stored) => ({
      name: `delegation-${stored}-stored`,
      params: {
        stored,
        streamingChildren: ctx.param("children", 8),
        peers: ctx.param("peers", 8),
        messagesPerSecond: ctx.param("messageRate", 5),
        messages: ctx.param("messages", ctx.options.smoke ? 10 : 200),
      },
      primary: [
        "msg.persistedMs.p95",
        "msg.deliveredMs.p95",
        "msg.turnStartMs.p95",
        "msg.resultMs.p95",
        "fs.delegationBytes",
        "fs.delegationFsyncs",
        "eld.p99Ms",
        "worker.writerBusyPct",
      ],
      run: async (c: Ctx, repeat: number): Promise<RepeatResult> => agentRepeat(c, repeat, stored),
    })),
};

async function agentRepeat(c: Ctx, repeat: number, stored: number): Promise<RepeatResult> {
  fakeProviderFacts();
  const template = await c.template(c.param("templateSessions", 20));
  const label = `s12-${stored}-${repeat}`;
  seedStoredMessages(join(c.root, label), stored);
  const host = await openH1Host({ root: c.root, label, template });
  const bag: MetricBag & { info?: Record<string, unknown> } = { metrics: {}, nullReasons: {} };
  const clients: H1Client[] = [];
  const problems: string[] = [];
  try {
    const children = c.param("children", 8);
    const peers = c.param("peers", 8);
    const messages = c.param("messages", c.options.smoke ? 10 : 200);
    const rate = c.param("messageRate", 5);
    // The parent: a conversation that may start subagents, holding a running turn.
    const created = await host.engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: `h1-parent-${label}`,
      projectId: host.projectId,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    const parentId = created.sessionId!;
    await host.engine.command({
      type: "configure",
      commandId: `h1-parent-config-${label}`,
      sessionId: parentId,
      harness: "codex",
      model: "codex:test",
      providerAccountId: null,
      modelSettings: {
        crossSubagents: JSON.stringify([{ harness: "codex", model: "codex:test" }]),
      },
      runtimeMode: "supervised",
    } as never);
    await startTurns(host, [parentId], label);
    const grant = await host.server.conversationAccess.issueSessionGrant(parentId);
    const token = grant.token;

    // Peers answer a message with an echo of its marker after a short think time.
    const peerSessions = new Map<string, number>();
    const turnStarts: Array<{ seq: number; peer: number; at: number }> = [];
    const traces = new Map<number, MessageTrace>();
    const streaming = new Streamer({
      rate: c.param("rate", 40),
      toolEvery: c.param("toolEvery", 150),
      seed: c.seed,
    });
    const streamingSessions = new Set<string>();
    host.provider.onTurn = (turn: FakeTurn) => {
      const sessionId = turn.input.sessionId;
      const peer = peerSessions.get(sessionId);
      if (peer !== undefined) {
        const seq = Number(/\[h1:(\d+)\]/.exec(turn.input.text)?.[1] ?? -1);
        if (seq >= 0) {
          const at = nowMs();
          turnStarts.push({ seq, peer, at });
          const trace = traces.get(seq);
          if (trace) trace.turnStartAt ??= at;
        }
        setTimeout(() => {
          turn.input.onEvent({
            type: "message.delta",
            text: seq >= 0 ? `ack [h1:${seq}]` : "ready",
          });
          turn.finish();
        }, 20);
      } else if (streamingSessions.has(sessionId))
        streaming.add(driveTurn(sessionId, turn, c.seed * 77 + streaming.turns.length));
    };

    const delegate = async (n: number, kind: "peer" | "stream") => {
      const reply = await tool(host, token, "agents.delegate", {
        requestId: `h1-${kind}-${n}`,
        title: `${kind} ${n}`,
        prompt: kind === "peer" ? "ready" : "stream",
        notifyOnCompletion: false,
      });
      if (reply.error || !reply.result?.sessionId)
        throw new Error(
          `agents.delegate failed: ${JSON.stringify(reply.error ?? reply.result).slice(0, 300)}`,
        );
      return reply.result as { runId: string; sessionId: string };
    };
    const peerRuns: Array<{ runId: string; sessionId: string }> = [];
    for (let i = 0; i < peers; i++) {
      // The peer's start turn is the first provider turn for a session the harness does not know yet.
      const before = host.provider.turns.length;
      const run = await delegate(i, "peer");
      peerSessions.set(run.sessionId, i);
      peerRuns.push(run);
      // A turn that started before the mapping existed finishes here, so the peer is idle.
      for (const turn of host.provider.turns.slice(before))
        if (turn.input.sessionId === run.sessionId && !turn.finished) turn.finish();
      await waitFor(`peer ${i} idle`, () => host.provider.latest(run.sessionId)?.finished, 20_000);
    }
    const childRuns: Array<{ runId: string; sessionId: string }> = [];
    for (let i = 0; i < children; i++) {
      const before = host.provider.turns.length;
      const pending = (async () => {
        // Register the session before its turn can arrive: the delegate reply carries the id only afterwards,
        // so turns that arrive first are claimed below.
        return await delegate(i, "stream");
      })();
      const run = await pending;
      streamingSessions.add(run.sessionId);
      for (const turn of host.provider.turns.slice(before))
        if (turn.input.sessionId === run.sessionId && !streaming.turns.some((t) => t.turn === turn))
          streaming.add(driveTurn(run.sessionId, turn, c.seed * 77 + streaming.turns.length));
      childRuns.push(run);
    }

    // Subscriptions of a window that watches this group: environment, project, parent, children, peers' message streams.
    const client = await connectClient(host, "agents");
    clients.push(client);
    await client.subscribe({ kind: "environment" });
    await client.subscribe({ kind: "project", projectId: host.projectId, delta: true });
    await client.subscribe({ kind: "session", sessionId: parentId, tail: true });
    for (const run of childRuns)
      await client.subscribe({ kind: "session", sessionId: run.sessionId, tail: true });
    const markerSubs: Sub[] = [];
    for (const run of peerRuns) {
      const sub = await client.subscribe({ kind: "delegationMessages", sessionId: run.sessionId });
      markerSubs.push(sub);
      sub.listeners.push(() => {
        const rows = (sub.known as Array<{ text: string; delivery: string }> | undefined) ?? [];
        const at = nowMs();
        for (const row of rows) {
          const seq = Number(/\[h1:(\d+)\]/.exec(row.text)?.[1] ?? -1);
          const trace = seq >= 0 ? traces.get(seq) : undefined;
          if (trace && row.delivery === "submitted") trace.deliveredAt ??= at;
        }
      });
    }
    await sleep(500);

    // Generous limit per message, from its persistence to its answer; a miss is an integrity failure.
    const messageDeadlineMs = c.param("messageDeadlineSeconds", 120) * 1000;
    const shared: { reasons: string[] } = { reasons: [] };
    const rng = createRng(c.seed + repeat);
    const work: Promise<void>[] = [];
    const sendOne = async (seq: number) => {
      const peer = seq % peers;
      const trace: MessageTrace = {
        seq,
        peer,
        sentAt: nowMs(),
        staleWaits: 0,
        earlierAnswerWaits: 0,
      };
      traces.set(seq, trace);
      try {
        const sent = await tool(host, token, "agents.send", {
          requestId: `h1-msg-${seq}`,
          runId: peerRuns[peer]!.runId,
          message: `[h1:${seq}] ${tokenText(rng, 40, 120)}`,
          mode: "auto",
        });
        trace.persistedAt = nowMs();
        if (sent.error) throw new Error(`agents.send: ${String(sent.error).slice(0, 200)}`);
        // The agent asks for the answer: wait until the peer's turn ended with this message's marker.
        // agents.wait takes a run, not a message: a finished earlier turn is answered at once while this message is
        // still pending, so a late message cannot be told from a lost one until the deadline.
        let last = "";
        const deadline = trace.persistedAt + messageDeadlineMs;
        while (nowMs() < deadline) {
          const timeoutSeconds = Math.max(1, Math.min(20, Math.ceil((deadline - nowMs()) / 1000)));
          const waited = await tool(host, token, "agents.wait", {
            runId: peerRuns[peer]!.runId,
            timeoutSeconds,
          });
          if (waited.error) throw new Error(`agents.wait: ${String(waited.error).slice(0, 200)}`);
          last = JSON.stringify({
            status: waited.result?.status,
            result: String(waited.result?.result ?? "").slice(0, 120),
            error: waited.result?.error,
          });
          // A later round of the same peer replaces its reply, so an answer for this message or any later one counts.
          const answered = Number(
            /\[h1:(\d+)\]/.exec(String(waited.result?.result ?? ""))?.[1] ?? -1,
          );
          if (answered >= seq && answered % peers === peer) {
            trace.resultAt = nowMs();
            return;
          }
          if (answered >= 0 && answered < seq) trace.earlierAnswerWaits++;
          trace.staleWaits++;
          // Short pause between stale answers so a finished earlier turn does not spin the loop.
          await sleep(100);
        }
        const waitedS = Math.round((nowMs() - trace.persistedAt) / 1000);
        if (trace.turnStartAt === undefined) {
          trace.failure = "lost";
          throw new Error(
            `lost: no recipient turn started within ${waitedS} s of the send; last wait: ${last}`,
          );
        }
        trace.failure = "noAnswer";
        throw new Error(
          `no answer: the turn started ${Math.round((trace.turnStartAt - trace.sentAt) / 1000)} s after the send but its answer did not arrive within ${waitedS} s; last wait: ${last}`,
        );
      } catch (error) {
        trace.error = (error as Error).message;
      }
    };

    const runPlan = async () => {
      const interval = 1000 / rate;
      const started = nowMs();
      for (let seq = 0; seq < messages; seq++) {
        const due = started + seq * interval;
        const wait = due - nowMs();
        if (wait > 0) await sleep(wait);
        work.push(sendOne(seq));
      }
      await Promise.all(work);
    };

    const { bag: window } = await measureWindow(c, host, label, async () => {
      streaming.start();
      await runPlan();
      streaming.stop();
    });
    Object.assign(bag.metrics, window.metrics);
    Object.assign(bag.nullReasons, window.nullReasons);
    bag.info = { ...window.info };
    void shared;

    const all = [...traces.values()];
    const span = (pick: (t: MessageTrace) => number | undefined) =>
      all.flatMap((t) =>
        pick(t) !== undefined && t.error === undefined ? [pick(t)! - t.sentAt] : [],
      );
    putDist(
      bag,
      "msg.persistedMs",
      distribution(span((t) => t.persistedAt)),
      "no message persisted",
    );
    putDist(
      bag,
      "msg.deliveredMs",
      distribution(span((t) => t.deliveredAt)),
      "no delivery was observed on the delegationMessages stream",
    );
    putDist(
      bag,
      "msg.turnStartMs",
      distribution(span((t) => t.turnStartAt)),
      "no recipient turn started",
    );
    putDist(bag, "msg.resultMs", distribution(span((t) => t.resultAt)), "no result came back");
    putValue(bag, "msg.sent", all.length, "");
    putValue(bag, "msg.failed", all.filter((t) => t.error).length, "");
    putValue(
      bag,
      "msg.staleWaits",
      all.reduce((s, t) => s + t.staleWaits, 0),
      "",
    );
    putValue(
      bag,
      "msg.waitsAnsweringEarlierMessage",
      all.reduce((s, t) => s + t.earlierAnswerWaits, 0),
      "",
    );
    putValue(bag, "msg.lost", all.filter((t) => t.failure === "lost").length, "");
    putValue(bag, "msg.noAnswer", all.filter((t) => t.failure === "noAnswer").length, "");

    // Nothing lost, repeated or reordered: one turn start per message, in send order per recipient.
    for (const t of all) if (t.error) problems.push(`message ${t.seq}: ${t.error}`);
    const startsBySeq = new Map<number, number>();
    for (const s of turnStarts) startsBySeq.set(s.seq, (startsBySeq.get(s.seq) ?? 0) + 1);
    for (let seq = 0; seq < messages; seq++) {
      const n = startsBySeq.get(seq) ?? 0;
      // A message that timed out as lost is already reported above with its wait details.
      if (n === 0 && traces.get(seq)?.failure !== "lost")
        problems.push(`message ${seq} never started a recipient turn (lost)`);
      if (n > 1) problems.push(`message ${seq} started ${n} recipient turns (duplicated)`);
    }
    for (let peer = 0; peer < peers; peer++) {
      const seqs = turnStarts.filter((s) => s.peer === peer).map((s) => s.seq);
      for (let i = 1; i < seqs.length; i++)
        if (seqs[i]! < seqs[i - 1]!)
          problems.push(
            `peer ${peer}: turn for message ${seqs[i]} started after ${seqs[i - 1]} (reordered)`,
          );
    }
    const integrity: Integrity = {
      ok: problems.length === 0,
      problems: problems.slice(0, 20),
      checked: { messages: all.length, turnStarts: turnStarts.length, storedBefore: stored },
    };
    bag.info = {
      ...bag.info,
      hostOpenMs: host.openMs,
      stored,
      note: "Messages go parent to idle peer through the real agents.send tool; the answer is read with agents.wait, whose own throttle (1 s after a change) is part of 'result'.",
    };
    sqlOf(c).merge(host.tap.sql);
    return { ...bag, integrity };
  } finally {
    for (const client of clients) client.close();
    await host.close();
  }
}
