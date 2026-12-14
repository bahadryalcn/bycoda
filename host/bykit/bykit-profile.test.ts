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
  const nativeHarnesses = ["claude", "antigravity", "gemini", "codex", "opencode"] as const;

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
      expect(hint.length).toBeLessThanOrEqual(220);
      expect(hint).toContain("Bykit MCP if present");
      expect(hint).toContain("bykit_*");
      expect(hint).toContain("bykit_batch");
      expect(hint).not.toContain("even for one lookup");
      expect(hint).toContain("bykit run -- <test/build>");
      expect(hint).toContain("map");
      expect(hint).toContain("symbol, refs");
      expect(hint).toContain("json, sql");
      expect(hint).toContain("page/shot");
      expect(hint).toContain("bykit <cmd> --help");
      expect(hint).not.toContain("Never write files");
      expect(hint).not.toContain("3+ files");
      expect(hint).not.toContain("heredocs");
      expect(hint).not.toContain("bykit page");
      expect(hint).not.toContain("bykit shot");
    }
  });

  it("omits shell-edit guidance for native-file-tool harnesses and warns only on Windows", () => {
    for (const harness of nativeHarnesses) {
      const winOwner = formatBykitHint({ platform: "win32", role: "owner", harness });
      const unixOwner = formatBykitHint({
        platform: "darwin",
        role: "owner",
        harness,
        nativeTools: { rg: true },
      });
      const winChild = formatBykitHint({ platform: "win32", role: "child", harness });
      const unixChild = formatBykitHint({
        platform: "linux",
        role: "child",
        harness,
        nativeTools: { rg: true },
      });

      expect(winOwner).toContain("CRLF/LF & UTF-8");
      expect(winOwner).toContain("Bykit MCP if present");
      expect(winOwner).toContain("bykit_batch");
      expect(winOwner).toContain("page/shot");
      expect(unixOwner).toContain("Bykit MCP if present");
      expect(unixOwner).toContain("bykit_batch");
      expect(unixOwner).toContain("page/shot");
      expect(winChild).toContain("CRLF/LF & UTF-8");
      expect(unixOwner).not.toContain("CRLF/LF");
      expect(unixChild).not.toContain("CRLF/LF");
      expect(unixOwner.length).toBeLessThanOrEqual(195);
      expect(unixChild.length).toBeLessThanOrEqual(115);

      for (const hint of [winOwner, unixOwner, winChild, unixChild]) {
        expect(hint).toContain("bykit run -- <test/build>");
        expect(hint).toContain("map");
        expect(hint).toContain("symbol, refs");
        expect(hint).toContain("json, sql");
        expect(hint).not.toContain("Never write files");
        expect(hint).not.toContain("3+ files");
        expect(hint).not.toContain("bykit edit");
        expect(hint).not.toContain("edit (stdin");
      }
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

    expect(win).toContain("map, find");
    expect(macWithRg).toBe(linuxWithRg);
    expect(macNoRg).toBe(linuxNoRg);
    expect(macWithRg).not.toBe(win);
    expect(macWithRg).not.toContain("map, find,");
    expect(macNoRg).toContain("map, find,");

    for (const hint of [win, macWithRg, macNoRg, linuxWithRg, linuxNoRg]) {
      expect(hint.length).toBeLessThanOrEqual(185);
      expect(hint).toContain("bykit run -- <test/build>");
      expect(hint).toContain("edit (stdin");
      expect(hint).not.toContain("Never write files");
      expect(hint).not.toContain("3+ files");
      expect(hint).not.toContain("heredocs");
      expect(hint).not.toContain("bykit page");
      expect(hint).not.toContain("bykit shot");
      expect(hint).not.toMatch(/\b(page|shot)\b/);
    }
  });

  it("routes single lookups to bykit_* and 2+ lookups to bykit_batch for owners and coding children", () => {
    for (const harness of [undefined, "pi", ...nativeHarnesses]) {
      for (const role of ["owner", "child"] as const) {
        const hint = formatBykitHint({ platform: "darwin", role, harness });
        expect(hint).toContain("MCP");
        expect(hint).toContain("bykit_*");
        expect(hint).toContain("bykit_batch");
        expect(hint).not.toMatch(/even for one lookup/i);
        if (role === "owner") {
          expect(hint).toContain("bykit_* for 1 lookup, bykit_batch for 2+ independent.");
        } else {
          expect(hint).toContain("If MCP: bykit_* (1), bykit_batch (2+ independent).");
        }
      }
    }
  });

  it("never exceeds tightened role budgets across all platforms, harnesses and rg states", () => {
    for (const platform of platforms) {
      for (const rg of [true, false]) {
        for (const harness of [undefined, "pi", ...nativeHarnesses]) {
          expect(
            formatBykitHint({ platform, role: "owner", nativeTools: { rg }, harness }).length,
          ).toBeLessThanOrEqual(220);
          expect(
            formatBykitHint({ platform, role: "child", nativeTools: { rg }, harness }).length,
          ).toBeLessThanOrEqual(185);
        }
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
