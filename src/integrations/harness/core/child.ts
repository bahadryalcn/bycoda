import { errorText } from "../../../shared/lib/errors";
import { recordBykitLaunch } from "./bykitLaunch";
import { hostCommand, hostRequest } from "../../../platform/tauri/hostCommand";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  isHarnessConstructionId,
  requireHarnessProcessReceipt,
  type HarnessProcessReceipt,
} from "../../../shared/model/harnessProcess";
import { configureGeneratedImageStorage } from "./generatedImages";
import {
  deliverNativeOutputItem,
  discardNativeOutputItems,
  invalidateNativeOutputDelivery,
  invalidateNativeOutputSession,
  invalidateNativeOutputConstruction,
  quarantineNativeOutputSession,
  observeNativeOutputBatch,
  observeNativeOutputState,
  captureNativeOutputWork,
  trackNativeOutputWork,
  type NativeOutputItem,
} from "./nativeOutputDelivery";
import { MAX_BUFFERED, MAX_BUFFERED_BYTES, pushBounded, type Buffered } from "./childBuffers";
export { MAX_BUFFERED_BYTES, pushBounded } from "./childBuffers";
import { observeProviderOperation } from "./providerObservation";
import {
  nativeControlTurnReceipt,
  nativeSessionCapability,
  type ControlTurnHandle,
} from "./controlTurn";
import type { HostRunHandle, HostRunBinding } from "./hostRun";
import { retireProviderProcess } from "./providerRetirement";
import { bridgedLaunch, bridgedProvider } from "./bridgedLaunch";
import {
  runtimeProviderBinaryPath,
  type ConfigurableBinaryProvider,
} from "../../../features/providers/model/providerBinaryPaths";

/** Per-session startup measurements captured by the Host child backend for debug telemetry. */
export type ChildSpawnMetrics = {
  prepareToolsMs: number;
  strictMcpConfig: boolean;
};

/** Process I/O is supplied by the desktop or a headless host. Provider
 * protocols never need to know which process owns their children. */
export interface ChildBackend {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<UnlistenFn>;
  /** Maps live provider child PIDs to their logical session IDs, when hosted in Node. */
  activeSessionPids?(): ReadonlyMap<number, string>;
  /** Most recent Host spawn phase timings for a session, when hosted in Node. */
  lastSpawnMetrics?(sessionId: string): ChildSpawnMetrics | undefined;
}

let backend: ChildBackend | undefined;

export function configureChildBackend(next: ChildBackend): void {
  if (bridge || users) throw new Error("Configure the child backend before starting the bridge");
  backend = next;
  configureGeneratedImageStorage({
    save: (input) => next.invoke("harness_save_generated_image", input),
    delete: (paths) => next.invoke("harness_delete_generated_images", { paths }),
  });
}

export function hasHeadlessChildBackend(): boolean {
  return backend !== undefined;
}

/** Live provider child PIDs mapped to their logical session IDs, when available. */
export function activeChildSessionPids(): ReadonlyMap<number, string> {
  return backend?.activeSessionPids?.() ?? new Map();
}

/** Most recent Host spawn phase timings for a session, when available. */
export function lastChildSpawnMetrics(sessionId: string): ChildSpawnMetrics | undefined {
  return backend?.lastSpawnMetrics?.(sessionId);
}

/** Providers run only in the Host process, which configures its backend at startup. */
function requireBackend(): ChildBackend {
  if (!backend)
    throw new Error("Providers run on the Host; no provider backend is configured here.");
  return backend;
}

/**
 * One provider management command: on the backend inside the Host, through the Host's
 * `harness.command` RPC (`host` form) in the renderer, which runs no provider.
 */
export function runProviderCommand<T>(
  legacy: { command: string; args?: Record<string, unknown> },
  host: { command: string; args?: Record<string, unknown> },
): Promise<T> {
  if (!backend) return hostCommand<T>(host.command, host.args);
  return backend.invoke<T>(legacy.command, legacy.args);
}

/** Provider-owned transcript files are read on the machine running the child. */
export function readHarnessTextFile(path: string): Promise<string> {
  return runProviderCommand<string>(
    { command: "harness_read_text_file", args: { path } },
    { command: "file.readProviderText", args: { path } },
  );
}

/** Bounded task output, read by the machine that owns the provider. */
export function readHarnessTaskOutput(
  path: string,
  taskId: string,
): Promise<{ text: string; truncated: boolean }> {
  return runProviderCommand(
    { command: "harness_read_task_output", args: { path, taskId } },
    { command: "claude.taskOutput.read", args: { path, taskId } },
  );
}

/** Private, provider-owned workspace; no project files or global agent settings. */
export function prepareHarnessTextWorkspace(
  content: string,
  hostRun?: HostRunHandle,
): Promise<{ cwd: string; logPath: string }> {
  const originalBackend = backend;
  if (hostRun !== undefined) {
    if (!originalBackend || !isOpaqueHostCapability(hostRun))
      return Promise.reject(new Error("An original Host backend and opaque run are required"));
    return originalBackend.invoke("harness_prepare_text_workspace", { content, hostRun });
  }
  return requireBackend().invoke("harness_prepare_text_workspace", { content });
}

/** Remove a workspace prepared without a Host run. Call only after its agent has exited. */
export function removeHarnessTextWorkspace(_cwd: string): Promise<void> {
  // shortcut: a headless backend's own workspaces are not removed here; upgrade by
  // adding harness_remove_text_workspace to that backend's invoke.
  return Promise.resolve();
}

function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return requireBackend().invoke<T>(command, args);
}

/**
 * Execute a provider management command on the machine owning its processes. The window has no
 * backend; the one command it needs, the list of configured ACP agents, is an owner RPC.
 */
export function invokeProviderCommand<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!backend && command === "generic_acp_list") return hostRequest<T>(command, args);
  return invoke<T>(command, args);
}

function listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<UnlistenFn> {
  return requireBackend().listen(event, handler);
}

type LinePayload = {
  sessionId: string;
  constructionId?: unknown;
  line: string;
  nativeOutput?: unknown;
};
type LinesPayload = {
  sessionId: string;
  constructionId?: unknown;
  lines: string[];
  nativeOutput?: unknown;
};
type SseBatchPayload = { sessionId: string; data: string[]; nativeOutput?: unknown };
type ExitPayload = {
  sessionId: string;
  code: number | null;
  pid?: number;
  constructionId?: unknown;
  reason?: string;
  nativeOutputState?: unknown;
};
type SsePayload = { sessionId: string; data: string; nativeOutput?: unknown };
type SseEndPayload = { sessionId: string; error?: string | null; nativeOutputState?: unknown };

type LineHandler = (line: string) => void;
type ExitHandler = (code: number | null, reason?: string) => void;
type SseHandler = (data: string) => void;
type SseEndHandler = (error?: string) => void;

