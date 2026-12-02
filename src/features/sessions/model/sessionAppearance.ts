import { createObservedSnapshot } from "../../../shared/lib/store";
import { subscribePreferenceChanges } from "../../../shared/lib/storedSetting";
import { isHexColor } from "../../../shared/lib/colorUtils";
import type { ModelRoutingScope } from "../../../shared/model/host-contracts/model-routing";
import type { RailBackground } from "../../workspace/public/tabGroups";

export const SESSION_APPEARANCE_KEY = "bycoda.sessionAppearance";
const CHANGED = "bycoda:session-appearance-changed";
export type SessionAppearance = {
  color?: number | string;
  tag?: ModelRoutingScope;
  icon?: string;
  logo?: string;
  background?: RailBackground;
};
const EMPTY: Readonly<Record<string, SessionAppearance>> = {};
let cachedRaw: string | null | undefined;
let cached: Readonly<Record<string, SessionAppearance>> = EMPTY;

function read() {
  const raw = localStorage.getItem(SESSION_APPEARANCE_KEY);
  if (raw === cachedRaw) return cached;
  const value: unknown = raw ? JSON.parse(raw) : EMPTY;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Session appearance storage is unreadable");
  cached = value as Record<string, SessionAppearance>;
  cachedRaw = raw;
  return cached;
}

const snapshot = createObservedSnapshot(
  () => {
    try {
      return read();
    } catch {
      return cached;
    }
  },
  (notify) => subscribePreferenceChanges([SESSION_APPEARANCE_KEY], CHANGED, notify),
);

/** A saved conversation ID stays stable when the project folder moves. */
export function sessionAppearanceKey(id: string): string {
  return `session:${id}`;
}

export function loadSessionAppearance(id: string): SessionAppearance | undefined {
  return snapshot.getSnapshot()[sessionAppearanceKey(id)];
}

export const subscribeSessionAppearance = snapshot.subscribe;

export function saveSessionAppearance(id: string, appearance: SessionAppearance): void {
  const key = sessionAppearanceKey(id);
  const next = { ...read() };
  const value = Object.fromEntries(
    Object.entries(appearance).filter(([, field]) => field !== undefined),
  );
  if (Object.keys(value).length) next[key] = value;
  else delete next[key];
  localStorage.setItem(SESSION_APPEARANCE_KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(CHANGED));
}

export function sessionAppearanceColor(value: unknown) {
  return typeof value === "string" && isHexColor(value) ? value : undefined;
}
