import { join } from "node:path";
import { openH1Host, type FakeTurn, type H1Host } from "./h1-host";
import { measureWindow, startTurns, waitFor } from "./h1-common";
import { fakeProviderFacts, seedStoredMessages, tool } from "./h1-s-agents";
import { sqlOf } from "./h1-s-stream";
import { Streamer, driveTurn } from "./h1-stream";
import type { Ctx, Integrity, RepeatResult, ScenarioDef } from "./h1-types";
import { distribution, nowMs, putDist, putValue, sleep, type MetricBag } from "./h1-util";

type Bag = MetricBag & { info?: Record<string, unknown> };

/** Copies a window's metrics into `bag` under `prefix`. */
export function mergeWindow(bag: Bag, window: MetricBag, prefix: string, names: string[]): void {
  for (const name of names) {
    const value = window.metrics[name];
    putValue(
      bag,
      `${prefix}.${name}`,
      value,
      window.nullReasons[name] ?? "not measured in this window",
    );
  }
}

export const WINDOW_NAMES = [
  "cpu.processPct",
  "eld.meanMs",
  "eld.p99Ms",
  "eld.maxMs",
  "db.commitsPerSec",
  "db.statementsPerSec",
  "fs.writesPerSec",
  "fs.fsyncsPerSec",
  "fs.delegationWrites",
  "fs.delegationFsyncs",
  "fs.delegationBytes",
  "wal.maxBytes",
  "worker.writerBusyPct",
  "streamLoad.perSec",
  "gc.maxMs",
];

/** A parent session that may start subagents: the same grant an agent's tool call carries. */
export async function openParent(
  host: H1Host,
  label: string,
): Promise<{ parentId: string; token: string }> {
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
    modelSettings: { crossSubagents: JSON.stringify([{ harness: "codex", model: "codex:test" }]) },
    runtimeMode: "supervised",
  } as never);
  await startTurns(host, [parentId], label);
  const grant = await host.server.conversationAccess.issueSessionGrant(parentId);
  return { parentId, token: grant.token };
}

/** S12 conversation tools: what an agent calls to list, read, message and wait on conversations. */
export const s12tools: ScenarioDef = {
  id: "s12tools",
  defaultRepeats: 3,
  variants: (ctx) => {
    const sessions = ctx.param("templateSessions", 600);
    const calls = ctx.param("calls", ctx.options.smoke ? 8 : 60);
    const wakes = ctx.param("wakes", ctx.options.smoke ? 3 : 10);
    return [
      {
        name: `tools-${sessions}-sessions`,
        params: {
          templateSessions: sessions,
          calls,
          wakes,
          streamingSessions: ctx.param("streaming", 5),
          rate: ctx.param("rate", 40),
        },
        primary: [
          "idle.sessionsList.p95",
          "idle.sessionsRead.p95",
          "idle.agentsSend.p95",
          "streaming.sessionsList.p95",
          "streaming.sessionsRead.p95",
          "streaming.agentsSend.p95",
          "wake.idle.p95",
          "wake.streaming.p95",
        ],
        run: async (c: Ctx, repeat: number) => toolsRepeat(c, repeat, sessions, calls, wakes),
      },
    ];
  },
};