const sseHandlers = new Map<string, SseHandler>();
const sseEndHandlers = new Map<string, SseEndHandler>();
const sseBuffer = new Map<string, Buffered>();
// Output may be broadcast to every window (the backend falls back to that when
// it does not know the owner). Only ids this window spawned or opened may
// buffer while unwatched; anything else would be held until the bridge
// is torn down, since nothing here ever watches or unwatches it.
const ownedSse = new Set<string>();
declare const childProcessBrand: unique symbol;
/** A private construction, not a session-to-current-process selector or operation grant. */
export type ChildProcessHandle = Readonly<{ sessionId: string; [childProcessBrand]: true }>;
declare const childTurnWriterBrand: unique symbol;
/** An immutable operation source, distinct from a process's birth turn. */
export type ChildTurnWriter = Readonly<{ sessionId: string; [childTurnWriterBrand]: true }>;
type ChildTurnBinding = Readonly<{
  version: 1;
  bindingId: string;
  sessionId: string;
  constructionId: string;
  turnId: string;
}>;
type ChildTurnWriterState = Readonly<{
  process: ChildProcessState;
  controlTurn?: ControlTurnHandle;
  hostRun?: HostRunHandle;
  invoke: ChildBackend["invoke"];
  backend: HarnessProcessReceipt["backend"];
  receipt: HarnessProcessReceipt;
  binding?: ChildTurnBinding;
  hostBinding?: HostRunBinding;
  beforeWrites: readonly (() => void)[];
}>;
type ProcessFrame = {
  constructionId: string;
  body:
    | { kind: "stdout" | "stderr"; line: string; nativeItem?: NativeOutputItem }
    | { kind: "exit"; code: number | null; pid?: number; reason?: string };
  references: number;
  consumed: boolean;
};
type ChildProcessState = {
  handle: ChildProcessHandle;
  /** Physical native route captured from this exact management grant. */
  routeId: string;
  nativeControlTurn?: ControlTurnHandle;
  purpose?: "management" | "utility";
  purposePage?: Promise<string>;
  purposeToken?: string;
  hostRun?: HostRunHandle;
  invoke: ChildBackend["invoke"];
  backend: HarnessProcessReceipt["backend"];
  ready: Promise<HarnessProcessReceipt>;
  resolve: (receipt: HarnessProcessReceipt) => void;
  reject: (error: unknown) => void;
  phase: "new" | "preparing" | "invoking" | "bound" | "failed";
  cancelled: boolean;
  retired: boolean;
  exited: boolean;
  order: number;
  receipt?: HarnessProcessReceipt;
  spawnReturned?: boolean;
  kill?: Promise<void>;
  handlers?: { line: LineHandler; exit: ExitHandler; stderr?: LineHandler };
  early: ProcessFrame[];
  earlyBytes: number;
};
const processStates = new WeakMap<ChildProcessHandle, ChildProcessState>();
const childTurnWriters = new WeakMap<ChildTurnWriter, ChildTurnWriterState>();
const processTurnBindings = new WeakMap<
  ChildProcessState,
  {
    controlled: WeakMap<ControlTurnHandle, Promise<ChildTurnWriter>>;
    hostRuns: WeakMap<HostRunHandle, Promise<ChildTurnWriter>>;
    uncontrolled?: Promise<ChildTurnWriter>;
  }
>();
const processRoutes = new Map<string, Set<ChildProcessState>>();
const currentChildren = new Map<string, ChildProcessHandle>();
const lineBuffer = new Map<ChildProcessState, Buffered>();
let spawnOrder = 0;
type GuardedSpawnAttempt = { generation: number };
type GuardedSpawnGroup = {
  latest: number;
  published: number;
  attempts: Set<GuardedSpawnAttempt>;
};
// Only restrictive in-process starts use this state. Retiring the group also
// fences work still awaiting its grant/bridges, without restoring a killed PID.
const guardedSpawns = new Map<string, GuardedSpawnGroup>();

const CHILD_PURPOSE = Symbol.for("bycoda.childProcessPurpose");

export function createChildProcessHandle(
  sessionId: string,
  nativeControlTurn?: ControlTurnHandle,
  purpose?: "management" | "utility",
): ChildProcessHandle {
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 512)
    throw new Error("Invalid harness process locator");
  if (nativeControlTurn) nativeControlTurnReceipt(nativeControlTurn);
  const raw = { sessionId };
  if (purpose) {
    Object.defineProperty(raw, CHILD_PURPOSE, { value: purpose, enumerable: false });
  }
  const handle = Object.freeze(raw) as ChildProcessHandle;
  if (!purpose) recordBykitLaunch(handle);
  let resolve!: ChildProcessState["resolve"];
  let reject!: ChildProcessState["reject"];
  const ready = new Promise<HarnessProcessReceipt>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A cancelled/failed construction need not have a write waiter yet.
  void ready.catch(() => undefined);
  processStates.set(handle, {
    handle,
    routeId: sessionId,
    nativeControlTurn,
    purpose,
    invoke: requireBackend().invoke.bind(requireBackend()),
    backend: "host",
    ready,
    resolve,
    reject,
    phase: "new",
    cancelled: false,
    retired: false,
    exited: false,
    order: 0,
    early: [],
    earlyBytes: 0,
  });
  return handle;
}

/** Physical route captured by this exact process handle after spawn admission. */
export function capturedChildRoute(handle: ChildProcessHandle): string {
  const state = processStates.get(handle);
  if (!state || !state.spawnReturned) throw new Error("Provider process route is not ready");
  return state.routeId;
}

/** The original construction's authority observation, never a current session lookup. */
export function captureChildControlTurn(handle: ChildProcessHandle): ControlTurnHandle | undefined {
  return childState(handle).nativeControlTurn;
}

function isOpaqueHostCapability(value: unknown): value is object {
  if (!value || typeof value !== "object" || !Object.isFrozen(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype === null || prototype === Object.prototype) && Reflect.ownKeys(value).length === 0
  );
}

/** Only an actual fresh construction may capture its source-issued birth run.
 * Warm operation bindings never replace that original association. */
export function associateChildHostRun(handle: ChildProcessHandle, hostRun: HostRunHandle): void {
  const state = childState(handle);
  if (state.backend !== "host" || state.nativeControlTurn)
    throw new Error("A Host run cannot target a Native control process");
  if (!isOpaqueHostCapability(hostRun)) throw new Error("An opaque Host run is required");
  if (state.hostRun === hostRun) return;
  if (state.phase !== "new" || state.hostRun)
    throw new Error("A process birth Host run cannot be replaced");
  state.hostRun = hostRun;
}

export function assertChildTurnWriter(handle: ChildProcessHandle, writer: ChildTurnWriter): void {
  const original = childTurnWriters.get(writer);
  if (!original || original.process !== childState(handle) || original.process.handle !== handle)
    throw new Error("Child turn writer belongs to a different process construction");
}

/** Add refusal checks while retaining the exact original construction and binding. */
export function guardChildTurnWriter(
  writer: ChildTurnWriter,
  beforeWrite: () => void,
): ChildTurnWriter {
  const original = childTurnWriters.get(writer);
  if (!original || typeof beforeWrite !== "function")
    throw new Error("An original child turn writer and synchronous guard are required");
  const guarded = Object.freeze({ sessionId: writer.sessionId }) as ChildTurnWriter;
  childTurnWriters.set(
    guarded,
    Object.freeze({
      ...original,
      beforeWrites: Object.freeze([...original.beforeWrites, beforeWrite]),
    }),
  );
  return guarded;
}

