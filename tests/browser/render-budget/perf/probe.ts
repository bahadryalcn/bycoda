// In-page measurement for the renderer harness. It observes the page and never changes what the app
// renders: PerformanceObservers (long animation frames, long tasks, event timing), a requestAnimationFrame
// frame clock, a MutationObserver that finds streamed tokens in the DOM, and wrappers that count timers
// and listeners. Installed before any application module runs (see entry.ts).

export type Stat = {
  count: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
  mean: number | null;
};
export type ProbeResult = {
  durationMs: number;
  loaf: { supported: boolean; count: number; totalMs: number; maxMs: number; blockingMs: number };
  longTasks: {
    supported: boolean;
    count: number;
    totalMs: number;
    maxMs: number;
    blockingMs: number;
  };
  frames: {
    count: number;
    p50: number | null;
    p95: number | null;
    max: number | null;
    dropped: number;
    over100: number;
    over200: number;
  };
  delta: {
    emitted: number;
    seenInDom: number;
    notSeen: number;
    toDomMs: Stat;
    toFrameMs: Stat;
    liveness: {
      distinctValues: number;
      monotonic: boolean;
      finalSeen: Record<string, number>;
      finalEmitted: Record<string, number>;
    };
  };
  interactions: {
    keystrokeToFrameMs: Stat;
    count: number;
    durationMs: Stat;
    inputDelayMs: Stat;
    processingMs: Stat;
  };
  switches: { count: number; latencyMs: Stat };
  search: { resultToPaintMs: Stat; repliesUnpainted: number };
  timers: { created: number; cleared: number; liveTimeouts: number; liveIntervals: number };
  listeners: { added: number; removed: number };
  errors: string[];
};

type Mark = { session: string; token: number; emittedAt: number };

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? null;
}
export function stat(values: number[]): Stat {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted.length ? sorted[sorted.length - 1]! : null,
    mean: sorted.length ? sum / sorted.length : null,
  };
}

const TOKEN = /\bs(\d+)t(\d+)(?![0-9])/g;

type LoafEntry = PerformanceEntry & { blockingDuration?: number };

class Probe {
  private observers: PerformanceObserver[] = [];
  private active = false;
  private startedAt = 0;
  private loaf: LoafEntry[] = [];
  private longTasks: PerformanceEntry[] = [];
  private frameTimes: number[] = [];
  private frameHandle = 0;
  private interactions = new Map<number, { duration: number; delay: number; processing: number }>();
  private marks: Mark[] = [];
  private firstDom = new Map<string, number>();
  private firstFrame = new Map<string, number>();
  private highestDom = new Map<string, number>();
  private domSamples: number[] = [];
  private monotonic = true;
  private mutation?: MutationObserver;
  private switches: number[] = [];
  private keyLatencies: number[] = [];
  private pendingSwitch?: number;
  private pointerAt = 0;
  private errors: string[] = [];
  private pendingReplies: number[] = [];
  private searchPaints: number[] = [];
  readonly supports = {
    loaf: PerformanceObserver.supportedEntryTypes.includes("long-animation-frame"),
    longtask: PerformanceObserver.supportedEntryTypes.includes("longtask"),
    event: PerformanceObserver.supportedEntryTypes.includes("event"),
  };
  // Timer and listener bookkeeping runs from page load, so a window's net change can be reported.
  private timersCreated = 0;
  private timersCleared = 0;
  private liveTimeouts = new Set<number>();
  private liveIntervals = new Set<number>();
  private listenersAdded = 0;
  private listenersRemoved = 0;
  private baseline = { created: 0, cleared: 0, added: 0, removed: 0 };

