import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import type { Expect } from "./h1-client";
import type { FakeTurn } from "./h1-host";
import { createRng, nowMs, tokenText } from "./h1-util";

export type StreamPlan = {
  /** Deltas per second per session. */
  rate: number;
  /** A tool block after this many deltas (0 = never). */
  toolEvery: number;
  seed: number;
};

/** One driven turn: what was emitted, so the content check never trusts the Host's own copy. */
export type DrivenTurn = {
  sessionId: string;
  turn: FakeTurn;
  /** Also part of each tool call id: a reused id updates the block of an earlier turn. */
  seed: number;
  rng: () => number;
  /** Concatenation of every delta text emitted, in order. */
  text: string;
  deltas: number;
  toolBlocks: number;
  /** Cumulative characters and emit times; shared with the client subscription. */
  expect: Expect;
  /** Callers may set this to hold back emission (reconnect scenario keeps emitting anyway). */
  paused: boolean;
};

export function driveTurn(sessionId: string, turn: FakeTurn, seed: number): DrivenTurn {
  return {
    sessionId,
    turn,
    seed,
    rng: createRng(seed),
    text: "",
    deltas: 0,
    toolBlocks: 0,
    expect: { offsets: [], times: [], toolBlocks: 0 },
    paused: false,
  };
}

/** Emits one delta (and the tool block that follows every `toolEvery`-th one). */
export function emitDelta(driven: DrivenTurn, plan: StreamPlan): void {
  const text = tokenText(driven.rng);
  driven.text += text;
  driven.deltas++;
  const now = nowMs();
  driven.expect.offsets.push(driven.text.length);
  driven.expect.times.push(now);
  driven.turn.input.onEvent({ type: "message.delta", text });
  if (plan.toolEvery > 0 && driven.deltas % plan.toolEvery === 0) {
    const callId = `h1-call-${driven.sessionId}-${driven.seed}-${driven.toolBlocks}`;
    driven.toolBlocks++;
    driven.expect.toolBlocks = driven.toolBlocks;
    const events: HarnessEvent[] = [
      {
        type: "tool.started",
        callId,
        title: `Run step ${driven.toolBlocks}`,
        kind: "execute",
        status: "running",
      },
      {
        type: "tool.updated",
        callId,
        status: "completed",
        detail: `step ${driven.toolBlocks} finished\n`.repeat(3),
      },
    ];
    for (const event of events) driven.turn.input.onEvent(event);
  }
}

/**
 * One timer drives every session: delta k of a session is due at k / rate seconds after the
 * start, and a late tick catches up. The schedule depends on time only, never on how async
 * work finishes.
 */
export class Streamer {
  private timer?: ReturnType<typeof setInterval>;
  private started = 0;
  readonly turns: DrivenTurn[] = [];
  /** Longest a tick ran past its due time: the timer's own lateness (Host event loop lag). */
  tickLagMs: number[] = [];
  private last = 0;

  constructor(private readonly plan: StreamPlan) {}

  add(driven: DrivenTurn): void {
    this.turns.push(driven);
  }

  start(): void {
    this.started = nowMs();
    this.last = this.started;
    this.timer = setInterval(() => this.tick(), 5);
  }

  private tick(): void {
    const now = nowMs();
    this.tickLagMs.push(now - this.last - 5);
    this.last = now;
    const elapsed = (now - this.started) / 1000;
    const due = Math.floor(elapsed * this.plan.rate);
    for (const driven of this.turns) {
      if (driven.paused || driven.turn.finished) continue;
      while (driven.deltas < due) emitDelta(driven, this.plan);
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
