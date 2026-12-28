import { beforeEach, describe, expect, it } from "vitest";
import {
  SESSION_APPEARANCE_KEY,
  loadAllSessionAppearances,
  loadSessionAppearance,
  parseSessionAppearanceKey,
  saveSessionAppearance,
  sessionAppearanceKey,
} from "./sessionAppearance";

function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    },
    configurable: true,
  });
}

describe("sessionAppearance", () => {
  beforeEach(mockLocalStorage);

  it("keeps local and host-qualified session appearance keys distinct and reversible", () => {
    const localKey = sessionAppearanceKey("sess-1");
    const hostAKey = sessionAppearanceKey("sess-1", "env:a");
    const hostBKey = sessionAppearanceKey("sess-1", "env-b");
    expect(localKey).toBe("session:sess-1");
    expect(hostAKey).not.toBe(localKey);
    expect(hostAKey).not.toBe(hostBKey);
    expect(parseSessionAppearanceKey(localKey)).toEqual({ sessionId: "sess-1" });
    expect(parseSessionAppearanceKey(hostAKey)).toEqual({
      hostEnvironmentId: "env:a",
      sessionId: "sess-1",
    });
    expect(parseSessionAppearanceKey(hostBKey)).toEqual({
      hostEnvironmentId: "env-b",
      sessionId: "sess-1",
    });
  });

  it("stores and reads appearances independently per owning Host", () => {
    saveSessionAppearance("s1", { color: 2, tag: "work", icon: "fox" });
    saveSessionAppearance("s1", { color: "#112233", tag: "personal" }, "env-remote");
    expect(loadSessionAppearance("s1")).toEqual({ color: 2, tag: "work", icon: "fox" });
    expect(loadSessionAppearance("s1", "env-remote")).toEqual({
      color: "#112233",
      tag: "personal",
    });
    expect(loadAllSessionAppearances()).toEqual({
      "session:s1": { color: 2, tag: "work", icon: "fox" },
      "session@env-remote:s1": { color: "#112233", tag: "personal" },
    });
  });

  it("returns undefined from loadAllSessionAppearances when storage is corrupt", () => {
    localStorage.setItem(SESSION_APPEARANCE_KEY, "{ broken");
    expect(loadAllSessionAppearances()).toBeUndefined();
  });
});