  constructor() {
    this.wrapTimers();
    this.wrapListeners();
    window.addEventListener("error", (event) => this.errors.push(`error: ${event.message}`));
    window.addEventListener("unhandledrejection", (event) =>
      this.errors.push(`unhandledrejection: ${String(event.reason)}`),
    );
    window.addEventListener("pointerdown", () => (this.pointerAt = performance.now()), true);
    window.addEventListener(
      "keydown",
      (event) => {
        this.pointerAt = performance.now();
        const target = event.target;
        if (
          !this.active ||
          !(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)
        )
          return;
        // Every keystroke, not only the slow ones Event Timing reports: key down to the next frame.
        const started = event.timeStamp;
        requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => this.keyLatencies.push(performance.now() - started);
          channel.port2.postMessage(0);
        });
      },
      true,
    );
  }

  private wrapTimers() {
    const nativeSetTimeout = window.setTimeout.bind(window);
    const nativeSetInterval = window.setInterval.bind(window);
    const nativeClearTimeout = window.clearTimeout.bind(window);
    const nativeClearInterval = window.clearInterval.bind(window);
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      this.timersCreated++;
      const id: number = nativeSetTimeout(
        typeof handler === "function"
          ? (...inner: unknown[]) => {
              this.liveTimeouts.delete(id);
              return (handler as (...values: unknown[]) => unknown)(...inner);
            }
          : handler,
        delay,
        ...args,
      );
      this.liveTimeouts.add(id);
      return id;
    }) as typeof window.setTimeout;
    window.setInterval = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      this.timersCreated++;
      const id: number = nativeSetInterval(handler, delay, ...args);
      this.liveIntervals.add(id);
      return id;
    }) as typeof window.setInterval;
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined && this.liveTimeouts.delete(id)) this.timersCleared++;
      nativeClearTimeout(id);
    }) as typeof window.clearTimeout;
    window.clearInterval = ((id?: number) => {
      if (id !== undefined && this.liveIntervals.delete(id)) this.timersCleared++;
      nativeClearInterval(id);
    }) as typeof window.clearInterval;
  }

  private wrapListeners() {
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    // The wrappers need the event target as `this`, so they count through arrow functions of the probe.
    const countAdded = () => this.listenersAdded++;
    const countRemoved = () => this.listenersRemoved++;
    EventTarget.prototype.addEventListener = function (
      this: EventTarget,
      ...args: Parameters<typeof add>
    ) {
      countAdded();
      return add.apply(this, args);
    } as typeof add;
    EventTarget.prototype.removeEventListener = function (
      this: EventTarget,
      ...args: Parameters<typeof remove>
    ) {
      countRemoved();
      return remove.apply(this, args);
    } as typeof remove;
  }

  private observe(
    type: string,
    handler: (entries: PerformanceEntry[]) => void,
    extra: PerformanceObserverInit = {},
  ) {
    try {
      const observer = new PerformanceObserver((list) => handler(list.getEntries()));
      observer.observe({ type, ...extra } as PerformanceObserverInit);
      this.observers.push(observer);
    } catch (error) {
      this.errors.push(`observer ${type}: ${String(error)}`);
    }
  }

  /** The fake host calls this when it queues an event whose newest token is `token`. */
  noteEmit(session: string, token: number, emittedAt: number) {
    if (this.active) this.marks.push({ session, token, emittedAt });
  }

  /** The fake Host calls this when a search reply leaves it. */
  noteSearchReply(at: number) {
    if (this.active) this.pendingReplies.push(at);
  }

  /**
   * Result to paint: the first DOM change inside the search surface after a reply, then the next frame.
   * Changes elsewhere (the streaming chat) are ignored, so the figure is not a streaming artefact.
   */
  private searchMutations(records: MutationRecord[]) {
    if (!this.pendingReplies.length) return;
    const inside = records.some((record) => {
      const node = record.target instanceof Element ? record.target : record.target.parentElement;
      return !!node?.closest("[data-perf-search]");
    });
    if (!inside) return;
    const replies = this.pendingReplies.splice(0);
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        const painted = performance.now();
        for (const at of replies) this.searchPaints.push(painted - at);
      };
      channel.port2.postMessage(0);
    });
  }

  /** The fixture calls this after a chat switch committed, with the pointer time that caused it. */
  noteSwitchStarted() {
    this.pendingSwitch = this.pointerAt || performance.now();
  }
  noteSwitchCommitted() {
    const started = this.pendingSwitch;
    if (started === undefined || !this.active) return;
    this.pendingSwitch = undefined;
    requestAnimationFrame(() => {
      const done = () => this.switches.push(performance.now() - started);
      const channel = new MessageChannel();
      channel.port1.onmessage = done;
      channel.port2.postMessage(0);
    });
  }

  begin() {
    this.loaf = [];
    this.longTasks = [];
    this.frameTimes = [];
    this.interactions.clear();
    this.marks = [];
    this.firstDom.clear();
    this.firstFrame.clear();
    this.highestDom.clear();
    this.domSamples = [];
    this.monotonic = true;
    this.switches = [];
    this.keyLatencies = [];
    this.pendingReplies = [];
    this.searchPaints = [];
    this.errors = [];
    this.baseline = {
      created: this.timersCreated,
      cleared: this.timersCleared,
      added: this.listenersAdded,
      removed: this.listenersRemoved,
    };
    this.startedAt = performance.now();
    this.active = true;
    if (this.supports.loaf)
      this.observe(
        "long-animation-frame",
        (entries) => this.loaf.push(...(entries as LoafEntry[])),
        { buffered: false },
      );
    if (this.supports.longtask)
      this.observe("longtask", (entries) => this.longTasks.push(...entries), { buffered: false });
    if (this.supports.event)
      this.observe("event", (entries) => this.onEvents(entries), {
        durationThreshold: 16,
        buffered: false,
      } as PerformanceObserverInit);
    let last = performance.now();
    const tick = (time: number) => {
      this.frameTimes.push(time - last);
      last = time;
      this.frameHandle = requestAnimationFrame(tick);
    };
    this.frameHandle = requestAnimationFrame(tick);
    this.mutation = new MutationObserver((records) => {
      this.scan(records);
      this.searchMutations(records);
    });
    this.mutation.observe(document.body, { subtree: true, childList: true, characterData: true });
  }

  /** Event Timing reports only events of 16 ms or more, so these are the slow interactions. */
  private onEvents(entries: PerformanceEntry[]) {
    for (const entry of entries as (PerformanceEntry & {
      interactionId?: number;
      processingStart: number;
      processingEnd: number;
    })[]) {
      if (!entry.interactionId) continue;
      const previous = this.interactions.get(entry.interactionId);
      if (previous && previous.duration >= entry.duration) continue;
      this.interactions.set(entry.interactionId, {
        duration: entry.duration,
        delay: entry.processingStart - entry.startTime,
        processing: entry.processingEnd - entry.processingStart,
      });
    }
  }

  private scan(records: MutationRecord[]) {
    const now = performance.now();
    const found = new Map<string, number>();
    const read = (text: string) => {
      TOKEN.lastIndex = 0;
      for (let match = TOKEN.exec(text); match; match = TOKEN.exec(text)) {
        const key = `s${match[1]}`;
        const value = Number(match[2]);
        if (value > (found.get(key) ?? -1)) found.set(key, value);
      }
    };
    for (const record of records) {
      if (record.type === "characterData") read(record.target.textContent ?? "");
      else
        for (const node of record.addedNodes)
          if (node.nodeType === Node.TEXT_NODE) read(node.textContent ?? "");
          else if (node.nodeType === Node.ELEMENT_NODE) read((node as Element).textContent ?? "");
    }
    if (!found.size) return;
    for (const [session, token] of found) {
      const previous = this.highestDom.get(session) ?? -1;
      if (token < previous) this.monotonic = false;
      if (token > previous) {
        this.highestDom.set(session, token);
        this.domSamples.push(token);
        // Every token up to `token` is visible from this mutation on.
        for (let index = previous + 1; index <= token; index++)
          if (!this.firstDom.has(`${session}:${index}`))
            this.firstDom.set(`${session}:${index}`, now);
        requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => {
            const frameAt = performance.now();
            for (let index = previous + 1; index <= token; index++)
              if (!this.firstFrame.has(`${session}:${index}`))
                this.firstFrame.set(`${session}:${index}`, frameAt);
          };
          channel.port2.postMessage(0);
        });
      }
    }
  }

  end(): ProbeResult {
    this.active = false;
    cancelAnimationFrame(this.frameHandle);
    this.mutation?.disconnect();
    for (const observer of this.observers) {
      this.collect(observer);
      observer.disconnect();
    }
    this.observers = [];
    const durationMs = performance.now() - this.startedAt;
    const blocking = (entries: PerformanceEntry[]) =>
      entries.reduce((total, entry) => total + Math.max(0, entry.duration - 50), 0);
    const sum = (entries: PerformanceEntry[]) =>
      entries.reduce((total, entry) => total + entry.duration, 0);
    const max = (entries: PerformanceEntry[]) =>
      entries.reduce((top, entry) => Math.max(top, entry.duration), 0);
    const frames = this.frameTimes.slice(1);
    const sortedFrames = [...frames].sort((a, b) => a - b);
    const dropped = frames.reduce(
      (total, gap) => total + (gap > 25 ? Math.max(0, Math.round(gap / (1000 / 60)) - 1) : 0),
      0,
    );
    const toDom: number[] = [];
    const toFrame: number[] = [];
    let notSeen = 0;
    const finalEmitted: Record<string, number> = {};
    for (const mark of this.marks) {
      finalEmitted[mark.session] = Math.max(finalEmitted[mark.session] ?? -1, mark.token);
      const key = `${mark.session}:${mark.token}`;
      const dom = this.firstDom.get(key);
      const frame = this.firstFrame.get(key);
      if (dom === undefined) notSeen++;
      else toDom.push(Math.max(0, dom - mark.emittedAt));
      if (frame !== undefined) toFrame.push(Math.max(0, frame - mark.emittedAt));
    }
    const interactions = [...this.interactions.values()];
    const result: ProbeResult = {
      durationMs,
      loaf: {
        supported: this.supports.loaf,
        count: this.loaf.length,
        totalMs: sum(this.loaf),
        maxMs: max(this.loaf),
        blockingMs: this.loaf.reduce((total, entry) => total + (entry.blockingDuration ?? 0), 0),
      },
      longTasks: {
        supported: this.supports.longtask,
        count: this.longTasks.length,
        totalMs: sum(this.longTasks),
        maxMs: max(this.longTasks),
        blockingMs: blocking(this.longTasks),
      },
      frames: {
        count: frames.length,
        p50: percentile(sortedFrames, 50),
        p95: percentile(sortedFrames, 95),
        max: sortedFrames.length ? sortedFrames[sortedFrames.length - 1]! : null,
        dropped,
        over100: frames.filter((gap) => gap > 100).length,
        over200: frames.filter((gap) => gap > 200).length,
      },
      delta: {
        emitted: this.marks.length,
        seenInDom: toDom.length,
        notSeen,
        toDomMs: stat(toDom),
        toFrameMs: stat(toFrame),
        liveness: {
          distinctValues: new Set(this.domSamples).size,
          monotonic: this.monotonic,
          finalSeen: Object.fromEntries(this.highestDom),
          finalEmitted,
        },
      },
      interactions: {
        keystrokeToFrameMs: stat(this.keyLatencies),
        count: interactions.length,
        durationMs: stat(interactions.map((entry) => entry.duration)),
        inputDelayMs: stat(interactions.map((entry) => entry.delay)),
        processingMs: stat(interactions.map((entry) => entry.processing)),
      },
      switches: { count: this.switches.length, latencyMs: stat(this.switches) },
      search: {
        resultToPaintMs: stat(this.searchPaints),
        repliesUnpainted: this.pendingReplies.length,
      },
      timers: {
        created: this.timersCreated - this.baseline.created,
        cleared: this.timersCleared - this.baseline.cleared,
        liveTimeouts: this.liveTimeouts.size,
        liveIntervals: this.liveIntervals.size,
      },
      listeners: {
        added: this.listenersAdded - this.baseline.added,
        removed: this.listenersRemoved - this.baseline.removed,
      },
      errors: [...this.errors],
    };
    return result;
  }

  private collect(observer: PerformanceObserver) {
    // takeRecords hands over entries the callback has not seen yet.
    const records = observer.takeRecords() as PerformanceEntry[];
    if (!records.length) return;
    for (const entry of records) {
      if (entry.entryType === "long-animation-frame") this.loaf.push(entry as LoafEntry);
      else if (entry.entryType === "longtask") this.longTasks.push(entry);
      else if (entry.entryType === "event") this.onEvents([entry]);
    }
  }
}

export type PerfProbe = Probe;
export function installProbe(): Probe {
  const probe = new Probe();
  (window as unknown as { __probe: Probe }).__probe = probe;
  return probe;
}