/** The pair is captured before waits; an unknown bind is never retried or retargeted. */
export function bindChildTurnWriter(
  handle: ChildProcessHandle,
  controlTurn?: ControlTurnHandle,
  hostRun?: HostRunHandle,
): Promise<ChildTurnWriter> {
  try {
    const process = childState(handle);
    if (hostRun !== undefined && !isOpaqueHostCapability(hostRun))
      throw new Error("An opaque Host run is required");
    if (controlTurn && hostRun) throw new Error("Native and Host turn sources cannot be combined");
    let pairs = processTurnBindings.get(process);
    if (!pairs) {
      pairs = { controlled: new WeakMap(), hostRuns: new WeakMap() };
      processTurnBindings.set(process, pairs);
    }
    const previous = hostRun
      ? pairs.hostRuns.get(hostRun)
      : controlTurn
        ? pairs.controlled.get(controlTurn)
        : pairs.uncontrolled;
    if (previous) return previous;
    const invoke = process.invoke;
    const backend = process.backend;
    const control = controlTurn ? nativeControlTurnReceipt(controlTurn) : undefined;
    const work = Promise.resolve().then(async () => {
      if (backend === "host" && control)
        throw new Error("A Native control turn cannot target a Host process");
      if (hostRun && backend !== "host")
        throw new Error("A Host run cannot target a Native process");
      if (hostRun && !isOpaqueHostCapability(hostRun))
        throw new Error("An opaque Host run is required");
      if (hostRun && !process.hostRun)
        throw new Error("Original process birth Host run is required before binding");
      if (backend === "host" && process.hostRun && !hostRun)
        throw new Error("Original Host run is required for this process writer");
      if (backend === "native" && process.nativeControlTurn && !control)
        throw new Error("Original Native control turn is required for this process writer");
      const receipt = process.receipt ?? (await process.ready);
      if (process.cancelled || process.retired || process.exited)
        throw new Error("Harness process construction retired");
      let binding: ChildTurnBinding | undefined;
      let hostBinding: HostRunBinding | undefined;
      if (backend === "host" && hostRun) {
        const raw = await invoke<unknown>("harness_bind_host_run", {
          sessionId: process.routeId,
          constructionId: receipt.constructionId,
          hostRun,
        });
        // This is only a closed opaque representation check. The original
        // backend's private authority recognizes the returned object on write.
        if (!isOpaqueHostCapability(raw)) throw new Error("Host run binding is unconfirmed");
        hostBinding = raw as HostRunBinding;
      }
      if (backend === "native" && control) {
        const raw = await invoke<unknown>("harness_bind_turn", {
          sessionId: process.routeId,
          constructionId: receipt.constructionId,
          controlTurn: control,
        });
        if (!raw || typeof raw !== "object" || Array.isArray(raw))
          throw new Error("Native child turn binding is unconfirmed");
        const fields = Object.getOwnPropertyDescriptors(raw);
        const names = ["version", "bindingId", "sessionId", "constructionId", "turnId"];
        if (
          Reflect.ownKeys(fields).length !== names.length ||
          !names.every(
            (name) =>
              Object.prototype.hasOwnProperty.call(fields, name) &&
              Object.prototype.hasOwnProperty.call(fields[name], "value"),
          ) ||
          fields.version.value !== 1 ||
          !isHarnessConstructionId(fields.bindingId.value) ||
          fields.sessionId.value !== control.sessionId ||
          fields.constructionId.value !== receipt.constructionId ||
          fields.turnId.value !== control.turnId
        )
          throw new Error("Native child turn binding is unconfirmed");
        binding = Object.freeze({
          version: 1,
          bindingId: fields.bindingId.value as string,
          sessionId: control.sessionId,
          constructionId: receipt.constructionId,
          turnId: control.turnId,
        });
      }
      const writer = Object.freeze({ sessionId: handle.sessionId }) as ChildTurnWriter;
      childTurnWriters.set(
        writer,
        Object.freeze({
          process,
          controlTurn,
          hostRun,
          invoke,
          backend,
          receipt,
          binding,
          hostBinding,
          beforeWrites: Object.freeze([]),
        }),
      );
      return writer;
    });
    if (hostRun) pairs.hostRuns.set(hostRun, work);
    else if (controlTurn) pairs.controlled.set(controlTurn, work);
    else pairs.uncontrolled = work;
    void work.catch(() => {});
    return work;
  } catch (error) {
    return Promise.reject(error);
  }
}

/** Fresh owner intent only. Deferred writers and finalizers retain their original handle. */
export function captureChildProcess(sessionId: string): ChildProcessHandle | undefined {
  const handle = currentChildren.get(sessionId);
  const state = handle && processStates.get(handle);
  return state && !state.cancelled && !state.retired && !state.exited ? handle : undefined;
}

function childState(handle: ChildProcessHandle): ChildProcessState {
  const state = processStates.get(handle);
  if (!state) throw new Error("An original harness process handle is required");
  return state;
}

/** Retire only this construction's Native output, never a replacement found by route. */
export function invalidateChildOutput(handle: ChildProcessHandle, reason: string): void {
  const state = childState(handle);
  if (state.backend !== "native" || state.order === 0) return;
  const invalidate = (receipt: HarnessProcessReceipt) =>
    invalidateNativeOutputConstruction(state.routeId, receipt.constructionId, reason);
  if (state.receipt) invalidate(state.receipt);
  else {
    // The actual invoked spawn may still return after local close/cancellation.
    // Only its own receipt can select a stream; unknown remains quarantined.
    void state.ready.then(invalidate, () => quarantineNativeOutputSession(state.routeId, reason));
  }
}

function registerProcess(state: ChildProcessState): void {
  const routes = processRoutes.get(state.routeId) ?? new Set<ChildProcessState>();
  routes.add(state);
  processRoutes.set(state.routeId, routes);
}

function bindProcessRoute(state: ChildProcessState, routeId: string): void {
  if (state.routeId === routeId) return;
  const old = processRoutes.get(state.routeId);
  const registered = old?.delete(state) ?? false;
  if (old && old.size === 0) processRoutes.delete(state.routeId);
  state.routeId = routeId;
  if (registered) registerProcess(state);
}

function releaseFrame(frame: ProcessFrame): void {
  frame.references -= 1;
  if (
    frame.references === 0 &&
    !frame.consumed &&
    frame.body.kind !== "exit" &&
    frame.body.nativeItem
  )
    discardNativeOutputItems([frame.body.nativeItem], "child-construction-unmatched");
}

function clearEarly(state: ChildProcessState): void {
  for (const frame of state.early) releaseFrame(frame);
  state.early = [];
  state.earlyBytes = 0;
}

