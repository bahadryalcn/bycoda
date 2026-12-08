import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROBED_NATIVE_TOOLS,
  bykitPlatformProfile,
  detectNativeTools,
  formatBykitHint,
  resetNativeToolsCache,
} from "./bykit-profile";

beforeEach(() => {
  resetNativeToolsCache();
  vi.useRealTimers();
});

describe("bykitPlatformProfile", () => {
  it("maps Node platforms to windows, macos, or linux", () => {
    expect(bykitPlatformProfile("win32")).toBe("windows");
    expect(bykitPlatformProfile("darwin")).toBe("macos");
    expect(bykitPlatformProfile("linux")).toBe("linux");
    expect(bykitPlatformProfile("freebsd")).toBe("linux");
  });
});

describe("formatBykitHint", () => {
  const platforms: NodeJS.Platform[] = ["win32", "darwin", "linux"];

  it("formats compact owner hints per OS and adapts to missing rg on Unix", () => {
    const win = formatBykitHint({ platform: "win32", role: "owner" });
    const macWithRg = formatBykitHint({
      platform: "darwin",
      role: "owner",
      nativeTools: { rg: true },
    });
    const macNoRg = formatBykitHint({
      platform: "darwin",
      role: "owner",
      nativeTools: { rg: false },
    });
    const linuxWithRg = formatBykitHint({
      platform: "linux",
      role: "owner",
      nativeTools: { rg: true },
    });
    const linuxNoRg = formatBykitHint({
      platform: "linux",
      role: "owner",
      nativeTools: { rg: false },
    });

    expect(win).toContain("CRLF/LF & UTF-8");
    expect(win).toContain("map, find");
    expect(win).toContain("http");
    expect(macWithRg).toBe(linuxWithRg);
    expect(macNoRg).toBe(linuxNoRg);
    expect(macWithRg).not.toBe(win);
    expect(macWithRg).not.toContain("map, find,");
    expect(macNoRg).toContain("map, find,");

    for (const hint of [win, macWithRg, macNoRg, linuxWithRg, linuxNoRg]) {
      expect(hint.length).toBeLessThanOrEqual(320);
      expect(hint).toContain("Never write files via python/node/shell scripts");
      expect(hint).toContain("Native edits for 1-2 small files");
      expect(hint).toContain("bykit edit via stdin");
      expect(hint).toContain("bykit <cmd> --help");
      expect(hint).not.toContain("heredocs");
      expect(hint).not.toContain("bykit page");
      expect(hint).not.toContain("bykit shot");
      expect(hint).not.toMatch(/\b(page|shot)\b/);
    }
  });

  it("formats compact child hints per OS and adapts to missing rg on Unix", () => {
    const win = formatBykitHint({ platform: "win32", role: "child" });
    const macWithRg = formatBykitHint({
      platform: "darwin",
      role: "child",
      nativeTools: { rg: true },
    });
    const macNoRg = formatBykitHint({
      platform: "darwin",
      role: "child",
      nativeTools: { rg: false },
    });
    const linuxWithRg = formatBykitHint({
      platform: "linux",
      role: "child",
      nativeTools: { rg: true },
    });
    const linuxNoRg = formatBykitHint({
      platform: "linux",
      role: "child",
      nativeTools: { rg: false },
    });

    expect(win).toContain("find, map");
    expect(macWithRg).toBe(linuxWithRg);
    expect(macNoRg).toBe(linuxNoRg);
    expect(macWithRg).not.toBe(win);
    expect(macWithRg).not.toContain("map, find,");
    expect(macNoRg).toContain("map, find,");

    for (const hint of [win, macWithRg, macNoRg, linuxWithRg, linuxNoRg]) {
      expect(hint.length).toBeLessThanOrEqual(220);
      expect(hint).toContain("Never write files via python/node/shell scripts");
      expect(hint).toContain("Native edits for 1-2 small files");
      expect(hint).toContain("bykit edit (stdin)");
      expect(hint).not.toContain("heredocs");
      expect(hint).not.toContain("bykit page");
      expect(hint).not.toContain("bykit shot");
      expect(hint).not.toMatch(/\b(page|shot)\b/);
    }
  });

  it("never exceeds role budgets across all platforms and rg states", () => {
    for (const platform of platforms) {
      for (const rg of [true, false]) {
        expect(
          formatBykitHint({ platform, role: "owner", nativeTools: { rg } }).length,
        ).toBeLessThanOrEqual(320);
        expect(
          formatBykitHint({ platform, role: "child", nativeTools: { rg } }).length,
        ).toBeLessThanOrEqual(220);
      }
    }
  });
});

describe("detectNativeTools", () => {
  it("probes all native tools and caches the result for a minute", async () => {
    const lookup = vi.fn(async (command: string) =>
      command === "rg" || command === "sqlite3" ? `/usr/bin/${command}` : undefined,
    );
    let now = 5_000;

    const first = await detectNativeTools(lookup, () => now);
    expect(first).toEqual({ rg: true, jq: false, sqlite3: true });
    expect(lookup).toHaveBeenCalledTimes(PROBED_NATIVE_TOOLS.length);

    now += 30_000;
    const second = await detectNativeTools(lookup, () => now);
    expect(second).toEqual({ rg: true, jq: false, sqlite3: true });
    expect(lookup).toHaveBeenCalledTimes(PROBED_NATIVE_TOOLS.length);

    now += 40_000;
    await detectNativeTools(lookup, () => now);
    expect(lookup).toHaveBeenCalledTimes(PROBED_NATIVE_TOOLS.length * 2);
  });

  it("treats rejected lookups as absent without throwing", async () => {
    const tools = await detectNativeTools(async (command) => {
      if (command === "jq") throw new Error("permission denied");
      return command === "rg" ? "/usr/bin/rg" : undefined;
    });
    expect(tools).toEqual({ rg: true, jq: false, sqlite3: false });
  });

  it("treats hung lookups as absent after the deadline", async () => {
    vi.useFakeTimers();
    const pending = detectNativeTools((command) =>
      command === "rg" ? Promise.resolve("/usr/bin/rg") : new Promise(() => {}),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await pending).toEqual({ rg: true, jq: false, sqlite3: false });
  });
});
