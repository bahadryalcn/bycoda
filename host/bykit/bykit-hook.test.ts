import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { resetBykitCache, saveBykitEnabled } from "./bykit-hint";
import {
  formatBykitHookCommand,
  parseBykitVersionOutput,
  resolveBykitHookCommand,
} from "./bykit-hook";

const cleanups: (() => Promise<void>)[] = [];

function createStore() {
  const dir = mkdtempSync(join(tmpdir(), "bykit-hook-"));
  const host = new HostStore(join(dir, "host.db"));
  cleanups.push(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return host;
}

beforeEach(() => {
  resetBykitCache();
  vi.useRealTimers();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("parseBykitVersionOutput", () => {
  it("extracts semver from bykit --version output", () => {
    expect(parseBykitVersionOutput("bykit 0.4.8\n")).toBe("0.4.8");
    expect(parseBykitVersionOutput("bykit 0.4.30-preview.46\n")).toBe("0.4.30-preview.46");
    expect(parseBykitVersionOutput("bykit.exe 1.2.3 (abc)")).toBe("1.2.3");
    expect(parseBykitVersionOutput("unknown")).toBeUndefined();
  });
});

describe("formatBykitHookCommand", () => {
  it("quotes Windows paths with spaces using forward slashes", () => {
    expect(
      formatBykitHookCommand(
        "C:\\Users\\Alice Smith\\AppData\\Bycoda\\bin\\bykit.exe",
        "claude",
        "win32",
      ),
    ).toBe('"C:/Users/Alice Smith/AppData/Bycoda/bin/bykit.exe" hook claude');
  });

  it("single-quotes POSIX paths and escapes embedded single quotes", () => {
    expect(formatBykitHookCommand("/Applications/Bycoda App/bin/bykit", "claude", "darwin")).toBe(
      "'/Applications/Bycoda App/bin/bykit' hook claude",
    );
    expect(formatBykitHookCommand("/Users/O'Brien/bin/bykit", "claude", "linux")).toBe(
      "'/Users/O'\\''Brien/bin/bykit' hook claude",
    );
  });

  it("rejects empty paths, control chars, and unsafe Windows shell expansion chars", () => {
    expect(formatBykitHookCommand("", "claude", "linux")).toBeUndefined();
    expect(formatBykitHookCommand("/bin/bykit\nrm -rf /", "claude", "linux")).toBeUndefined();
    expect(formatBykitHookCommand('C:\\bad"path\\bykit.exe', "claude", "win32")).toBeUndefined();
    expect(formatBykitHookCommand("C:\\bad$path\\bykit.exe", "claude", "win32")).toBeUndefined();
    expect(formatBykitHookCommand("C:\\bad`path\\bykit.exe", "claude", "win32")).toBeUndefined();
  });
});

describe("resolveBykitHookCommand", () => {
  it("leaves an active complete managed hook to its own Claude profile", async () => {
    const host = createStore();
    const dir = mkdtempSync(join(tmpdir(), "claude-hooks-"));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const options = {
      platform: "win32" as const,
      bundledPath: () => "C:/bin/bykit.exe",
      bundledVersion: () => "0.4.29",
      claudeConfigDir: dir,
    };
    const settings = join(dir, "settings.json");
    const write = (matcher: string, command: string) =>
      writeFileSync(
        settings,
        JSON.stringify({
          hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command }] }] },
        }),
      );
    write("Bash|PowerShell|Grep", "C:/bin/bykit.exe hook claude --self");
    expect(await resolveBykitHookCommand(host, "claude", options)).toBeUndefined();
    expect(
      await resolveBykitHookCommand(host, "claude", {
        ...options,
        claudeConfigDir: join(dir, "other"),
      }),
    ).toContain("hook claude");
    write("Bash|PowerShell|Grep", "bykit hook claude");
    expect(await resolveBykitHookCommand(host, "claude", options)).toBeUndefined();
    write("Bash|PowerShell|Grep", "C:/unknown/bykit.exe hook claude --self");
    expect(await resolveBykitHookCommand(host, "claude", options)).toContain("hook claude");
    // A standalone install and the verified Host install need not be the same binary.
    const standalone = join(dir, "other installation", "bykit.exe");
    mkdirSync(join(dir, "other installation"));
    writeFileSync(standalone, "never run while checking hook ownership");
    const standaloneCommand = `"${standalone.replaceAll("\\", "/")}" hook claude --self`;
    write("Bash|PowerShell|Grep", standaloneCommand);
    const before = readFileSync(settings);
    expect(await resolveBykitHookCommand(host, "claude", options)).toBeUndefined();
    expect(readFileSync(settings)).toEqual(before);
    write("Bash|PowerShell|Grep", standaloneCommand + " && echo custom");
    expect(await resolveBykitHookCommand(host, "claude", options)).toContain("hook claude");
    const cwd = join(dir, "project");
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    writeFileSync(
      join(cwd, ".claude", "settings.local.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash|PowerShell|Grep",
              hooks: [{ type: "command", command: "bykit hook claude" }],
            },
          ],
        },
      }),
    );
    expect(await resolveBykitHookCommand(host, "claude", { ...options, cwd })).toBeUndefined();
    expect(await resolveBykitHookCommand(host, "claude", { ...options, cwd: dir })).toContain(
      "hook claude",
    );
    writeFileSync(settings, JSON.stringify({ disableAllHooks: true }));
    expect(await resolveBykitHookCommand(host, "claude", options)).toBeUndefined();
  });
  it("returns the quoted command for a bundled/managed binary >= 0.4.8 without probing", async () => {
    const host = createStore();
    const probeVersion = vi.fn(async () => "0.4.8");
    const command = await resolveBykitHookCommand(host, "claude", {
      platform: "win32",
      bundledPath: () => "C:\\Program Files\\Bycoda\\bin\\bykit.exe",
      bundledVersion: () => "0.4.8",
      probeVersion,
    });
    expect(command).toBe('"C:/Program Files/Bycoda/bin/bykit.exe" hook claude');
    expect(probeVersion).not.toHaveBeenCalled();
  });

  it("omits the hook for bykit versions older than 0.4.8 so unknown subcommand exit 2 cannot block Bash", async () => {
    const host = createStore();
    expect(
      await resolveBykitHookCommand(host, "claude", {
        platform: "linux",
        bundledPath: () => "/opt/bycoda/bin/bykit",
        bundledVersion: () => "0.4.7",
      }),
    ).toBeUndefined();
  });

  it("omits the hook when bykitInstructions is disabled", async () => {
    const host = createStore();
    await saveBykitEnabled(host, false);
    expect(
      await resolveBykitHookCommand(host, "claude", {
        platform: "linux",
        bundledPath: () => "/opt/bycoda/bin/bykit",
        bundledVersion: () => "0.4.8",
      }),
    ).toBeUndefined();
  });

  it("resolves and probes PATH-only bykit with caching and resets on resetBykitCache()", async () => {
    const host = createStore();
    const lookup = vi.fn(async () => "/usr/local/bin/bykit");
    const probeVersion = vi.fn(async () => "0.4.9");
    let now = 10_000;

    const first = await resolveBykitHookCommand(host, "claude", {
      platform: "darwin",
      bundledPath: () => undefined,
      lookup,
      probeVersion,
      now: () => now,
    });
    expect(first).toBe("'/usr/local/bin/bykit' hook claude");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(probeVersion).toHaveBeenCalledTimes(1);

    now += 20_000;
    const second = await resolveBykitHookCommand(host, "claude", {
      platform: "darwin",
      bundledPath: () => undefined,
      lookup,
      probeVersion,
      now: () => now,
    });
    expect(second).toBe(first);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(probeVersion).toHaveBeenCalledTimes(1);

    resetBykitCache();
    const third = await resolveBykitHookCommand(host, "claude", {
      platform: "darwin",
      bundledPath: () => undefined,
      lookup,
      probeVersion,
      now: () => now,
    });
    expect(third).toBe(first);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(probeVersion).toHaveBeenCalledTimes(2);
  });

  it("returns undefined when PATH lookup or version probe fails or times out", async () => {
    const host = createStore();
    expect(
      await resolveBykitHookCommand(host, "claude", {
        platform: "linux",
        bundledPath: () => undefined,
        lookup: async () => undefined,
      }),
    ).toBeUndefined();

    resetBykitCache();
    expect(
      await resolveBykitHookCommand(host, "claude", {
        platform: "linux",
        bundledPath: () => undefined,
        lookup: async () => "/usr/bin/bykit",
        probeVersion: async () => "0.4.5",
      }),
    ).toBeUndefined();

    resetBykitCache();
    vi.useFakeTimers();
    try {
      const fakeStore = {
        ready: Promise.resolve(),
        db: {
          scope: async <T>(fn: () => Promise<T>) => fn(),
          exec: async () => {},
          prepare: () => ({ get: async () => undefined }),
        },
      } as unknown as HostStore;
      const pending = resolveBykitHookCommand(fakeStore, "claude", {
        platform: "linux",
        bundledPath: () => undefined,
        lookup: async () => "/usr/bin/bykit",
        probeVersion: () => new Promise(() => {}),
      });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await pending).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