function detachProcess(state: ChildProcessState): void {
  state.handlers = undefined;
  const buffered = lineBuffer.get(state);
  if (buffered?.nativeItems) discardNativeOutputItems(buffered.nativeItems, "child-unwatched");
  lineBuffer.delete(state);
  clearEarly(state);
  const routes = processRoutes.get(state.routeId);
  routes?.delete(state);
  if (!routes?.size) processRoutes.delete(state.routeId);
  if (currentChildren.get(state.handle.sessionId) === state.handle)
    currentChildren.delete(state.handle.sessionId);
}

function deliverProcessFrame(state: ChildProcessState, frame: ProcessFrame): void {
  if (
    frame.consumed ||
    state.cancelled ||
    state.retired ||
    state.receipt?.constructionId !== frame.constructionId
  )
    return;
  const body = frame.body;
  if (body.kind === "exit") {
    if (state.exited || !isCurrentChildExit(state.receipt.pid, body.pid)) return;
    frame.consumed = true;
    state.exited = true;
    if (currentChildren.get(state.handle.sessionId) === state.handle)
      currentChildren.delete(state.handle.sessionId);
    try {
      if (body.reason) state.handlers?.exit(body.code, body.reason);
      else state.handlers?.exit(body.code);
    } finally {
      // The process is already gone; retirement just clears the ledger record.
      void retireProviderProcess(state.handle).catch(() => {});
    }
    return;
  }
  frame.consumed = true;
  const handler = body.kind === "stdout" ? state.handlers?.line : state.handlers?.stderr;
  if (handler) deliverNativeOutputItem(body.nativeItem, () => handler(body.line));
  else if (body.kind === "stdout")
    pushBounded(
      lineBuffer,
      state,
      [body.line],
      MAX_BUFFERED_BYTES,
      body.nativeItem ? [body.nativeItem] : undefined,
    );
  else if (body.nativeItem) discardNativeOutputItems([body.nativeItem], "unwatched-stderr");
}

function routeProcessFrame(sessionId: string, frame: ProcessFrame): void {
  const routes = processRoutes.get(sessionId);
  const bound =
    routes &&
    [...routes].find(
      (state) =>
        !state.cancelled &&
        !state.retired &&
        state.receipt?.constructionId === frame.constructionId,
    );
  if (bound) {
    deliverProcessFrame(bound, frame);
  } else {
    for (const state of routes ?? []) {
      if (state.cancelled || state.retired || state.phase !== "invoking") continue;
      const bytes = frame.body.kind === "exit" ? 0 : frame.body.line.length;
      if (bytes > MAX_BUFFERED_BYTES) continue;
      frame.references += 1;
      state.early.push(frame);
      state.earlyBytes += bytes;
      while (state.early.length > MAX_BUFFERED || state.earlyBytes > MAX_BUFFERED_BYTES) {
        const dropped = state.early.shift()!;
        state.earlyBytes -= dropped.body.kind === "exit" ? 0 : dropped.body.line.length;
        releaseFrame(dropped);
      }
    }
  }
  if (!frame.references && !frame.consumed && frame.body.kind !== "exit" && frame.body.nativeItem)
    discardNativeOutputItems([frame.body.nativeItem], "child-construction-unmatched");
}

/** Delivers one replayed or SSE item on its own: a handler that throws must
 * not drop the rest of the batch (see receiveProcessLines). */
function deliverIsolatedItem(
  source: string,
  nativeItem: NativeOutputItem | undefined,
  handler: () => void,
): void {
  try {
    deliverNativeOutputItem(nativeItem, handler);
  } catch (error) {
    console.warn(`[bycoda] harness ${source} item handler failed`, {
      rule: "one failed item never drops the rest of its batch",
      error: errorText(error),
    });
    if (nativeItem) discardNativeOutputItems([nativeItem], "line-handler-failed");
  }
}

function receiveProcessLines(
  sessionId: string,
  constructionId: unknown,
  channel: "stdout" | "stderr",
  lines: readonly string[],
  metadata?: unknown,
): void {
  const nativeItems = observeNativeOutputBatch(sessionId, channel, lines, metadata);
  if (!isHarnessConstructionId(constructionId)) {
    if (nativeItems) discardNativeOutputItems(nativeItems, "child-construction-missing");
    return;
  }
  // Each line is delivered on its own: a handler that throws on one line
  // (a parser bug, a malformed frame) must not drop the rest of the batch,
  // which may carry the turn's result and would otherwise leave it busy forever.
  for (const [index, line] of lines.entries()) {
    const nativeItem = nativeItems?.[index];
    try {
      routeProcessFrame(sessionId, {
        constructionId,
        body: { kind: channel, line, nativeItem },
        references: 0,
        consumed: false,
      });
    } catch (error) {
      console.warn(`[bycoda] harness ${channel} line handler failed`, {
        sessionId,
        rule: "one failed line never drops the rest of its batch",
        error: errorText(error),
      });
      if (nativeItem) discardNativeOutputItems([nativeItem], "line-handler-failed");
    }
  }
}

/** True when this exit belongs to the child we currently have spawned. */
export function isCurrentChildExit(
  expectedPid: number | undefined,
  exitedPid: number | undefined,
): boolean {
  if (expectedPid == null || expectedPid <= 0) return false;
  if (exitedPid == null || exitedPid <= 0) return false;
  return exitedPid === expectedPid;
}

let bridge: Promise<UnlistenFn[]> | null = null;
let bridgeAttempt: symbol | null = null;
let users = 0;
let teardownTimer: ReturnType<typeof setTimeout> | undefined;

/** Output held for a child nobody watches yet. The byte bound is the real
 * limit; the item bound only keeps many tiny lines from piling up. */
function deliverSse(sessionId: string, data: readonly string[], metadata?: unknown) {
  const nativeItems = observeNativeOutputBatch(sessionId, "sse", data, metadata);
  const handler = sseHandlers.get(sessionId);
  if (handler) {
    for (const [index, item] of data.entries())
      deliverIsolatedItem("sse", nativeItems?.[index], () => handler(item));
    return;
  }
  if (ownedSse.has(sessionId))
    pushBounded(sseBuffer, sessionId, data, MAX_BUFFERED_BYTES, nativeItems);
  else if (nativeItems) discardNativeOutputItems(nativeItems, "unowned-buffer");
}

