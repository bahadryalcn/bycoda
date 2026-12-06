import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchClaudeLimits } from "./limits-fetch";
import { claudeKeychainService, readClaudeKeychain } from "./limits-keychain";
import {
  fetchOpencodeLimits,
  parseJsonc,
  parseOpencodeGoUsage,
  readOpencodeGoKey,
} from "./limits-opencode";
import { clearLimitsCache, readUsageLimits } from "./limits-report";
import { fetchPiLimits } from "./limits-pi";

const blob = JSON.stringify({
  claudeAiOauth: {
    accessToken: "tok-secret",
    expiresAt: Date.now() + 3_600_000,
  },
});
beforeEach(clearLimitsCache);
afterEach(() => vi.unstubAllEnvs());

it("reads Pi's own provider, rejects rotated credentials and propagates Retry-After", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-quota-"));
  const auth = (access: string) =>
    JSON.stringify({
      "openai-codex": {
        type: "oauth",
        access,
        expires: Date.now() + 3_600_000,
        accountId: "sample",
      },
    });
  try {
    await writeFile(join(dir, "auth.json"), auth("pi-access"));
    const request = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        expect(init?.headers).toMatchObject({
          Authorization: "Bearer pi-access",
          "ChatGPT-Account-Id": "sample",
        });
        return new Response(null, { status: 429, headers: { "Retry-After": "600" } });
      })
      .mockImplementation(async () => {
        await writeFile(join(dir, "auth.json"), auth("replacement"));
        return Response.json({
          rate_limit: {
            secondary_window: {
              used_percent: 53,
              limit_window_seconds: 604_800,
              reset_at: 1_900_000_000,
            },
          },
        });
      });
    await expect(fetchPiLimits("pi-openai-codex", dir, request)).resolves.toMatchObject({
      status: "error",
      retryAfterMs: 600_000,
    });
    await expect(fetchPiLimits("pi-openai-codex", dir, request)).resolves.toMatchObject({
      status: "unavailable",
    });
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("reads the Keychain only on darwin and walks the account fallbacks", async () => {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    return args.includes("-a") ? null : blob;
  };
  expect(await readClaudeKeychain(null, { platform: "win32", run })).toBeNull();
  expect(calls).toEqual([]);
  expect(await readClaudeKeychain(null, { platform: "darwin", run })).toBe(blob);
  expect(calls[0]?.slice(0, 4)).toEqual([
    "find-generic-password",
    "-s",
    "Claude Code-credentials",
    "-a",
  ]);
  expect(calls).toContainEqual([
    "find-generic-password",
    "-s",
    "Claude Code-credentials",
    "-a",
    "claude-code-user",
    "-w",
  ]);
  expect(calls.at(-1)).toEqual(["find-generic-password", "-s", "Claude Code-credentials", "-w"]);
  expect(claudeKeychainService("/tmp/profile")).toBe("Claude Code-credentials-902e721c");
});

it("prefers the user's Keychain item over a stale signed-out item under another account", async () => {
  const stale = JSON.stringify({
    claudeAiOauth: { accessToken: "", expiresAt: 0 },
  });
  const run = async (args: string[]) => (args.includes("-a") ? blob : stale);
  expect(await readClaudeKeychain(null, { platform: "darwin", run })).toBe(blob);
});

it("uses a Keychain token for Claude limits and stays quiet when the Keychain is empty", async () => {
  const fetched: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string> }) => {
    fetched.push(init.headers.Authorization);
    return new Response(
      JSON.stringify({
        five_hour: { utilization: 10, resets_at: "2030-01-01T00:00:00Z" },
      }),
    );
  });
  const dir = await mkdtemp(join(tmpdir(), "claude-"));
  try {
    const ok = await fetchClaudeLimits(dir, Date.now(), {
      platform: "darwin",
      run: async () => blob,
    });
    expect(ok.status).toBe("ok");
    expect(fetched).toEqual(["Bearer tok-secret"]);
    const none = await fetchClaudeLimits(dir, Date.now(), {
      platform: "darwin",
      run: async () => null,
    });
    expect(none).toMatchObject({ status: "unavailable" });
  } finally {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});

it("parses OpenCode Go usage and drops unknown windows", () => {
  const parsed = parseOpencodeGoUsage({
    usage: {
      rolling: { status: "ok", percent: 25, resetsAt: 1_794_000_000 },
      weekly: { status: "weird", percent: 5 },
      monthly: { status: "rate-limited", percent: 120 },
    },
  });
  expect(parsed.windows.map((w) => [w.key, w.window.usedPercent])).toEqual([
    ["session", 25],
    ["monthly", 100],
  ]);
  expect(parsed.windows[0].window.resetsAt).toBe(1_794_000_000_000);
  expect(parseOpencodeGoUsage({}).windows).toEqual([]);
});

