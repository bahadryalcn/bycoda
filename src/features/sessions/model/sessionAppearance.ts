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

const LOCAL_PREFIX = "session:";
const HOST_PREFIX = "session@";

/** A saved conversation ID stays stable when the project folder moves. Sessions owned by another
 * Host are qualified by that Host's environment id so two Hosts' session ids never collide. */
export function sessionAppearanceKey(id: string, hostEnvironmentId?: string): string {
  return hostEnvironmentId
    ? `${HOST_PREFIX}${encodeURIComponent(hostEnvironmentId)}:${id}`
    : `${LOCAL_PREFIX}${id}`;
}

export function parseSessionAppearanceKey(
  key: string,
): { sessionId: string; hostEnvironmentId?: string } | undefined {
  if (key.startsWith(LOCAL_PREFIX)) {
    const sessionId = key.slice(LOCAL_PREFIX.length);
    return sessionId ? { sessionId } : undefined;
  }
  if (key.startsWith(HOST_PREFIX)) {
    const rest = key.slice(HOST_PREFIX.length);
    const split = rest.indexOf(":");
    if (split <= 0) return undefined;
    try {
      const hostEnvironmentId = decodeURIComponent(rest.slice(0, split));
      const sessionId = rest.slice(split + 1);
      return hostEnvironmentId && sessionId ? { hostEnvironmentId, sessionId } : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function loadSessionAppearance(
  id: string,
  hostEnvironmentId?: string,
): SessionAppearance | undefined {
  return snapshot.getSnapshot()[sessionAppearanceKey(id, hostEnvironmentId)];
}

/** Every stored session appearance entry, or `undefined` when storage is unreadable. */
export function loadAllSessionAppearances():
  | Readonly<Record<string, SessionAppearance>>
  | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export const subscribeSessionAppearance = snapshot.subscribe;

export function saveSessionAppearance(
  id: string,
  appearance: SessionAppearance,
  hostEnvironmentId?: string,
): void {
  const key = sessionAppearanceKey(id, hostEnvironmentId);
  const next = { ...read() };
  const value = Object.fromEntries(
    Object.entries(appearance).filter(([, field]) => field !== undefined),
  );
  if (Object.keys(value).length) next[key] = value;
  else delete next[key];
  localStorage.setItem(SESSION_APPEARANCE_KEY, JSON.stringify(next));
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED));
}

export function sessionAppearanceColor(value: unknown) {
  return typeof value === "string" && isHexColor(value) ? value : undefined;
}