function ensureBridge() {
  if (bridge) return;
  let failed = false;
  const installed: UnlistenFn[] = [];
  const register = (pending: Promise<UnlistenFn>) =>
    pending.then((unlisten) => {
      if (failed) {
        unlisten();
        return () => undefined;
      }
      installed.push(unlisten);
      return unlisten;
    });
  const attempt = Symbol("bridge-installation");
  bridgeAttempt = attempt;
  const installation = Promise.all([
    register(
      listen<LinesPayload>("harness-stdout-lines", (event) => {
        receiveProcessLines(
          event.payload.sessionId,
          event.payload.constructionId,
          "stdout",
          event.payload.lines,
          event.payload.nativeOutput,
        );
      }),
    ),
    register(
      listen<LinePayload>("harness-stdout", (event) => {
        receiveProcessLines(
          event.payload.sessionId,
          event.payload.constructionId,
          "stdout",
          [event.payload.line],
          event.payload.nativeOutput,
        );
      }),
    ),
    register(
      listen<LinesPayload>("harness-stderr-lines", (event) => {
        receiveProcessLines(
          event.payload.sessionId,
          event.payload.constructionId,
          "stderr",
          event.payload.lines,
          event.payload.nativeOutput,
        );
      }),
    ),
    register(
      listen<LinePayload>("harness-stderr", (event) => {
        receiveProcessLines(
          event.payload.sessionId,
          event.payload.constructionId,
          "stderr",
          [event.payload.line],
          event.payload.nativeOutput,
        );
      }),
    ),
    register(
      listen<ExitPayload>("harness-exit", (event) => {
        observeNativeOutputState(event.payload.sessionId, event.payload.nativeOutputState);
        const { sessionId, constructionId, code, pid, reason } = event.payload;
        if (!isHarnessConstructionId(constructionId)) return;
        routeProcessFrame(sessionId, {
          constructionId,
          body: { kind: "exit", code, pid, reason },
          references: 0,
          consumed: false,
        });
      }),
    ),
    register(
      listen<SseBatchPayload>("harness-sse-batch", (event) => {
        deliverSse(event.payload.sessionId, event.payload.data, event.payload.nativeOutput);
      }),
    ),
    register(
      listen<SsePayload>("harness-sse", (event) => {
        deliverSse(event.payload.sessionId, [event.payload.data], event.payload.nativeOutput);
      }),
    ),
    register(
      listen<SseEndPayload>("harness-sse-end", (event) => {
        observeNativeOutputState(event.payload.sessionId, event.payload.nativeOutputState);
        const { sessionId, error } = event.payload;
        sseEndHandlers.get(sessionId)?.(error ?? undefined);
      }),
    ),
    register(
      listen<{ sessionId: string; nativeOutputState: unknown }>("harness-output-state", (event) => {
        observeNativeOutputState(event.payload.sessionId, event.payload.nativeOutputState);
      }),
    ),
  ]).catch((error: unknown) => {
    failed = true;
    installed.splice(0).forEach((unlisten) => unlisten());
    if (bridgeAttempt === attempt) {
      bridge = null;
      bridgeAttempt = null;
    }
    throw error;
  });
  void installation.catch(() => undefined);
  bridge = installation;
}

function teardownBridge() {
  invalidateNativeOutputDelivery("bridge-teardown");
  const pending = bridge;
  bridge = null;
  bridgeAttempt = null;
  for (const routes of Array.from(processRoutes.values()))
    for (const state of Array.from(routes)) {
      state.cancelled = true;
      if (state.phase === "new" || state.phase === "preparing")
        state.reject(new Error("Harness bridge retired"));
      detachProcess(state);
    }
  sseHandlers.clear();
  sseEndHandlers.clear();
  sseBuffer.clear();
  ownedSse.clear();
  currentChildren.clear();
  guardedSpawns.clear();
  void pending?.then((fns) => fns.forEach((fn) => fn())).catch(() => undefined);
}

export function startHarnessBridge(): () => void {
  users += 1;
  if (teardownTimer) {
    clearTimeout(teardownTimer);
    teardownTimer = undefined;
  }
  ensureBridge();
  return () => {
    users -= 1;
    if (users > 0) return;
    users = 0;
    teardownTimer = setTimeout(() => {
      teardownTimer = undefined;
      if (users === 0) teardownBridge();
    }, 0);
  };
}

export async function acquireHarnessBridge(): Promise<() => void> {
  const release = startHarnessBridge();
  const installation = bridge;
  try {
    await installation;
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    users = 0;
    if (teardownTimer) {
      clearTimeout(teardownTimer);
      teardownTimer = undefined;
    }
    teardownBridge();
  });
}

export function watchChild(
  handle: ChildProcessHandle,
  onLine: LineHandler,
  onExit: ExitHandler,
  onStderr?: LineHandler,
) {
  const state = childState(handle);
  if (state.cancelled || state.retired || state.phase === "failed")
    throw new Error("Harness process construction retired");
  registerProcess(state);
  const queued = lineBuffer.get(state);
  lineBuffer.delete(state);
  state.handlers = { line: onLine, exit: onExit, stderr: onStderr };
  if (queued)
    for (const [index, line] of queued.items.entries())
      deliverIsolatedItem("process-replay", queued.nativeItems?.[index] ?? undefined, () =>
        onLine(line),
      );
}

export function unwatchChild(handle: ChildProcessHandle) {
  const state = childState(handle);
  invalidateChildOutput(handle, "child-unwatched");
  state.cancelled = true;
  if (state.phase === "new" || state.phase === "preparing")
    state.reject(new Error("Harness process construction retired"));
  detachProcess(state);
}

export function watchSse(sessionId: string, onData: SseHandler, onEnd?: SseEndHandler) {
  const queued = sseBuffer.get(sessionId);
  sseBuffer.delete(sessionId);
  sseHandlers.set(sessionId, onData);
  if (onEnd) sseEndHandlers.set(sessionId, onEnd);
  if (queued)
    for (const [index, item] of queued.items.entries())
      deliverIsolatedItem("sse-replay", queued.nativeItems?.[index] ?? undefined, () =>
        onData(item),
      );
}

export function unwatchSse(sessionId: string) {
  invalidateNativeOutputSession(sessionId, "sse-unwatched");
  sseHandlers.delete(sessionId);
  sseEndHandlers.delete(sessionId);
  sseBuffer.delete(sessionId);
  ownedSse.delete(sessionId);
}

export type NativeAuthorityScope = { environmentId: string; generation: number };
const nativeAuthorityArgs = (scope?: NativeAuthorityScope) =>
  scope
    ? { authorityEnvironmentId: scope.environmentId, authorityGeneration: scope.generation }
    : {};