it("reads the OpenCode key from env auth, jsonc config and auth.json in OpenCode's order", async () => {
  expect(parseJsonc('{"a": "http://x", // c\n "b": [1,],}')).toEqual({
    a: "http://x",
    b: [1],
  });
  const dir = await mkdtemp(join(tmpdir(), "opencode-"));
  try {
    vi.stubEnv("OPENCODE_AUTH_CONTENT", "");
    vi.stubEnv("OPENCODE_CONFIG_CONTENT", "");
    vi.stubEnv("OPENCODE_CONFIG", join(dir, "none.json"));
    vi.stubEnv("XDG_CONFIG_HOME", join(dir, "cfg"));
    vi.stubEnv("OPENCODE_DATA_DIR", dir);
    vi.stubEnv("HOME", dir);
    vi.stubEnv("USERPROFILE", dir);
    await writeFile(
      join(dir, "auth.json"),
      JSON.stringify({ "opencode-go": { key: " disk-key " } }),
    );
    expect(await readOpencodeGoKey()).toBe("disk-key");
    vi.stubEnv(
      "OPENCODE_CONFIG_CONTENT",
      '{"provider":{"opencode-go":{"options":{"apiKey":"{env:GO_K}"}}}}',
    );
    vi.stubEnv("GO_K", "config-key");
    expect(await readOpencodeGoKey()).toBe("config-key");
    vi.stubEnv(
      "OPENCODE_CONFIG_CONTENT",
      '{"provider":{"opencode-go":{"options":{"apiKey":"{file:~/.secrets/key}"}}}}',
    );
    // A missing key file falls through to the stored key; an existing one is the key.
    expect(await readOpencodeGoKey()).toBe("disk-key");
    await mkdir(join(dir, ".secrets"));
    await writeFile(join(dir, ".secrets", "key"), " file-key\n");
    expect(await readOpencodeGoKey()).toBe("file-key");
    // A relative reference starts at the config file's folder.
    vi.stubEnv("OPENCODE_CONFIG_CONTENT", "");
    await mkdir(join(dir, "conf", "keys"), { recursive: true });
    await writeFile(join(dir, "conf", "keys", "go.txt"), "relative-key");
    await writeFile(
      join(dir, "conf", "opencode.json"),
      '{"provider":{"opencode":{"options":{"apiKey":"{file:keys/go.txt}"}}}}',
    );
    vi.stubEnv("OPENCODE_CONFIG", join(dir, "conf", "opencode.json"));
    expect(await readOpencodeGoKey()).toBe("relative-key");
    // A key file that holds another placeholder is not a key.
    await writeFile(join(dir, "conf", "keys", "go.txt"), "{env:GO_K}");
    expect(await readOpencodeGoKey()).toBe("disk-key");
    vi.stubEnv("OPENCODE_AUTH_CONTENT", '{"openai":{}}');
    expect(await readOpencodeGoKey()).toBeNull();
    vi.stubEnv("OPENCODE_AUTH_CONTENT", '{"opencode-go":{"key":"env-key"}}');
    expect(await readOpencodeGoKey()).toBe("env-key");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("maps OpenCode fetch outcomes and omits the provider when it is not connected", async () => {
  const respond =
    (status: number, body = "{}") =>
    async () =>
      new Response(body, { status });
  expect(await fetchOpencodeLimits(async () => null)).toMatchObject({
    status: "unavailable",
  });
  expect(await fetchOpencodeLimits(async () => "k", respond(403) as typeof fetch)).toMatchObject({
    status: "unavailable",
  });
  expect(await fetchOpencodeLimits(async () => "k", respond(500) as typeof fetch)).toMatchObject({
    status: "error",
  });
  const good = await fetchOpencodeLimits(
    async () => "k",
    respond(
      200,
      JSON.stringify({ usage: { weekly: { status: "ok", percent: 30 } } }),
    ) as typeof fetch,
  );
  expect(good.status).toBe("ok");

  const account = [{ id: "default", label: "OpenCode Go", color: "#111" }];
  const report = (fetchAccount: Parameters<typeof readUsageLimits>[0]["fetchAccount"]) =>
    readUsageLimits({
      environmentId: "e",
      accounts: async () => ({ claude: [], codex: [], opencode: account }),
      fetchAccount,
    });
  expect(
    (await report(async () => ({ status: "unavailable", error: "x" }))).providers.map(
      (p) => p.provider,
    ),
  ).toEqual(["claude", "codex"]);
  clearLimitsCache();
  const connected = await report(async () => good);
  expect(connected.providers.map((p) => p.provider)).toEqual(["claude", "codex", "opencode"]);
  expect(connected.providers[2].cards[0].key).toBe("weekly");
});
