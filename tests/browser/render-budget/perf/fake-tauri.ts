import {
  ENVIRONMENT_ID,
  FakeHost,
  MACHINE_ID,
  MODEL_ID,
  PROJECT_CWD,
  PROJECT_ID,
  type FakeSession,
} from "./fake-host";

// The native boundary. The renderer talks to the Host through Tauri's `invoke` (requests) and the
// window event "host-connection-event" (stream events, delivered by Rust in ordered batches of at most
// 8 ms / 64 events: src-tauri/src/host_ws/event_batch.rs). This module is that boundary: it implements
// `window.__TAURI_INTERNALS__`, keeps the event listeners the renderer registers, and answers the
// host_connection_* and remote_request commands from a FakeHost. Everything above it is real renderer code.

export const BATCH_WINDOW_MS = 8;
export const MAX_BATCH_EVENTS = 64;

const CAPABILITIES = [
  "transport.ws.sessions.v2",
  "transport.ws.streams.v2",
  "transport.ws.sessions.tail.v1",
  "machine.changes",
  "machine.changes.inlineSync",
  "sessions",
  "sessions.pages",
  "sessions.lazyHistory",
  "sessions.longPoll",
  "sessions.block",
  "models.list",
];

type Stream = {
  subscriptionId: string;
  streamId: string;
  sessionId: string;
  tail: boolean;
  epoch: string;
  sequence: number;
  sentRevision?: number;
  key: string;
};
type Listener = { event: string; handlerId: number };
type Poll = { sessions: Set<string>; projects: boolean; release: () => void };

export type TransportStats = {
  ipc: Record<string, number>;
  rpc: Record<string, number>;
  unhandled: Record<string, number>;
  eventsDelivered: number;
  batchesDelivered: number;
  maxBatchEvents: number;
  bytesDelivered: number;
  hostSimMs: number;
  desyncs: number;
};

declare global {
  interface Window {
    isTauri?: boolean;
    __TAURI_INTERNALS__?: unknown;
    [callback: `_${number}`]: ((event: unknown) => void) | undefined;
  }
}

/** One macrotask hop without the 4 ms timer clamp: the cost of an asynchronous IPC round trip. */
export function macrotask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(0);
  });
}

export type PrecomputedEvent = {
  revision: number;
  baseRevision?: number;
  kind: "snapshot" | "delta";
  json: string;
};

export class FakeNative {
  readonly stats: TransportStats = {
    ipc: {},
    rpc: {},
    unhandled: {},
    eventsDelivered: 0,
    batchesDelivered: 0,
    maxBatchEvents: 0,
    bytesDelivered: 0,
    hostSimMs: 0,
    desyncs: 0,
  };
  readonly machine = {
    id: MACHINE_ID,
    name: "This computer",
    endpoint: "http://127.0.0.1:3774",
    environmentId: ENVIRONMENT_ID,
    localHost: true,
  };
  private nextCallback = 1;
  private nextEventId = 1;
  private readonly listeners = new Map<number, Listener>();
  private readonly streams = new Map<string, Stream>();
  private readonly generation = 1;
  private queue: string[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private streamCounter = 0;
  private readonly held = new Set<() => void>();
  /** Held `machine.changes` requests, answered when a commit lands on a session they watch. */
  private readonly polls = new Set<Poll>();
  /** Events recorded by a dry run, keyed `sessionId` then commit index. */
  private precomputed = new Map<string, PrecomputedEvent[]>();
  /** Called with (sessionId, lastTokenIndex, time) when an event carrying new text is queued. */
  onEmit: (sessionId: string, time: number) => void = () => {};
  /** Called with the time a `sessions.searchContent` reply leaves the Host model. */
  onSearchReply: (time: number) => void = () => {};

  constructor(public host: FakeHost) {}

  reset(host: FakeHost) {
    this.host = host;
    this.streams.clear();
    this.precomputed = new Map();
    for (const release of this.held) release();
    this.held.clear();
  }

  install() {
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: (callback: (event: unknown) => void) => {
        const id = this.nextCallback++;
        window[`_${id}`] = callback;
        return id;
      },
      unregisterCallback: (id: number) => {
        delete window[`_${id}`];
      },
      convertFileSrc: (path: string) => path,
      invoke: (command: string, args: Record<string, unknown> = {}) => this.invoke(command, args),
    };
  }

