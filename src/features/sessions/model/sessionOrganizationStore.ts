import {
  cachePrefix,
  nativeLayout,
  readOrganization,
  saveOrganization,
} from "./sessionOrganizationCache";
import type { SessionFolder } from "./sessionFolders";
import type { SessionOrder } from "./sessionOrder";
import { normalizeProjectPath } from "../../projects/public/recents";

// Legacy desktop keys remain readable for handover and standalone browser fixtures.
const FOLDERS = "bycoda.sessionFolders";
const ORDER = "bycoda.sessionOrder";
type RecordValue = Record<string, unknown>;
export type SessionOrganizationState = { folders: RecordValue; order: RecordValue };
export type SessionOrganizationGesture = {
  /** Stable identity of the user gesture, retained while its outcome is unknown. */
  id: string;
  /** Immutable, serializable user intent retained before the first attempt. */
  descriptor: unknown;
  /** Recompute only after a proven conflict, using the newly read state. */
  apply: (state: SessionOrganizationState) => SessionOrganizationState;
};
export type SessionOrganizationResult =
  | { state: "applied"; value: SessionOrganizationState; previous?: SessionOrganizationState }
  | { state: "applied-unavailable"; operationId: string }
  | { state: "conflict" }
  | { state: "unknown"; operationId: string };
type Outcome = {
  applied: boolean;
  revision: number;
  compacted: boolean;
  entries: Array<{ key: string; version: number; value?: unknown }>;
};
type GestureLedger = {
  id: string;
  descriptor: unknown;
  attempt: number;
  state: "pending" | "applied" | "rejected";
};

// The store owns `cached`; readers receive copies, so publishing needs no clone.
let cached: SessionOrganizationState | undefined;
const runningGestures = new Map<string, Promise<SessionOrganizationResult>>();

function parse(raw: unknown): RecordValue {
  if (typeof raw !== "string")
    throw new Error("Invalid session organization data; recovery is required.");
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid session organization data; recovery is required.");
  return value as RecordValue;
}

/** Takes ownership of `value`; callers must not keep a mutable reference. */
function publish(value: SessionOrganizationState): SessionOrganizationState {
  cached = value;
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("bycoda:session-organization-change"));
  return value;
}

export function cachedSessionOrganization(): SessionOrganizationState | undefined {
  return cached && structuredClone(cached);
}

export function subscribeSessionOrganization(
  onChange: () => void,
  onError: (error: unknown) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("bycoda:session-organization-change", onChange);
  void hydrateSessionOrganization().catch(onError);
  return () => window.removeEventListener("bycoda:session-organization-change", onChange);
}

/** Device-side callers have no durable command ledger. Receipts live on the project Host. */
export async function listSessionOrganizationGestures(): Promise<GestureLedger[]> {
  return [];
}

export async function unresolvedSessionOrganizationGestures(): Promise<
  Array<{ id: string; operationId: string }>
> {
  return [];
}

/** Reads the stored folders and order. Invalid data blocks edits until it is repaired. */
export async function hydrateSessionOrganization(): Promise<SessionOrganizationState> {
  const folders = parse(localStorage.getItem(FOLDERS) ?? "{}");
  const order = parse(localStorage.getItem(ORDER) ?? "{}");
  if (nativeLayout()) {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(cachePrefix)) continue;
      const path = key.slice(cachePrefix.length);
      const layout = readOrganization(path);
      if (!layout) continue;
      folders[path] = layout.folders;
      order[path] = layout.order;
    }
  }
  return structuredClone(publish({ folders, order }));
}

/** The transport checks the scoped Host receipt inline. There is no unscoped lookup. */
export async function reconcileSessionOrganizationReceipt(
  _operationId: string,
): Promise<Outcome | null> {
  return null;
}

/** The callback expresses the gesture, never an already computed replacement snapshot. */
export function mutateSessionOrganization(
  gesture: SessionOrganizationGesture,
): Promise<SessionOrganizationResult> {
  const running = runningGestures.get(gesture.id);
  if (running) return running;
  const result = mutateOnce(gesture);
  runningGestures.set(gesture.id, result);
  void result
    .finally(() => {
      runningGestures.delete(gesture.id);
    })
    .catch(() => undefined);
  return result;
}

async function mutateOnce(gesture: SessionOrganizationGesture): Promise<SessionOrganizationResult> {
  const current = await hydrateSessionOrganization();
  const next = gesture.apply(current);
  const descriptor = gesture.descriptor as { cwd: string; kind: string };
  if (nativeLayout(descriptor?.cwd)) {
    const key = normalizeProjectPath(descriptor.cwd);
    if (descriptor.kind === "rebase") return { state: "applied", value: next };
    const project = (state: SessionOrganizationState) => ({
      folders: (state.folders[key] ?? []) as SessionFolder[],
      order: (state.order[key] ?? {}) as SessionOrder,
    });
    await saveOrganization(descriptor.cwd, project(current), project(next), gesture.id);
    return { state: "applied", value: await hydrateSessionOrganization(), previous: current };
  }
  localStorage.setItem(FOLDERS, JSON.stringify(next.folders));
  localStorage.setItem(ORDER, JSON.stringify(next.order));
  publish(structuredClone(next));
  return { state: "applied", value: next };
}
