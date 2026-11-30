import type { AutoSettleSettings, SessionLifecycleView } from "./sessionLifecycle";

/**
 * The settled marks each Host last reported, kept on this desktop. A start, or a computer that
 * is off, then still draws its settled sessions on the shelf instead of pouring them into the
 * list as active rows until its Host answers. The Host stays the owner: the first answer
 * replaces these marks, and nothing here is ever sent back.
 */

const KEY = "bycoda.sessionLifecycleMarks";
/** The newest marks of one Host; older settled sessions fall back to the Host's own answer. */
const MAX_MARKS_PER_MACHINE = 2000;

export type StoredLifecycleMarks = {
  records: SessionLifecycleView[];
  autoSettle?: AutoSettleSettings;
};

type Store = Record<string, StoredLifecycleMarks>;

function readStore(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

function isSettledRecord(value: unknown): value is SessionLifecycleView {
  if (!value || typeof value !== "object") return false;
  const view = value as Partial<SessionLifecycleView>;
  return typeof view.sessionId === "string" && view.sessionId !== "" && view.state === "settled";
}

const reported = new Set<string>();

/** This Host answered its list in this run, so its marks are its own and not the stored ones. */
export function markLifecycleReported(machineId: string): void {
  reported.add(machineId);
}

/** Stored marks may draw the shelf, but nothing is archived or deleted because of them. */
export const lifecycleReported = (machineId: string): boolean => reported.has(machineId);

/** Forgets which Hosts answered, as at a fresh start. Tests only. */
export const resetLifecycleReported = (): void => reported.clear();

/** What this Host last reported, or undefined when it was never read on this desktop. */
export function readLifecycleMarks(machineId: string): StoredLifecycleMarks | undefined {
  const entry = readStore()[machineId];
  if (!entry || !Array.isArray(entry.records)) return undefined;
  const autoSettle = entry.autoSettle;
  return {
    records: entry.records.filter(isSettledRecord).map((view) => ({
      ...view,
      participants: Array.isArray(view.participants) ? view.participants : [],
    })),
    ...(autoSettle && typeof autoSettle.afterDays === "number" ? { autoSettle } : {}),
  };
}

/** Keeps the settled marks of one Host, newest first, writing only when they changed. */
export function saveLifecycleMarks(
  machineId: string,
  views: Iterable<SessionLifecycleView>,
  autoSettle?: AutoSettleSettings,
): void {
  const records = [...views]
    .filter((view) => view.state === "settled")
    .sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0))
    .slice(0, MAX_MARKS_PER_MACHINE);
  try {
    const store = readStore();
    const next: StoredLifecycleMarks = { records, ...(autoSettle ? { autoSettle } : {}) };
    if (JSON.stringify(store[machineId]) === JSON.stringify(next)) return;
    store[machineId] = next;
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    // private mode / quota: the marks last for this run only
  }
}