export async function spawnChild(
  handle: ChildProcessHandle,
  command: string,
  args: string[],
  cwd: string,
  account?: { provider: "claude" | "codex" | "grok" | "antigravity"; id: string },
  binaryProvider?: ConfigurableBinaryProvider,
  genericAcpId?: string,
  authority?: NativeAuthorityScope,
  beforeSpawn?: () => Promise<void>,
  logicalSessionId?: string,
  autoCompact?: "on" | "off",
  /** Start only bycoda's own MCP servers (delegated children). */
  bycodaMcpOnly?: boolean,
  /** Antigravity (`agy acp`) auto-compact threshold in tokens; the Host sets it per child. */
  autoCompactWindow?: number,
): Promise<void> {
  const state = childState(handle);
  const { sessionId } = handle;
  const authorityArgs = nativeAuthorityArgs(authority);
  const hostRun = state.hostRun;
  if (state.phase !== "new" || state.cancelled)
    throw new Error("Harness process construction is single-use or cancelled");
  state.phase = "preparing";
  registerProcess(state);
  const group = beforeSpawn
    ? (guardedSpawns.get(sessionId) ?? {
        latest: 0,
        published: 0,
        attempts: new Set<GuardedSpawnAttempt>(),
      })
    : undefined;
  const attempt: GuardedSpawnAttempt | undefined = group ? { generation: 0 } : undefined;
  const checkGuarded = () => {
    if (state.cancelled || state.retired || (group && guardedSpawns.get(sessionId) !== group))
      throw new Error("Provider startup cancelled");
  };
  if (group && attempt) {
    guardedSpawns.set(sessionId, group);
    group.attempts.add(attempt);
  } else {
    // Preserve the ordinary spawn path. Its newer start retires only pending
    // restrictive attempts, which must never overwrite its eventual PID.
    guardedSpawns.delete(sessionId);
  }
  try {
    checkGuarded();
    if (state.purposePage) state.purposeToken = await state.purposePage;
    checkGuarded();
    if (beforeSpawn && group && attempt) {
      await beforeSpawn();
      checkGuarded();
      if (!Number.isSafeInteger(group.latest + 1))
        throw new Error("Provider startup generation exhausted");
      attempt.generation = ++group.latest;
    }
    const binaryPath = binaryProvider ? runtimeProviderBinaryPath(binaryProvider) : undefined;
    // Only bridged providers wait here; other spawns keep their synchronous path to invoke.
    const { launchArgs, launchEnv } =
      !state.purpose && bridgedProvider(binaryProvider)
        ? await bridgedLaunch(binaryProvider, sessionId, args, autoCompact, bycodaMcpOnly)
        : { launchArgs: args, launchEnv: undefined };
    if (beforeSpawn && group && attempt) {
      await beforeSpawn();
      checkGuarded();
      if (group.latest !== attempt.generation) throw new Error("Provider startup cancelled");
    }
    checkGuarded();
    const managementRequest = Object.freeze({
      command,
      args: Object.freeze([...launchArgs]),
      cwd,
      account: account ? Object.freeze({ ...account }) : undefined,
      binaryProvider,
      binaryPath,
      purpose: state.purpose,
    });
    const managementGrant =
      state.backend === "native" && state.purpose && state.purposeToken
        ? await state.invoke<{ token: string; routeId: string } | null>(
            "harness_management_spawn_grant",
            {
              pageToken: state.purposeToken,
              command: managementRequest,
            },
          )
        : undefined;
    checkGuarded();
    if (managementGrant) bindProcessRoute(state, managementGrant.routeId);
    if (!Number.isSafeInteger(spawnOrder + 1))
      throw new Error("Provider startup generation exhausted");
    state.order = ++spawnOrder;
    state.phase = "invoking";
    const raw = await state.invoke<unknown>("harness_spawn", {
      ...managementRequest,
      sessionId: state.routeId,
      genericAcpId,
      launchEnv,
      ...(autoCompact ? { autoCompact } : {}),
      ...(autoCompactWindow ? { autoCompactWindow } : {}),
      ...(managementGrant
        ? {
            nativeManagementToken: managementGrant.token,
            nativeManagementRouteId: managementGrant.routeId,
            nativeManagementPurpose: state.purpose,
          }
        : {}),
      ...(logicalSessionId === undefined ? {} : { logicalSessionId }),
      ...(state.backend === "native" && state.nativeControlTurn
        ? { controlTurn: nativeControlTurnReceipt(state.nativeControlTurn) }
        : {}),
      ...(state.purpose && state.purposeToken
        ? { nativeProcessPurpose: { kind: state.purpose, pageToken: state.purposeToken } }
        : {}),
      ...(state.backend === "native" && state.nativeControlTurn
        ? { nativeSessionCapability: nativeSessionCapability(state.nativeControlTurn) }
        : {}),
      ...(state.backend === "host" && hostRun ? { hostRun } : {}),
      ...authorityArgs,
      // Functions are in-process restrictions, never desktop IPC/wire arguments.
      ...(state.backend === "host" && beforeSpawn ? { beforeSpawn } : {}),
    });
    state.spawnReturned = true;
    const receipt = requireHarnessProcessReceipt(raw, state.routeId, state.backend);
    state.receipt = receipt;
    state.phase = "bound";
    const previous = currentChildren.get(sessionId);
    const previousState = previous && processStates.get(previous);
    const superseded =
      state.retired ||
      (group &&
        attempt &&
        (guardedSpawns.get(sessionId) !== group || attempt.generation < group.published)) ||
      (previousState && previousState.order > state.order);
    if (!state.cancelled && !superseded) {
      if (group && attempt) group.published = attempt.generation;
      // Retain the witness on every older original, including pending replies.
      // A successor exiting before that reply arrives cannot resurrect it.
      for (const previous of Array.from(processRoutes.get(sessionId) ?? []))
        if (previous !== state && previous.order > 0 && previous.order < state.order) {
          previous.retired = true;
          detachProcess(previous);
        }
      if (
        previousState &&
        previousState !== state &&
        previousState.routeId !== sessionId &&
        previousState.order < state.order
      ) {
        previousState.retired = true;
        detachProcess(previousState);
      }
      currentChildren.set(sessionId, handle);
    } else if (superseded) {
      state.retired = true;
    }
    // Resolve only this receipt. A queued kill can now target it even after cancellation.
    state.resolve(receipt);
    const early = state.early;
    state.early = [];
    state.earlyBytes = 0;
    try {
      for (const frame of early) deliverProcessFrame(state, frame);
    } finally {
      for (const frame of early) releaseFrame(frame);
    }
    if (state.cancelled || state.retired) detachProcess(state);
  } catch (error) {
    if (!state.receipt) {
      state.phase = "failed";
      state.reject(error);
      detachProcess(state);
    }
    throw error;
  } finally {
    if (group && attempt) {
      group.attempts.delete(attempt);
      if (!group.attempts.size && guardedSpawns.get(sessionId) === group)
        guardedSpawns.delete(sessionId);
    }
  }
}