  setPrecomputed(sessionId: string, events: PrecomputedEvent[]) {
    this.precomputed.set(sessionId, events);
  }

  /** Releases every held long poll (end of a run) so no timer or promise outlives the page state. */
  releaseHeld() {
    for (const release of this.held) release();
    this.held.clear();
  }

  private bump(table: Record<string, number>, name: string) {
    table[name] = (table[name] ?? 0) + 1;
  }

  private async invoke(command: string, args: Record<string, unknown>): Promise<unknown> {
    this.bump(this.stats.ipc, command);
    await macrotask();
    switch (command) {
      case "plugin:event|listen": {
        const id = this.nextEventId++;
        this.listeners.set(id, { event: String(args.event), handlerId: Number(args.handler) });
        return id;
      }
      case "plugin:event|unlisten":
        this.listeners.delete(Number(args.eventId));
        return undefined;
      case "remote_machines":
        return [this.machine];
      case "local_host_connect":
        return this.machine;
      case "remote_request": {
        const method = String(args.method);
        return this.rpc(method, (args.params ?? {}) as Record<string, unknown>);
      }
      case "host_connection_attach":
        this.queueState("connecting");
        this.queueState("ready");
        return true;
      case "host_connection_detach":
      case "host_connection_cancel":
        return undefined;
      case "host_connection_request": {
        const result = await this.rpc(
          String(args.method),
          (args.params ?? {}) as Record<string, unknown>,
          true,
        );
        return { generation: this.generation, result };
      }
      default:
        this.bump(this.stats.unhandled, command);
        return null;
    }
  }

  private queueState(phase: "connecting" | "ready") {
    this.enqueue(
      JSON.stringify({
        machineId: MACHINE_ID,
        event: { kind: "state", environmentId: ENVIRONMENT_ID, generation: this.generation, phase },
      }),
      true,
    );
  }

  private timed<T>(work: () => T): T {
    const started = performance.now();
    try {
      return work();
    } finally {
      this.stats.hostSimMs += performance.now() - started;
    }
  }

