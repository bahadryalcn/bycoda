import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROBED_NATIVE_TOOLS,
  bykitPlatformProfile,
  detectNativeTools,
  formatBykitHint,
  nativeSearchHint,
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

describe("nativeSearchHint", () => {
  it("covers Windows Antigravity without mentioning Bykit or changing other providers", async () => {
    const lookup = vi.fn(async () => undefined);
    expect(await nativeSearchHint("codex", "win32", lookup)).toBe("");
    expect(await nativeSearchHint("antigravity", "linux", lookup)).toBe("");
    expect(lookup).not.toHaveBeenCalled();
    const hint = await nativeSearchHint("antigravity", "win32", lookup);
    expect(hint).toContain("Select-String");
    expect(hint).not.toMatch(/bykit/i);
    resetNativeToolsCache();
    expect(await nativeSearchHint("antigravity", "win32", async () => "rg.exe")).toBe("");
  });
});

describe("formatBykitHint", () => {
  const platforms: NodeJS.Platform[] = ["win32", "darwin", "linux"];
  const nativeHarnesses = ["claude", "antigravity", "gemini", "codex", "opencode"] as const;

  it("says that bykit replaces the shell's own readers, whatever text the binary ships", () => {
    // Real Opus runs read files with cat and grep while the text only listed the commands.
    const live = {
      owner: "Join steps. For cat/grep/Get-Content:\nbykit find 'A|B' D\nbykit json F",
      child: "bykit find 'A|B' D\nbykit json F",
    };
    for (const role of ["owner", "child"] as const) {
      const hint = formatBykitHint({ role, harness: "claude", platform: "win32" }, live);
      expect(hint).toMatch(/^Read and search files with bykit, never cat\/[^\n]*grep[^\n]*:\n/);
      expect(hint).toContain("\nFiles: bykit read F G:10-80 H\nbykit json F");
      expect(hint.match(/bykit find/g)).toHaveLength(1);
      expect(hint).not.toContain("For cat/grep");
      expect(hint).toContain("bykit replace OLD NEW PATH --apply");
      expect(hint.length).toBeLessThanOrEqual(400);
    }
    // A binary that cannot print its commands may not read several files at once.
    expect(formatBykitHint({ harness: "claude" })).toMatch(/^Read and search files with bykit/);
    expect(formatBykitHint({ harness: "claude" })).not.toContain("bykit read F G");
  });

  it("gives providers a direct JSON query and a one-pass count before any tool lookup", () => {
    for (const harness of [undefined, "pi", ...nativeHarnesses]) {
      for (const platform of platforms) {
        for (const role of ["owner", "child"] as const) {
          const hint = formatBykitHint({ platform, role, harness });
          expect(hint).toContain("bykit json FILE [KEY.PATH]");
          expect(hint).not.toContain("bykit inspect");
          expect(hint).toContain("Line: bykit find NAME FILE");
          expect(hint).toContain("bykit find -c -e PAT -- PATH");
          expect(hint.indexOf("bykit json")).toBeLessThan(hint.indexOf("bykit find -c"));
          expect(hint).toContain("Skip discovery");
          expect(hint).toContain("bykit run -- CMD");
          expect(hint).not.toMatch(/bykit rg|bykit_batch|ToolSearch|--help|heredocs/);
          if (role === "owner") {
            expect(hint).toContain("Body: bykit read FILE -s NAME");
            expect(hint).toContain("Stop once answered");
          }
          expect(hint.includes("CRLF/LF")).toBe(platform === "win32");
          expect(hint.includes("edit (stdin")).toBe(!nativeHarnesses.some((h) => h === harness));
          for (const rg of [false, true])
            expect(formatBykitHint({ platform, role, harness, nativeTools: { rg } })).toBe(hint);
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
          ).toBeLessThanOrEqual(400);
          expect(
            formatBykitHint({ platform, role: "child", nativeTools: { rg }, harness }).length,
          ).toBeLessThanOrEqual(360);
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
