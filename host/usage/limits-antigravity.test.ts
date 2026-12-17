import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostUsageLimitsDeps } from "../server/usage-limits-deps";
import { fetchGrokRateLimits } from "../../src/integrations/harness/providers/grok/grokQuota";
import { errorRateLimits, unavailableRateLimits } from "../../src/shared/model/provider-quota";
import * as processModule from "../process";
import {
  clearAgyUsageBinaryCache,
  fetchAntigravityLimits,
  parseAntigravityUsage,
} from "./limits-antigravity";

vi.mock("../server/support", () => ({ resolveBinary: {} }));
vi.mock("../../src/integrations/harness/providers/grok/grokQuota", () => ({
  fetchGrokRateLimits: vi.fn(),
}));

afterEach(() => {
  clearAgyUsageBinaryCache();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("parseAntigravityUsage", () => {
  const now = Date.parse("2026-12-06T00:00:00Z");

  it("maps Gemini group buckets to overall session and weekly windows and preserves partner groups", () => {
    const parsed = parseAntigravityUsage(
      {
        command: {
          data: {
            groups: [
              {
                id: "gemini",
                name: "Gemini Models",
                buckets: [
                  {
                    id: "5h",
                    remaining_fraction: 0.8,
                    reset_time: "2026-12-06T03:00:00Z",
                  },
                  {
                    id: "weekly",
                    remaining_fraction: 0.55,
                    reset_time: "2026-12-10T00:00:00Z",
                  },
                ],
              },
              {
                id: "partner",
                name: "Claude and GPT models",
                buckets: [
                  {
                    id: "5h",
                    remaining_fraction: 0.4,
                    reset_in_seconds: 7200,
                  },
                ],
              },
            ],
          },
        },
      },
      now,
    );

    expect(parsed.resetCredits).toBeNull();
    expect(parsed.windows).toEqual([
      {
        key: "session",
        kind: "session",
        model: null,
        window: {
          usedPercent: expect.closeTo(20, 5),
          windowMinutes: 300,
          resetsAt: Date.parse("2026-12-06T03:00:00Z"),
        },
      },
      {
        key: "weekly",
        kind: "weekly",
        model: null,
        window: {
          usedPercent: expect.closeTo(45, 5),
          windowMinutes: 10_080,
          resetsAt: Date.parse("2026-12-10T00:00:00Z"),
        },
      },
      {
        key: "session:claude_and_gpt_models",
        kind: "session",
        model: "Claude and GPT models",
        window: {
          usedPercent: expect.closeTo(60, 5),
          windowMinutes: 300,
          resetsAt: now + 7_200_000,
        },
      },
    ]);
  });

  it("keeps the most constrained bucket when multiple buckets share a window kind", () => {
    const parsed = parseAntigravityUsage(
      {
        groups: [
          {
            name: "Gemini",
            buckets: [
              { id: "gemini_flash_5h", remaining_fraction: 0.9, reset_in_seconds: 3600 },
              { id: "gemini_pro_5h", remaining_fraction: 0.25, reset_in_seconds: 1800 },
            ],
          },
        ],
      },
      now,
    );

    expect(parsed.windows).toHaveLength(1);
    expect(parsed.windows[0]).toMatchObject({
      key: "session",
      kind: "session",
      model: null,
      window: { usedPercent: 75, windowMinutes: 300, resetsAt: now + 1_800_000 },
    });
  });

  it("infers window kind from reset duration when bucket id has no window hint", () => {
    const parsed = parseAntigravityUsage(
      {
        buckets: [
          { id: "pool_a", remaining_fraction: 0.7, reset_in_seconds: 10_800 },
          { id: "pool_b", remaining_fraction: 0.5, reset_in_seconds: 4 * 86_400 },
        ],
      },
      now,
    );

    expect(parsed.windows.map((w) => [w.key, Math.round(w.window.usedPercent)])).toEqual([
      ["session", 30],
      ["weekly", 50],
    ]);
  });
});

describe("fetchAntigravityLimits", () => {
  it("returns cliMissing when the binary cannot be resolved", async () => {
    const result = await fetchAntigravityLimits(async () => {
      throw new Error("not found");
    });
    expect(result).toEqual({
      status: "unavailable",
      error: "Antigravity CLI not found",
      reason: "cliMissing",
    });
  });

  it.each([
    ["sibling", ".", "agy"],
    ["PATH", "on-path", "agy.cmd"],
    ["AppData", "agy/bin", "agy.exe"],
  ])("uses agy in %s when the resolver selects ACP", async (_location, folder, file) => {
    const root = await mkdtemp(join(tmpdir(), "antigravity-usage-"));
    try {
      const bin = join(root, folder);
      const path = join(bin, file);
      await mkdir(bin, { recursive: true });
      if (file === "agy.cmd") {
        await writeFile(join(bin, "agy.js"), "");
        await writeFile(path, '"%dp0%\\agy.js" %*', { mode: 0o755 });
      } else {
        await writeFile(path, "", { mode: 0o755 });
      }
      vi.stubEnv("PATH", folder === "on-path" ? `"${bin}"` : "");
      vi.stubEnv("LOCALAPPDATA", root);
      const run = vi.fn(async () => ({
        stdout: JSON.stringify({ buckets: [{ id: "5h", remaining_fraction: 0.5 }] }),
        stderr: "",
      }));
      const result = await fetchAntigravityLimits(
        async () => ({ path: join(root, "antigravity-acp") }),
        run,
      );
      expect(run).toHaveBeenCalledWith(path, undefined);
      expect(result.status).toBe("ok");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("caches the discovered agy usage binary across reads and re-scans if removed", async () => {
    const root = await mkdtemp(join(tmpdir(), "antigravity-usage-cache-"));
    try {
      const firstDir = join(root, "first");
      const secondDir = join(root, "second");
      await mkdir(firstDir, { recursive: true });
      await mkdir(secondDir, { recursive: true });
      const file = process.platform === "win32" ? "agy.exe" : "agy";
      const firstPath = join(firstDir, file);
      const secondPath = join(secondDir, file);
      await writeFile(firstPath, "", { mode: 0o755 });
      await writeFile(secondPath, "", { mode: 0o755 });
      vi.stubEnv("PATH", firstDir);
      vi.stubEnv("LOCALAPPDATA", root);
      const run = vi.fn(async () => ({
        stdout: JSON.stringify({ buckets: [{ id: "5h", remaining_fraction: 0.5 }] }),
        stderr: "",
      }));
      const launchSpy = vi.spyOn(processModule, "providerLaunch");
      const resolveAcp = async () => ({ path: join(root, "antigravity-acp") });
      await expect(fetchAntigravityLimits(resolveAcp, run)).resolves.toMatchObject({
        status: "ok",
      });
      expect(run).toHaveBeenLastCalledWith(firstPath, undefined);
      expect(launchSpy).toHaveBeenCalledTimes(1);

      // Repeated read with the same PATH reuses the cached binary without re-scanning PATH.
      await expect(fetchAntigravityLimits(resolveAcp, run)).resolves.toMatchObject({
        status: "ok",
      });
      expect(launchSpy).toHaveBeenCalledTimes(1);

      // Removing the cached file forces a rescan and discovers the fallback on PATH.
      vi.stubEnv("PATH", `${firstDir}${process.platform === "win32" ? ";" : ":"}${secondDir}`);
      await expect(fetchAntigravityLimits(resolveAcp, run)).resolves.toMatchObject({
        status: "ok",
      });
      await rm(firstPath);
      await expect(fetchAntigravityLimits(resolveAcp, run)).resolves.toMatchObject({
        status: "ok",
      });
      expect(run).toHaveBeenLastCalledWith(secondPath, undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns signedOut when agy reports the user is not signed in", async () => {
    const result = await fetchAntigravityLimits(
      async () => ({ path: "C:\\Users\\test\\agy.exe" }),
      async () => {
        throw Object.assign(new Error("exit 1"), {
          stderr: "Error: Please sign in to view account usage. Launch the CLI without arguments.",
        });
      },
    );
    expect(result).toEqual({
      status: "unavailable",
      error: "Antigravity not signed in",
      reason: "signedOut",
    });
  });

  it("returns parsed windows on valid JSON output", async () => {
    const now = Date.parse("2026-12-06T00:00:00Z");
    const result = await fetchAntigravityLimits(
      async () => ({ path: "/usr/local/bin/agy" }),
      async () => ({
        stdout: JSON.stringify({
          command: {
            data: {
              groups: [
                {
                  name: "Gemini Models",
                  buckets: [{ id: "5h", remaining_fraction: 0.65, reset_in_seconds: 5400 }],
                },
              ],
            },
          },
        }),
        stderr: "",
      }),
      () => now,
    );
    expect(result).toEqual({
      status: "ok",
      limits: {
        resetCredits: null,
        windows: [
          {
            key: "session",
            kind: "session",
            model: null,
            window: {
              usedPercent: expect.closeTo(35, 5),
              windowMinutes: 300,
              resetsAt: now + 5_400_000,
            },
          },
        ],
      },
    });
  });
});

describe("Host Grok quota errors", () => {
  it.each([
    [errorRateLimits("grok", "Grok usage request failed (429)"), "Grok usage request failed (429)"],
    [
      unavailableRateLimits("grok", "Sign in with grok login", "signedOut"),
      "Sign in with grok login",
    ],
    [errorRateLimits("grok", "   "), "Grok usage unavailable"],
  ])("preserves technical details and uses a fallback for blank errors", async (reading, error) => {
    vi.mocked(fetchGrokRateLimits).mockResolvedValueOnce(reading);
    expect(await hostUsageLimitsDeps("local").fetchAccount("grok", "default")).toEqual({
      status: reading.status,
      reason: reading.reason,
      error,
    });
  });
});