async function toolsRepeat(
  c: Ctx,
  repeat: number,
  sessions: number,
  calls: number,
  wakes: number,
): Promise<RepeatResult> {
  fakeProviderFacts();
  const template = await c.template(sessions);
  const label = `s12tools-${repeat}`;
  seedStoredMessages(join(c.root, label), c.param("stored", 10));
  const host = await openH1Host({ root: c.root, label, template });
  const bag: Bag = { metrics: {}, nullReasons: {} };
  const problems: string[] = [];
  const firstErrors: Record<string, string> = {};
  try {
    const { token } = await openParent(host, label);
    const peers = new Map<string, number>();
    let hold = false;
    const heldTurns: FakeTurn[] = [];
    host.provider.onTurn = (turn) => {
      if (!peers.has(turn.input.sessionId)) return;
      const seq = /\[h1:(\d+)\]/.exec(turn.input.text)?.[1];
      if (hold) {
        heldTurns.push(turn);
        return;
      }
      setTimeout(() => {
        turn.input.onEvent({ type: "message.delta", text: seq ? `ack [h1:${seq}]` : "ready" });
        turn.finish();
      }, 20);
    };
    const delegated = await tool(host, token, "agents.delegate", {
      requestId: "h1-peer-0",
      title: "peer",
      prompt: "ready",
      notifyOnCompletion: false,
    });
    if (delegated.error || !delegated.result?.sessionId)
      throw new Error(
        `agents.delegate failed: ${JSON.stringify(delegated.error ?? delegated.result).slice(0, 300)}`,
      );
    const peer = delegated.result as { runId: string; sessionId: string };
    peers.set(peer.sessionId, 0);
    // The first turn started before the peer was known; end it so the peer is idle.
    for (const turn of host.provider.turns)
      if (turn.input.sessionId === peer.sessionId && !turn.finished) turn.finish();
    await waitFor("peer idle", () => host.provider.latest(peer.sessionId)?.finished, 20_000);

    let seq = 0;
    const record = (
      store: Record<string, number[]>,
      name: string,
      reply: { ms: number; error?: string },
    ) => {
      if (reply.error) {
        firstErrors[name] ??= String(reply.error).slice(0, 200);
        problems.push(`${name}: ${String(reply.error).slice(0, 120)}`);
        return;
      }
      (store[name] ??= []).push(reply.ms);
    };
    const readTarget = template.sessionIds[Math.min(5, template.sessionIds.length - 1)]!;
    const phase = async (name: "idle" | "streaming") => {
      const times: Record<string, number[]> = {};
      const wake: number[] = [];
      const { bag: window } = await measureWindow(c, host, `${label}-${name}`, async () => {
        for (let i = 0; i < calls; i++) {
          record(times, "sessionsList", await tool(host, token, "sessions.list", {}));
          record(
            times,
            "sessionsRead",
            await tool(host, token, "sessions.read", { sessionId: readTarget }),
          );
          seq++;
          const mark = `[h1:${seq}]`;
          const sent = await tool(host, token, "agents.send", {
            requestId: `h1-tools-${seq}`,
            runId: peer.runId,
            message: `${mark} hello`,
            mode: "auto",
          });
          record(times, "agentsSend", sent);
          // Reading the answer of an already finished peer: the cheap path of agents.wait.
          for (let attempt = 0; attempt < 6; attempt++) {
            const waited = await tool(host, token, "agents.wait", {
              runId: peer.runId,
              timeoutSeconds: 20,
            });
            if (waited.error) {
              record(times, "agentsWaitReady", waited);
              break;
            }
            const answered = Number(
              /\[h1:(\d+)\]/.exec(String(waited.result?.result ?? ""))?.[1] ?? -1,
            );
            if (answered >= seq) {
              record(times, "agentsWaitReady", waited);
              break;
            }
            await sleep(25);
          }
        }
        // Wake-up: the peer's turn is held open, a wait is pending, the turn ends at a known time.
        for (let i = 0; i < wakes; i++) {
          hold = true;
          heldTurns.length = 0;
          seq++;
          const mark = `[h1:${seq}]`;
          const sent = await tool(host, token, "agents.send", {
            requestId: `h1-tools-${seq}`,
            runId: peer.runId,
            message: `${mark} hold`,
            mode: "auto",
          });
          if (sent.error) {
            problems.push(`wake send: ${String(sent.error).slice(0, 120)}`);
            hold = false;
            continue;
          }
          const turn = await waitFor("held peer turn", () => heldTurns[0], 15_000).catch(
            () => undefined,
          );
          if (!turn) {
            problems.push("wake: the peer turn never started");
            hold = false;
            continue;
          }
          const waiting = (async () => {
            for (let attempt = 0; attempt < 6; attempt++) {
              const waited = await tool(host, token, "agents.wait", {
                runId: peer.runId,
                timeoutSeconds: 20,
              });
              const answered = Number(
                /\[h1:(\d+)\]/.exec(String(waited.result?.result ?? ""))?.[1] ?? -1,
              );
              if (waited.error || answered >= seq) return nowMs();
            }
            return nowMs();
          })();
          await sleep(300);
          const finishedAt = nowMs();
          turn.input.onEvent({ type: "message.delta", text: `ack ${mark}` });
          turn.finish();
          hold = false;
          wake.push((await waiting) - finishedAt);
        }
      });
      for (const [key, values] of Object.entries(times))
        putDist(bag, `${name}.${key}`, distribution(values), "no successful call");
      putDist(bag, `wake.${name}`, distribution(wake), "no wake-up measured");
      mergeWindow(bag, window, `window.${name}`, WINDOW_NAMES);
    };
    await phase("idle");

    // Same calls while five sessions stream at the scenario rate.
    const ids = template.sessionIds.slice(0, c.param("streaming", 5));
    const runIds = await startTurns(host, ids, `${label}-stream`);
    const streamer = new Streamer({ rate: c.param("rate", 40), toolEvery: 150, seed: c.seed });
    for (const [index, id] of ids.entries())
      streamer.add(driveTurn(id, host.provider.latest(id)!, c.seed * 1000 + index));
    streamer.start();
    try {
      await phase("streaming");
    } finally {
      streamer.stop();
    }
    for (const driven of streamer.turns) driven.turn.finish();
    await Promise.all(ids.map((id) => host.engine.waitForRun(id, runIds.get(id))));

    bag.info = {
      hostOpenMs: host.openMs,
      firstErrors,
      note: "Calls go over POST /rpc conversation.tools.call with a session grant: sessions.list, sessions.read, agents.send, agents.wait. Wake-up = the harness ends the peer's held turn while agents.wait is pending; the wait's own 1 s re-check after a change is included. sessions.message (queue to another conversation) needs native owner approval and is not measured.",
    };
    sqlOf(c).merge(host.tap.sql);
    const integrity: Integrity = {
      ok: problems.length === 0,
      problems: problems.slice(0, 20),
      checked: { calls: calls * 4 * 2, wakes: wakes * 2 },
    };
    return { ...bag, integrity };
  } finally {
    await host.close();
  }
}
