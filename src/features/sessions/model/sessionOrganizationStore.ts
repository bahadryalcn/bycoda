// Folders and order of the sidebar, kept in this window's localStorage. Pins live on the Host.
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

/** Folders and order are not recorded as retained gestures any more. */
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
  return structuredClone(
    publish({
      folders: parse(localStorage.getItem(FOLDERS) ?? "{}"),
      order: parse(localStorage.getItem(ORDER) ?? "{}"),
    }),
  );
}

/** There are no effect receipts any more: a gesture settles in the call that made it. */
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
  localStorage.setItem(FOLDERS, JSON.stringify(next.folders));
  localStorage.setItem(ORDER, JSON.stringify(next.order));
  publish(structuredClone(next));
  return { state: "applied", value: next };
}