  private clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }

  private session(params: Record<string, unknown>): FakeSession {
    const session = this.host.sessions.get(String(params.sessionId));
    if (!session) throw new Error("Unknown fixture session");
    return session;
  }

  private async rpc(method: string, params: Record<string, unknown>, ws = false): Promise<unknown> {
    this.bump(this.stats.rpc, method);
    switch (method) {
      case "subscriptions.open":
        return this.openStream(params);
      case "subscriptions.ack":
        return { accepted: true };
      case "subscriptions.close": {
        for (const [key, stream] of this.streams)
          if (stream.subscriptionId === params.subscriptionId) {
            this.streams.delete(key);
            this.host.forgetStream(stream.key);
          }
        return { accepted: true };
      }
      case "environment.describe":
        return {
          protocolVersion: 1,
          environmentId: ENVIRONMENT_ID,
          name: this.machine.name,
          providers: ["claude"],
          platform: "win32",
          capabilities: CAPABILITIES,
        };
      case "projects.list":
        return [{ id: PROJECT_ID, cwd: PROJECT_CWD, name: "perf-project" }];
      case "projects.open":
        return { id: PROJECT_ID, cwd: PROJECT_CWD, name: "perf-project" };
      case "sessions.list": {
        // The Host lists one project. The app also asks for the chats without a project; answering
        // with the fixture's chats would file them there, and their panes would never load.
        if (params.projectId !== PROJECT_ID) return { etag: "list-empty", sessions: [] };
        const etag = `list-${this.host.listRevision}`;
        if (params.known === etag) return { unchanged: true, etag };
        return this.timed(() => ({
          etag,
          sessions: this.clone(
            this.host.order.map((id) => this.host.summary(this.host.sessions.get(id)!)),
          ),
        }));
      }
      case "sessions.sync":
        return this.timed(() => this.clone(this.host.sync(this.session(params), params)));
      case "sessions.page":
        return this.timed(() => this.clone(this.host.page(this.session(params), params)));
      case "sessions.get":
        return this.timed(() => this.clone(this.host.view(this.session(params), false)));
      case "machine.changes": {
        // The Host's change feed. A session whose revision differs from the one the renderer holds is
        // answered at once; otherwise the request is held until a commit lands or the wait ends. The
        // reply is a hint (session id and revision): the renderer then reads the change with sessions.sync.
        const demanded = ((params.sessions ?? []) as { sessionId: string; revision: number }[]).map(
          (entry) => ({ sessionId: entry.sessionId, revision: entry.revision }),
        );
        const changed = () =>
          demanded.filter((entry) => {
            const session = this.host.sessions.get(entry.sessionId);
            return !!session && session.revision !== entry.revision;
          });
        const projectDemand = (
          (params.projects ?? []) as { projectId: string; known?: string }[]
        ).filter((entry) => entry.projectId === PROJECT_ID);
        if (projectDemand.length) this.bump(this.stats.rpc, "machine.changes[projects]");
        const projectsChanged = () =>
          projectDemand.flatMap((entry) => {
            const change = this.host.projectChange(entry.projectId, entry.known);
            return change ? [change] : [];
          });
        const reply = () => ({
          instanceId: "perf-instance",
          reset: false,
          sessions: changed().map((entry) => {
            const session = this.host.sessions.get(entry.sessionId)!;
            return {
              sessionId: session.id,
              revision: session.revision,
              sourceEpoch: session.sourceEpoch,
            };
          }),
          projects: this.timed(projectsChanged),
        });
        const wait = Math.min(typeof params.waitMs === "number" ? params.waitMs : 0, 20_000);
        const projectPending = () =>
          projectDemand.some((entry) => entry.known !== this.host.projectEtag());
        if (wait > 0 && !changed().length && !projectPending())
          await new Promise<void>((resolve) => {
            const poll: Poll = {
              projects: projectDemand.length > 0,
              sessions: new Set(demanded.map((entry) => entry.sessionId)),
              release: () => {
                clearTimeout(timer);
                this.polls.delete(poll);
                this.held.delete(poll.release);
                resolve();
              },
            };
            const timer = setTimeout(poll.release, wait);
            this.polls.add(poll);
            this.held.add(poll.release);
          });
        return reply();
      }
      case "sessions.searchContent": {
        const result = this.timed(() => this.host.searchContent(String(params.query ?? "")));
        this.onSearchReply(performance.now());
        return result;
      }
      case "models.list":
        return {
          models: {
            claude: [
              {
                id: MODEL_ID,
                harness: "claude",
                name: "Claude fixture model",
                nativeId: "render-measure",
                settings: [],
              },
            ],
          },
          errors: {},
        };
      case "sessions.queue.get":
        return { revision: 0, messages: [], status: "idle" };
      case "git.branches":
        return { current: "main", branches: ["main"] };
      case "git.worktrees":
        return { worktrees: [] };
      case "workspace.run":
        // The turn-review card asks the checkpoint store through the Host; a fixture chat has changed no files.
        if (params.command === "session_checkpoint_status") return { files: [] };
        this.bump(this.stats.unhandled, `workspace.run:${String(params.command)}`);
        return [];
      default:
        this.bump(this.stats.unhandled, `rpc:${method}`);
        void ws;
        return null;
    }
  }

  private openStream(params: Record<string, unknown>) {
    const target = params.target as { kind: string; sessionId?: string; tail?: true };
    const subscriptionId = String(params.subscriptionId);
    const streamId = `perf-stream-${++this.streamCounter}`;
    if (target.kind !== "session" || !target.sessionId) {
      // Not a stream this harness drives; the Host would accept it and send nothing we model.
      this.bump(this.stats.unhandled, `stream:${target.kind}`);
      return { subscriptionId, streamId };
    }
    const stream: Stream = {
      subscriptionId,
      streamId,
      sessionId: target.sessionId,
      tail: target.tail === true,
      epoch: `perf-epoch-${this.streamCounter}`,
      sequence: 0,
      key: JSON.stringify([`native:${MACHINE_ID}`, target.sessionId]),
    };
    this.streams.set(subscriptionId, stream);
    // The snapshot follows the open reply, as the Host's hub sends it.
    void macrotask().then(() => this.sendSnapshot(stream));
    return { subscriptionId, streamId };
  }

  private envelope(
    stream: Stream,
    kind: "snapshot" | "delta",
    revision: number,
    baseRevision: number | undefined,
    dataJson: string,
  ) {
    stream.sequence++;
    const params =
      `{"subscriptionId":${JSON.stringify(stream.subscriptionId)},"streamId":${JSON.stringify(stream.streamId)},` +
      `"cursor":{"epoch":${JSON.stringify(stream.epoch)},"sequence":${stream.sequence}},` +
      (baseRevision === undefined ? "" : `"baseRevision":${baseRevision},`) +
      `"revision":${revision},"kind":"${kind}","data":${dataJson}}`;
    return (
      `{"machineId":${JSON.stringify(MACHINE_ID)},"event":{"kind":"subscription","environmentId":${JSON.stringify(ENVIRONMENT_ID)},` +
      `"generation":${this.generation},"event":{"jsonrpc":"2.0","method":"subscription.event","params":${params}}}}`
    );
  }

  private sendSnapshot(stream: Stream) {
    const session = this.host.sessions.get(stream.sessionId);
    if (!session) return;
    const read = this.timed(() => this.host.streamData(stream.key, session, undefined));
    stream.sentRevision = read.revision;
    this.enqueue(
      this.envelope(stream, "snapshot", read.revision, undefined, JSON.stringify(read.data)),
    );
  }

  /** Sends the event for one Host commit to every stream that watches the session. */
  emitCommit(sessionId: string, commitIndex: number) {
    const session = this.host.sessions.get(sessionId);
    if (!session) return;
    for (const poll of Array.from(this.polls)) if (poll.sessions.has(sessionId)) poll.release();
    for (const stream of this.streams.values()) {
      if (stream.sessionId !== sessionId) continue;
      const recorded = this.precomputed.get(sessionId)?.[commitIndex];
      if (
        recorded &&
        recorded.baseRevision === stream.sentRevision &&
        recorded.revision === session.revision
      ) {
        stream.sentRevision = recorded.revision;
        this.enqueue(
          this.envelope(
            stream,
            recorded.kind,
            recorded.revision,
            recorded.baseRevision,
            recorded.json,
          ),
        );
      } else {
        // The renderer held a different baseline than the dry run assumed: compute it now, and say so.
        this.stats.desyncs++;
        const read = this.timed(() =>
          this.host.streamData(stream.key, session, stream.sentRevision),
        );
        stream.sentRevision = read.revision;
        this.enqueue(
          this.envelope(
            stream,
            read.kind,
            read.revision,
            read.baseRevision,
            JSON.stringify(read.data),
          ),
        );
      }
      this.onEmit(sessionId, performance.now());
    }
  }

  /** A list-visible change (a turn started or ended): wakes the held requests that watch the project. */
  notifyProject() {
    for (const poll of Array.from(this.polls)) if (poll.projects) poll.release();
  }

  /** Held change-feed requests: the renderer is waiting for the next commit. */
  pollCount(): number {
    return this.polls.size;
  }

  hasStream(sessionId: string): boolean {
    for (const stream of this.streams.values()) if (stream.sessionId === sessionId) return true;
    return false;
  }

  private enqueue(json: string, immediate = false) {
    this.queue.push(json);
    if (immediate || this.queue.length >= MAX_BATCH_EVENTS) {
      this.flush();
      return;
    }
    this.timer ??= setTimeout(() => this.flush(), BATCH_WINDOW_MS);
  }

  private flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.queue;
    this.queue = [];
    if (!batch.length) return;
    // Rust emits the batch as one JS eval: the webview parses a single array literal.
    const text = `[${batch.join(",")}]`;
    const payload = JSON.parse(text) as unknown;
    this.stats.eventsDelivered += batch.length;
    this.stats.batchesDelivered++;
    this.stats.maxBatchEvents = Math.max(this.stats.maxBatchEvents, batch.length);
    this.stats.bytesDelivered += text.length;
    for (const [eventId, listener] of Array.from(this.listeners)) {
      if (listener.event !== "host-connection-event") continue;
      window[`_${listener.handlerId}`]?.({ event: listener.event, id: eventId, payload });
    }
  }
}