export function writeChild(
  handle: ChildProcessHandle | ChildTurnWriter,
  line: string,
  authority?: NativeAuthorityScope,
): Promise<void> {
  const work = captureNativeOutputWork();
  const authorityArgs = nativeAuthorityArgs(authority);
  try {
    const writer = childTurnWriters.get(handle as ChildTurnWriter);
    if (writer) {
      const original = writer.process;
      if (original.cancelled || original.retired || original.exited)
        throw new Error("Harness process construction retired");
      // Protocol preparation (including ACP bridges) may have awaited before
      // reaching this receipt-ready closure. No check at view creation replaces
      // the original operation's final refusal check here.
      for (const beforeWrite of writer.beforeWrites) {
        const result: unknown = beforeWrite();
        if (
          result !== null &&
          (typeof result === "object" || typeof result === "function") &&
          typeof (result as { then?: unknown }).then === "function"
        ) {
          void Promise.resolve(result).catch(() => {});
          throw new Error("Child turn writer guards must be synchronous");
        }
      }
      // A synchronous guard may reenter teardown. It cannot restore a retired
      // construction merely by returning normally.
      if (original.cancelled || original.retired || original.exited)
        throw new Error("Harness process construction retired");
      return trackNativeOutputWork(
        writer.invoke<void>(
          writer.hostBinding
            ? "harness_write_host_run"
            : writer.binding
              ? "harness_write_controlled"
              : "harness_write",
          {
            sessionId: original.routeId,
            constructionId: writer.receipt.constructionId,
            line,
            ...(writer.hostBinding
              ? { binding: writer.hostBinding }
              : writer.binding
                ? { binding: writer.binding }
                : {}),
            ...authorityArgs,
            ...(original.purpose && original.purposeToken
              ? {
                  nativeProcessPurpose: {
                    kind: original.purpose,
                    pageToken: original.purposeToken,
                  },
                }
              : {}),
            ...(writer.backend === "native" && writer.controlTurn
              ? { nativeSessionCapability: nativeSessionCapability(writer.controlTurn) }
              : {}),
          },
        ),
        work,
      );
    }
    const state = childState(handle as ChildProcessHandle);
    const write = (receipt: HarnessProcessReceipt) => {
      if (state.cancelled || state.retired || state.exited)
        throw new Error("Harness process construction retired");
      return state.invoke<void>("harness_write", {
        sessionId: state.routeId,
        constructionId: receipt.constructionId,
        line,
        ...authorityArgs,
        ...(state.purpose && state.purposeToken
          ? { nativeProcessPurpose: { kind: state.purpose, pageToken: state.purposeToken } }
          : {}),
        ...(state.backend === "native" && state.nativeControlTurn
          ? { nativeSessionCapability: nativeSessionCapability(state.nativeControlTurn) }
          : {}),
      });
    };
    return trackNativeOutputWork(
      state.receipt ? write(state.receipt) : state.ready.then(write),
      work,
    );
  } catch (error) {
    work?.fail("child-write-rejected");
    return Promise.reject(error);
  }
}

export function killChild(handle: ChildProcessHandle): Promise<void> {
  const state = childState(handle);
  if (state.kill) return state.kill;
  const beforeInvoke = state.phase === "new" || state.phase === "preparing";
  unwatchChild(handle);
  // Nothing to kill when the spawn failed or the process already exited.
  if (beforeInvoke || (state.phase === "failed" && !state.spawnReturned) || state.exited)
    return (state.kill = Promise.resolve());
  const kill = (receipt: HarnessProcessReceipt) =>
    state.invoke<void>("harness_kill", {
      sessionId: state.routeId,
      constructionId: receipt.constructionId,
    });
  const run: Promise<void> = (
    state.receipt
      ? kill(state.receipt)
      : state.ready.then(kill, (error: unknown) => {
          if (state.spawnReturned) {
            // Native accepted the spawn but returned an invalid receipt. Ask it
            // to stop the original session instead of treating validation as exit.
            // Without a valid construction id native answers CONSTRUCTION_REQUIRED
            // (there is nothing addressable to stop); that is not a kill failure.
            return state
              .invoke<void>("harness_kill", { sessionId: state.routeId })
              .catch((killError: unknown) => {
                if (/NATIVE_PROCESS_CONSTRUCTION_REQUIRED/.test(String(killError))) {
                  console.warn("[child] kill skipped, spawn receipt was invalid", killError);
                  return;
                }
                throw killError;
              });
          }
          console.warn("[child] kill skipped, spawn invoke rejected", error);
        })
  ).catch((error: unknown) => {
    // Do not cache a rejection; unknown/exited constructions are already gone.
    if (state.kill === run) state.kill = undefined;
    if (state.exited || /^NATIVE_PROCESS_CONSTRUCTION_STALE$/.test(errorText(error))) {
      console.warn("[child] kill target already gone", error);
      return;
    }
    throw error;
  });
  state.kill = run;
  return run;
}

function clearPageChildren(): void {
  // A naturally ended child can still have undelivered buffered output here.
  // Native kill_all cannot cancel that already-removed lifetime for us.
  invalidateNativeOutputDelivery("children-reset");
  for (const routes of Array.from(processRoutes.values()))
    for (const state of Array.from(routes)) {
      state.cancelled = true;
      if (state.phase === "new" || state.phase === "preparing")
        state.reject(new Error("Harness children reset"));
      detachProcess(state);
    }
  sseHandlers.clear();
  sseEndHandlers.clear();
  sseBuffer.clear();
  ownedSse.clear();
  currentChildren.clear();
  guardedSpawns.clear();
}

/** Discard this page's local routes; native page retirement stops its children. */
export function forgetWindowChildren(): void {
  clearPageChildren();
}

export type AntigravityTransport = "acp" | "stream-json";

type ResolvedHarnessBinary = {
  path: string;
  args?: string[];
  transport?: AntigravityTransport;
};

async function resolveHarnessBinary(
  provider: ConfigurableBinaryProvider,
  binaryPath?: string | null,
): Promise<ResolvedHarnessBinary> {
  if (provider === "acp")
    throw new Error("Select a configured ACP agent instead of resolving a provider binary");
  if (!backend) {
    // The Host owns its active binary overrides; omit `binaryPath` unless explicitly supplied so
    // cold startup neither races `binary.paths.read` nor misses the Host's shared per-provider key.
    const explicitPath = binaryPath === undefined ? undefined : binaryPath?.trim();
    return hostCommand("binary.resolve", {
      provider,
      ...(explicitPath ? { binaryPath: explicitPath } : {}),
    });
  }
  const configuredPath =
    binaryPath === undefined ? runtimeProviderBinaryPath(provider) : binaryPath?.trim();
  if (configuredPath) {
    return invoke("harness_resolve_configured", {
      provider,
      binaryPath: configuredPath,
    });
  }
  const command: Record<Exclude<ConfigurableBinaryProvider, "acp">, string> = {
    claude: "harness_resolve_claude",
    codex: "harness_resolve_codex",
    cursor: "harness_resolve_cursor",
    grok: "harness_resolve_grok",
    opencode: "harness_resolve_opencode",
    pi: "harness_resolve_pi",
    omp: "harness_resolve_omp",
    fx: "harness_resolve_fx",
    hermes: "harness_resolve_hermes",
    antigravity: "harness_resolve_antigravity",
  };
  return invoke(command[provider]);
}

export function resolveCursorBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("cursor", binaryPath);
}

export function resolveCodexBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("codex", binaryPath);
}

export function resolveOpenCodeBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("opencode", binaryPath);
}

export function resolveClaudeBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("claude", binaryPath);
}

export function resolvePiBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("pi", binaryPath);
}

export function resolveOmpBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("omp", binaryPath);
}

export function resolveFxBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("fx", binaryPath);
}

export function resolveGrokBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("grok", binaryPath);
}

export function resolveHermesBinary(binaryPath?: string | null): Promise<{ path: string }> {
  return resolveHarnessBinary("hermes", binaryPath);
}

export function resolveAntigravityBinary(binaryPath?: string | null): Promise<{
  path: string;
  args: string[];
  /** Absent means ACP: older hosts never reported it. */
  transport?: AntigravityTransport;
}> {
  return resolveHarnessBinary("antigravity", binaryPath) as Promise<{
    path: string;
    args: string[];
    transport?: AntigravityTransport;
  }>;
}

