import { FakeHost, createRng, streamScript, type FakeSession, type StreamKind } from "./fake-host";
import type { FakeNative, PrecomputedEvent } from "./fake-tauri";

export type StreamPlan = {
  kind: StreamKind;
  /** Host commits per streaming session; a commit carries `deltasPerCommit` chunks of 4-12 characters. */
  commits: number;
  commitIntervalMs: number;
  deltasPerCommit: number;
  /** A tool block is opened every this many deltas (0: never). */
  toolEvery: number;
  /** Sessions whose stream the renderer subscribes to (visible panes). */
  foreground: number[];
  /** Sessions that only the Host streams: no renderer stream is open for them. */
  background: number[];
};

export type NoteEmit = (session: string, token: number, emittedAt: number) => void;

/** Runs the whole stream once on a throw-away Host and keeps the serialized events of each commit. */
export function precompute(plan: StreamPlan, buildHost: () => FakeHost, seed: number) {
  const recorded = new Map<string, PrecomputedEvent[]>();
  const dry = buildHost();
  for (const index of plan.foreground) {
    const session = dry.sessions.get(`perf-session-${index}`)!;
    const key = JSON.stringify([`native:dry`, session.id]);
    let sent = dry.streamData(key, session, undefined).revision;
    const events: PrecomputedEvent[] = [];
    const take = (): PrecomputedEvent => {
      const read = dry.streamData(key, session, sent);
      const event: PrecomputedEvent = {
        revision: read.revision,
        baseRevision: read.baseRevision,
        kind: read.kind,
        json: JSON.stringify(read.data),
      };
      sent = read.revision;
      return event;
    };
    dry.beginTurn(session, script(plan, index, seed));
    events.push(take());
    for (let commit = 1; commit <= plan.commits; commit++) {
      dry.applyChunks(session, plan.deltasPerCommit, plan.toolEvery);
      events.push(take());
    }
    dry.endTurn(session);
    events.push(take());
    recorded.set(session.id, events);
  }
  return recorded;
}

function script(plan: StreamPlan, index: number, seed: number): string[] {
  return streamScript(
    plan.kind,
    plan.commits * plan.deltasPerCommit,
    index,
    createRng(seed * 31 + index),
  );
}

export class Replay {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private startedAt = 0;
  private next = 1;
  private stopped = false;
  private doneResolve?: () => void;
  /** Resolves when the last commit was emitted. */
  readonly done = new Promise<void>((resolve) => (this.doneResolve = resolve));
  emitted = 0;

  constructor(
    private readonly plan: StreamPlan,
    private readonly host: FakeHost,
    private readonly native: FakeNative,
    private readonly seed: number,
    private readonly note: NoteEmit,
  ) {}

  private sessionsOf(indexes: number[]): FakeSession[] {
    return indexes.map((index) => this.host.sessions.get(`perf-session-${index}`)!);
  }

  start() {
    const all = [...this.plan.foreground, ...this.plan.background];
    for (const index of all) {
      const session = this.host.sessions.get(`perf-session-${index}`)!;
      this.host.beginTurn(session, script(this.plan, index, this.seed));
    }
    this.native.notifyProject();
    for (const session of this.sessionsOf(this.plan.foreground))
      this.native.emitCommit(session.id, 0);
    this.startedAt = performance.now();
    this.native.onEmit = () => {};
    this.run();
  }

  private commit(index: number) {
    for (const session of this.sessionsOf(this.plan.background))
      this.host.applyChunks(session, this.plan.deltasPerCommit, this.plan.toolEvery);
    for (const session of this.sessionsOf(this.plan.foreground)) {
      this.host.applyChunks(session, this.plan.deltasPerCommit, this.plan.toolEvery);
      this.native.emitCommit(session.id, index);
      const token = (session.live?.next ?? 0) - 1;
      if (token >= 0) this.note(`s${session.index}`, token, performance.now());
    }
    this.emitted +=
      this.plan.deltasPerCommit * (this.plan.foreground.length + this.plan.background.length);
  }

  private run = () => {
    if (this.stopped) return;
    const now = performance.now();
    // Commit content is fixed by its index, so a late timer only batches commits; it never changes them.
    while (
      this.next <= this.plan.commits &&
      this.startedAt + this.next * this.plan.commitIntervalMs <= now
    ) {
      this.commit(this.next);
      this.next++;
    }
    if (this.next > this.plan.commits) {
      for (const session of this.sessionsOf([...this.plan.foreground, ...this.plan.background])) {
        this.host.endTurn(session);
        if (this.plan.foreground.includes(session.index))
          this.native.emitCommit(session.id, this.plan.commits + 1);
      }
      this.native.notifyProject();
      this.doneResolve?.();
      return;
    }
    const wait = this.startedAt + this.next * this.plan.commitIntervalMs - performance.now();
    this.timer = setTimeout(this.run, Math.max(0, wait));
  };

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.doneResolve?.();
  }
}