export type HarnessHttpInput = {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Native authority provenance; URLs never select a different app session. */
  sessionId?: string;
  authorityEnvironmentId?: string;
  authorityGeneration?: number;
  nativeSessionCapability?: import("./controlTurn").NativeSessionCapability;
  nativeOwnedService?: import("../providers/opencode/opencodeService").NativeOwnedOpenCode;
};
export type HostHarnessHttpSource = Readonly<{
  baseUrl: string;
  directory: string;
  providerSessionId?: string;
}>;

/** Capture one in-process Host dispatcher and target demand. Actual origin and
 * session provenance are checked by the backend's private authority on effect. */
export function captureHostHarnessHttp(
  hostRun: HostRunHandle,
  httpSource: HostHarnessHttpSource,
): (input: HarnessHttpInput) => Promise<{ status: number; body: string }> {
  const originalBackend = backend;
  if (!originalBackend || !isOpaqueHostCapability(hostRun))
    throw new Error("An original Host backend and opaque run are required");
  const originalInvoke = originalBackend.invoke.bind(originalBackend);
  const source = Object.freeze({ ...httpSource });
  let binding: Promise<HostRunBinding>;
  try {
    // The Host captures its actual original origin synchronously on entry,
    // before authority checks may await. Requests never select a latest URL.
    binding = Promise.resolve(
      originalInvoke<unknown>("harness_bind_http_host_run", {
        hostRun,
        httpSource: source,
      }),
    ).then((value) => {
      if (!isOpaqueHostCapability(value)) throw new Error("Host HTTP binding is unconfirmed");
      return value as HostRunBinding;
    });
  } catch (error) {
    binding = Promise.reject(error);
  }
  void binding.catch(() => {});
  return (input) => {
    const originalInput = { ...input, ...(input.headers ? { headers: { ...input.headers } } : {}) };
    const work = captureNativeOutputWork({ additionalInput: true });
    try {
      return trackNativeOutputWork(
        binding.then((originalBinding) =>
          originalInvoke<{ status: number; body: string }>("harness_http_host_run", {
            ...originalInput,
            hostRun,
            binding: originalBinding,
            httpSource: source,
          }),
        ),
        work,
      );
    } catch (error) {
      work?.fail("child-http-rejected");
      throw error;
    }
  };
}

export function harnessHttp(input: HarnessHttpInput): Promise<{ status: number; body: string }> {
  const work = captureNativeOutputWork({ additionalInput: true });
  try {
    return trackNativeOutputWork(
      invoke<{ status: number; body: string }>("harness_http", input),
      work,
    );
  } catch (error) {
    work?.fail("child-http-rejected");
    throw error;
  }
}

export function openHarnessSse(
  sessionId: string,
  url: string,
  headers?: Record<string, string>,
  authority?: NativeAuthorityScope,
  logicalSessionId?: string,
  capability?: import("./controlTurn").NativeSessionCapability,
  ownedService?: import("../providers/opencode/opencodeService").NativeOwnedOpenCode,
): Promise<void> {
  ownedSse.add(sessionId);
  return invoke("harness_sse_open", {
    sessionId,
    url,
    headers,
    ...nativeAuthorityArgs(authority),
    ...(logicalSessionId === undefined ? {} : { logicalSessionId }),
    ...(capability === undefined ? {} : { nativeSessionCapability: capability }),
    ...(ownedService === undefined ? {} : { nativeOwnedService: ownedService }),
  });
}

export function closeHarnessSse(sessionId: string): Promise<void> {
  unwatchSse(sessionId);
  return invoke("harness_sse_close", { sessionId });
}

export type HarnessBinaryInspection = {
  path: string;
  version?: string;
  error?: string;
};

export function inspectHarnessBinary(
  provider: ConfigurableBinaryProvider,
  binaryPath?: string | null,
): Promise<HarnessBinaryInspection> {
  if (!backend) {
    return hostCommand<HarnessBinaryInspection>("binary.inspect", {
      provider,
      ...(binaryPath === undefined
        ? {}
        : binaryPath?.trim()
          ? { binaryPath: binaryPath.trim() }
          : {}),
    });
  }
  return resolveHarnessBinary(provider, binaryPath).then(async (resolved) => {
    if (provider === "antigravity") {
      return {
        path: resolved.path,
        version: resolved.transport === "stream-json" ? "agy CLI (stream-json)" : "ACP server",
      };
    }
    try {
      const version = (
        await execChild(resolved.path, ["--version"], undefined, provider, binaryPath, "management")
      ).trim();
      return /\d+\.\d+\.\d+/.test(version)
        ? { path: resolved.path, version }
        : { path: resolved.path, error: "CLI returned no valid version." };
    } catch (error) {
      return {
        path: resolved.path,
        error: errorText(error),
      };
    }
  });
}

/** Updates the CLI installation Bycoda uses. */
export async function updateHarnessCli(
  provider: ConfigurableBinaryProvider,
  targetVersion?: string,
): Promise<string | undefined> {
  const result = await hostCommand<{ detail?: string }>("update.run", {
    provider,
    ...(targetVersion ? { targetVersion } : {}),
  });
  return result?.detail;
}

/** Stops the running self-update of this provider's binary. False when no updater is running. */
export async function cancelHarnessUpdate(provider: ConfigurableBinaryProvider): Promise<boolean> {
  return hostCommand<boolean>("update.cancel", { provider });
}

/** Capture cleanup permission while the exact fresh utility child still exists.
 * Execute only after caller has physically retired that original child. */
export async function prepareUtilitySessionCleanup(
  _handle: ChildProcessHandle,
  command: string,
  args: string[],
  cwd: string,
  binaryProvider: ConfigurableBinaryProvider,
): Promise<() => Promise<string>> {
  const binaryPath = runtimeProviderBinaryPath(binaryProvider);
  return () => execChild(command, args, cwd, binaryProvider, binaryPath, "utility");
}

export function execChild(
  command: string,
  args: string[],
  cwd?: string,
  binaryProvider?: ConfigurableBinaryProvider,
  binaryPathOverride?: string | null,
  _purpose?: "management" | "utility",
  accountId?: string,
): Promise<string> {
  const binaryPath =
    binaryPathOverride === undefined && binaryProvider
      ? runtimeProviderBinaryPath(binaryProvider)
      : binaryPathOverride;
  const work = captureNativeOutputWork();
  const request = Object.freeze({
    command,
    args: Object.freeze([...args]),
    cwd,
    binaryProvider,
    binaryPath,
    ...(accountId ? { accountId } : {}),
  });
  let actual: Promise<string>;
  try {
    actual = trackNativeOutputWork(invoke<string>("harness_exec", request), work);
  } catch (error) {
    work?.fail("cli-probe-invoke-threw");
    throw error;
  }
  // Read-only probe deadline only. Native/Host keeps the original physical job
  // until its output and process settle; updates use their separate actual path.
  return observeProviderOperation(actual, 20_000, "CLI probe");
}
