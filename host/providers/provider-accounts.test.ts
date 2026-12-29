import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
const agyMocks = vi.hoisted(() => ({
  execFileAsync: vi.fn(),
  providerLaunch: vi.fn(async (command: string, args: string[]) => ({ command, args })),
  resolveProvider: vi.fn(async () => "agy"),
}));
vi.mock("../../src/shared/lib/processExecution.node", () => ({
  execFileAsync: agyMocks.execFileAsync,
}));
vi.mock("../process", () => ({
  providerLaunch: agyMocks.providerLaunch,
  resolveProvider: agyMocks.resolveProvider,
}));
import {
  antigravityIdentity,
  createProviderAccountProfile,
  invalidateAntigravityEvidence,
  providerAccountDir,
  providerAccountEnvironment,
  hostProviderAccounts,
  assertHostProviderAccount,
} from "./provider-accounts";
import { ModelsListResultSchema } from "../../src/shared/model/host-contracts/models";
import { HostDomainRefusalError } from "../domains/context";

const dirs: string[] = [];
afterEach(() => {
  invalidateAntigravityEvidence();
  agyMocks.execFileAsync.mockReset();
  agyMocks.providerLaunch.mockClear();
  agyMocks.resolveProvider.mockClear();
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-accounts-"));
  dirs.push(dir);
  return dir;
}
/** Creates a profile directory with the sign-in file that marks it as signed in. */
function signedIn(dir: string, file = "auth.json") {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), "{}");
  return dir;
}

const stripColors = (catalog: Awaited<ReturnType<typeof hostProviderAccounts>>) =>
  Object.fromEntries(
    Object.entries(catalog).map(([provider, accounts]) => [
      provider,
      accounts.map(({ color: _color, ...account }) => account),
    ]),
  );

describe("providerAccountEnvironment", () => {
  it("leaves the default account to the inherited environment", async () => {
    expect(await providerAccountEnvironment(undefined, {}, [])).toBeNull();
    expect(
      await providerAccountEnvironment({ provider: "claude", id: "default" }, {}, []),
    ).toBeNull();
  });

  it("runs Claude in the desktop profile and links shared agents", async () => {
    const root = temp();
    const shared = temp();
    mkdirSync(join(shared, "agents"));
    const dir = join(root, "provider-accounts", "claude", "account-1");
    mkdirSync(dir, { recursive: true });
    const env = await providerAccountEnvironment(
      { provider: "claude", id: "account-1" },
      { CLAUDE_CONFIG_DIR: shared },
      [temp(), root],
    );
    expect(env).toEqual({
      set: { CLAUDE_CONFIG_DIR: dir, CLAUDE_SECURESTORAGE_CONFIG_DIR: dir },
      remove: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
    });
    expect(lstatSync(join(dir, "agents")).isSymbolicLink()).toBe(true);
  });

  it("resolves linked terminal profiles from the desktop registry", async () => {
    const root = temp();
    const home = temp();
    writeFileSync(
      join(root, "terminal-profiles.json"),
      JSON.stringify({ "codex:terminal-abc": home }),
    );
    expect(
      await providerAccountEnvironment({ provider: "codex", id: "terminal-abc" }, {}, [root]),
    ).toEqual({
      set: { CODEX_HOME: home },
      remove: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
    });
  });

  it("runs Grok Build in the desktop profile through GROK_HOME", async () => {
    const root = temp();
    const dir = join(root, "provider-accounts", "grok", "account-1");
    mkdirSync(dir, { recursive: true });
    expect(
      await providerAccountEnvironment({ provider: "grok", id: "account-1" }, {}, [root]),
    ).toEqual({
      set: { GROK_HOME: dir },
      remove: ["XAI_API_KEY", "GROK_DEPLOYMENT_KEY"],
    });
  });

  it("isolates Antigravity homes and file credentials from the shared login", async () => {
    const root = temp();
    const dir = join(root, "provider-accounts", "antigravity", "work");
    mkdirSync(dir, { recursive: true });
    const environment = await providerAccountEnvironment(
      { provider: "antigravity", id: "work" },
      {},
      [root],
    );
    expect(environment?.set).toMatchObject({
      HOME: dir,
      USERPROFILE: dir,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    });
    expect(environment?.remove).toContain("GEMINI_API_KEY");
    expect(await providerAccountEnvironment({ provider: "antigravity", id: "default" })).toBeNull();
  });

  it("refuses to fall back to another account", async () => {
    await expect(
      providerAccountEnvironment({ provider: "claude", id: "account-missing" }, {}, [temp()]),
    ).rejects.toThrow("account is not available on the host computer");
    await expect(
      providerAccountEnvironment({ provider: "claude", id: "../escape" }, {}, []),
    ).rejects.toThrow("Invalid provider account id");
  });
});

describe("createProviderAccountProfile", () => {
  it.each(["claude", "codex", "grok"])(
    "creates a new %s profile for sign-in and undoes only what it created",
    async (provider) => {
      const root = temp();
      const account = { provider, id: "account-new" };
      await expect(providerAccountEnvironment(account, {}, [root])).rejects.toThrow(
        "account is not available on the host computer",
      );
      // The refusal itself must not create the folder.
      expect(readdirSync(root)).toEqual([]);

      const undo = await createProviderAccountProfile(provider, account.id, [root]);
      const dir = join(root, "provider-accounts", provider, account.id);
      expect(await providerAccountDir(provider, account.id, [root])).toContain(account.id);
      expect(await createProviderAccountProfile(provider, account.id, [root])).toBeNull();
      await undo!();
      expect(existsSync(dir)).toBe(false);
      expect(await createProviderAccountProfile(provider, account.id, [root])).not.toBeNull();
    },
  );

  it("creates nothing for default, linked, invalid or unsupported accounts", async () => {
    const root = temp();
    expect(await createProviderAccountProfile("claude", "default", [root])).toBeNull();
    expect(await createProviderAccountProfile("claude", "terminal-shop", [root])).toBeNull();
    for (const id of ["../escape", "a/b", "a\\b", "..", "", "x".repeat(81)])
      await expect(createProviderAccountProfile("claude", id, [root]), id).rejects.toThrow(
        "Invalid provider account ID",
      );
    await expect(createProviderAccountProfile("cursor", "account-1", [root])).rejects.toThrow(
      "Invalid provider account ID",
    );
    await expect(createProviderAccountProfile("claude", "account-1", [])).rejects.toThrow(
      "data folder was not found",
    );
    expect(readdirSync(root)).toEqual([]);
  });

  it("refuses a linked accounts folder and never names a path in its error", async () => {
    const link = process.platform === "win32" ? "junction" : "dir";
    for (const level of ["accounts", "provider"]) {
      const root = temp();
      const outside = temp();
      const accounts = join(root, "provider-accounts");
      if (level === "accounts") symlinkSync(outside, accounts, link);
      else {
        mkdirSync(accounts);
        symlinkSync(outside, join(accounts, "claude"), link);
      }
      await expect(createProviderAccountProfile("claude", "account-1", [root])).rejects.toThrow(
        "not a regular folder",
      );
      expect(readdirSync(outside)).toEqual([]);
    }
    const root = temp();
    const provider = join(root, "provider-accounts", "claude");
    mkdirSync(provider, { recursive: true });
    writeFileSync(join(provider, "account-1"), "not a folder");
    await expect(createProviderAccountProfile("claude", "account-1", [root])).rejects.toThrow(
      /^EEXIST$/,
    );
  });
});

it("exposes only safe metadata for real Host profiles and validates the exact launch resolution without writes", async () => {
  const root = temp(),
    terminal = temp();
  const codex = join(root, "provider-accounts", "codex", "account-work");
  mkdirSync(codex, { recursive: true });
  signedIn(join(root, "provider-accounts", "claude", "account-other"), ".credentials.json");
  signedIn(join(root, "provider-accounts", "codex", "email@example.test"));
  writeFileSync(
    join(codex, "auth.json"),
    '{"email":"private@example.test","token":"DO_NOT_READ_OR_EXPOSE"}',
  );
  signedIn(terminal);
  writeFileSync(
    join(root, "terminal-profiles.json"),
    JSON.stringify({
      "codex:terminal-work": terminal,
      "claude:terminal-missing": join(root, "missing"),
      "codex:../escape": terminal,
    }),
  );
  const catalog = await hostProviderAccounts([root]);
  expect(stripColors(catalog)).toEqual({
    codex: [
      { id: "default", label: "Host default" },
      { id: "account-work", label: "Codex account 1" },
      { id: "terminal-work", label: "Codex account 2" },
    ],
    claude: [
      { id: "default", label: "Host default" },
      { id: "account-other", label: "Claude account 1" },
    ],
    grok: [{ id: "default", label: "Host default" }],
    antigravity: [{ id: "default", label: "Host default" }],
  });
  for (const accounts of Object.values(catalog))
    for (const account of accounts) expect(account.color).toMatch(/^hsl\(/);
  const serialized = JSON.stringify(catalog);
  for (const secret of [
    "private@example.test",
    "DO_NOT_READ_OR_EXPOSE",
    root.replaceAll("\\", "\\\\"),
    terminal.replaceAll("\\", "\\\\"),
  ])
    expect(serialized).not.toContain(secret);
  expect(await assertHostProviderAccount("codex", "account-work", [root])).toBe("account-work");
  expect(await assertHostProviderAccount("codex", "terminal-work", [root])).toBe("terminal-work");
  expect(await assertHostProviderAccount("codex", "default", [])).toBeUndefined();
  await expect(assertHostProviderAccount("claude", "account-work", [root])).rejects.toThrow(
    HostDomainRefusalError,
  );
  await expect(assertHostProviderAccount("claude", "account-work", [root])).rejects.toMatchObject({
    code: "COMMAND_INVALID",
    category: "validation",
    retryable: false,
    message: expect.stringContaining("not available"),
  });
  await expect(assertHostProviderAccount("pi", "account-work", [root])).rejects.toThrow(
    HostDomainRefusalError,
  );
  await expect(assertHostProviderAccount("pi", "account-work", [root])).rejects.toMatchObject({
    code: "COMMAND_INVALID",
    category: "validation",
    retryable: false,
    message: expect.stringContaining("Invalid provider account"),
  });
  expect(() => lstatSync(join(codex, "agents"))).toThrow();
});

it("publishes an account catalog every client accepts in models.list", async () => {
  const root = temp();
  for (const provider of ["codex", "claude", "grok"])
    signedIn(
      join(root, "provider-accounts", provider, "account-work"),
      provider === "claude" ? ".credentials.json" : "auth.json",
    );
  const catalog = await hostProviderAccounts([root]);
  // A Host-only provider here once failed every WS models.list with "Host read failed".
  const result = ModelsListResultSchema.safeParse({ models: {}, errors: {}, accounts: catalog });
  expect(result.error?.issues).toBeUndefined();
});

it("bounds named Host account inventory and ignores malformed terminal metadata", async () => {
  const root = temp();
  for (let index = 0; index < 130; index++)
    signedIn(join(root, "provider-accounts", "codex", `account-${String(index).padStart(3, "0")}`));
  writeFileSync(join(root, "terminal-profiles.json"), "malformed metadata");
  const catalog = await hostProviderAccounts([root]);
  expect(catalog.codex).toHaveLength(129);
  expect(catalog.claude).toEqual([
    {
      id: "default",
      label: "Host default",
      color: expect.stringMatching(/^hsl\(/),
    },
  ]);
  expect(await assertHostProviderAccount("codex", "account-129", [root])).toBe("account-129");
});

describe("hostProviderAccounts sign-in evidence", () => {
  it("coalesces overlapping Antigravity probes, caches signed-in evidence within TTL, and recovers from transient errors", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    const root = temp();
    const work = join(root, "provider-accounts", "antigravity", "work");
    const team = join(root, "provider-accounts", "antigravity", "team");
    mkdirSync(join(work, ".gemini", "antigravity-cli"), { recursive: true });
    mkdirSync(join(team, ".gemini", "antigravity-cli"), { recursive: true });

    let releaseWork!: () => void;
    const workGate = new Promise<void>((resolve) => {
      releaseWork = resolve;
    });
    agyMocks.execFileAsync.mockImplementation(
      async (_cmd: string, _args: string[], options?: { env?: Record<string, string> }) => {
        const home = options?.env?.HOME ?? "";
        if (home === work) {
          await workGate;
          return { stdout: "Signed in as work@example.test\n", stderr: "" };
        }
        return { stdout: "Signed in as team@example.test\n", stderr: "" };
      },
    );

    // Two overlapping catalogs must probe each eligible directory once.
    const first = hostProviderAccounts([root]);
    const second = hostProviderAccounts([root]);
    await Promise.resolve();
    releaseWork();
    const [a, b] = await Promise.all([first, second]);
    expect(a.antigravity?.map((account) => account.id)).toEqual(["default", "team", "work"]);
    expect(b.antigravity?.map((account) => account.id)).toEqual(["default", "team", "work"]);
    expect(agyMocks.execFileAsync).toHaveBeenCalledTimes(2);

    // A follow-up catalog within TTL reuses the cached signed-in evidence without spawning.
    const cached = await hostProviderAccounts([root]);
    expect(cached.antigravity?.map((account) => account.id)).toEqual(["default", "team", "work"]);
    expect(agyMocks.execFileAsync).toHaveBeenCalledTimes(2);

    // After TTL expiry, probes run again and pick up sign-out or transient error recovery.
    vi.advanceTimersByTime(61_000);
    agyMocks.execFileAsync.mockRejectedValueOnce(new Error("ETIMEDOUT")).mockResolvedValue({
      stdout: "Signed in as team@example.test\n",
      stderr: "",
    });
    const duringOutage = await hostProviderAccounts([root]);
    expect(agyMocks.execFileAsync).toHaveBeenCalledTimes(4);
    expect(duringOutage.antigravity?.map((account) => account.id)).toHaveLength(2);

    // The transient failure was not cached as a confirmed sign-out, so the next read recovers.
    agyMocks.execFileAsync.mockResolvedValue({
      stdout: "Signed in as work@example.test\n",
      stderr: "",
    });
    const recovered = await hostProviderAccounts([root]);
    expect(recovered.antigravity?.map((account) => account.id)).toEqual([
      "default",
      "team",
      "work",
    ]);
    expect(agyMocks.execFileAsync).toHaveBeenCalledTimes(5);

    // Direct antigravityIdentity stays fresh and bypasses the inventory cache.
    const direct = await antigravityIdentity("default");
    expect(direct).toEqual({ email: "work@example.test" });
    expect(agyMocks.execFileAsync).toHaveBeenCalledTimes(6);

    // Sign-in lifecycle invalidation forces a fresh probe even within TTL.
    invalidateAntigravityEvidence();
    agyMocks.execFileAsync.mockResolvedValue({ stdout: "Not signed in\n", stderr: "" });
    const afterSignOut = await hostProviderAccounts([root]);
    expect(afterSignOut.antigravity?.map((account) => account.id)).toEqual(["default"]);
    expect(agyMocks.execFileAsync).toHaveBeenCalledTimes(8);

    // Claude/Codex-only inventory reads skip Antigravity probes completely.
    const claudeCodexOnly = await hostProviderAccounts([root], process.env, ["claude", "codex"]);
    expect(claudeCodexOnly.antigravity).toBeUndefined();
    expect(agyMocks.execFileAsync).toHaveBeenCalledTimes(8);
  });

  it("excludes a leftover Claude folder with projects but no sign-in", async () => {
    const root = temp();
    const dir = join(root, "provider-accounts", "claude", "account-leftover");
    mkdirSync(join(dir, "projects"), { recursive: true });
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ numStartups: 3 }));
    expect((await hostProviderAccounts([root])).claude).toEqual([
      expect.objectContaining({ id: "default" }),
    ]);
  });

  it("includes Claude folders with .credentials.json or an oauthAccount email", async () => {
    const root = temp();
    signedIn(join(root, "provider-accounts", "claude", "account-creds"), ".credentials.json");
    const oauth = join(root, "provider-accounts", "claude", "account-oauth");
    mkdirSync(oauth, { recursive: true });
    writeFileSync(
      join(oauth, ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "owner@example.test" } }),
    );
    const claude = (await hostProviderAccounts([root])).claude?.map((account) => account.id);
    expect(claude).toEqual(["default", "account-creds", "account-oauth"]);
  });

  it("marks the CLI's own Claude profile as a duplicate of the named profile with its sign-in", async () => {
    const root = temp();
    const shared = temp();
    const config = (dir: string, accountUuid: string, organizationUuid = "org-1") => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, ".claude.json"),
        JSON.stringify({
          oauthAccount: { emailAddress: "owner@example.test", accountUuid, organizationUuid },
        }),
      );
    };
    config(shared, "user-1");
    config(join(root, "provider-accounts", "claude", "account-a"), "user-2");
    config(join(root, "provider-accounts", "claude", "account-b"), "user-1");
    config(join(root, "provider-accounts", "claude", "account-c"), "user-1", "org-2");
    config(join(root, "provider-accounts", "claude", "account-d"), "user-1");
    const env = { CLAUDE_CONFIG_DIR: shared };
    const claude = (await hostProviderAccounts([root], env)).claude;
    expect(claude?.[0]).toMatchObject({ id: "default", duplicateOf: "account-b" });
    // Two named profiles of one sign-in are listed once too; another organization is its own.
    expect(claude?.slice(1).map((account) => account.duplicateOf)).toEqual([
      undefined,
      undefined,
      undefined,
      "account-b",
    ]);
    // The catalog carries only the profile ID, never the identity it was matched on.
    expect(JSON.stringify(claude)).not.toMatch(/user-1|org-1|example\.test/);

    config(shared, "user-3");
    expect((await hostProviderAccounts([root], env)).claude?.[0]).not.toHaveProperty("duplicateOf");
  });

  it("excludes Claude config without a non-empty oauth email, malformed or oversized", async () => {
    const root = temp();
    const cases = {
      "account-empty": JSON.stringify({ oauthAccount: { emailAddress: "  " } }),
      "account-no-object": JSON.stringify({ oauthAccount: "x" }),
      "account-malformed": "{not json",
      "account-oversized": JSON.stringify({
        oauthAccount: { emailAddress: "owner@example.test" },
        pad: "x".repeat(1024 * 1024),
      }),
    };
    for (const [id, content] of Object.entries(cases)) {
      const dir = join(root, "provider-accounts", "claude", id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".claude.json"), content);
    }
    expect((await hostProviderAccounts([root])).claude).toEqual([
      expect.objectContaining({ id: "default" }),
    ]);
  });

  it("includes Grok folders with auth.json and excludes Grok folders without it", async () => {
    const root = temp();
    signedIn(join(root, "provider-accounts", "grok", "account-signed"));
    mkdirSync(join(root, "provider-accounts", "grok", "account-bare"), { recursive: true });
    expect((await hostProviderAccounts([root])).grok?.map((account) => account.id)).toEqual([
      "default",
      "account-signed",
    ]);
  });

  it("excludes terminal registry paths without sign-in evidence", async () => {
    const root = temp();
    const bare = join(root, "bare-home");
    mkdirSync(bare, { recursive: true });
    writeFileSync(
      join(root, "terminal-profiles.json"),
      JSON.stringify({ "codex:terminal-bare": bare }),
    );
    expect((await hostProviderAccounts([root])).codex?.map((account) => account.id)).toEqual([
      "default",
    ]);
  });
});

describe("provider account styles", () => {
  it("applies the owner's names and palette colours and drops malformed entries", async () => {
    const { applyProviderAccountStyles, parseProviderAccountStyles } =
      await import("./provider-account-styles");
    const styles = parseProviderAccountStyles({
      claude: {
        "account-a": { label: "  Work   Max ", color: "coral" },
        "account-b": { color: "not-a-colour" },
        "bad id": { label: "x" },
      },
      cursor: { a: { label: "x" } },
    });
    expect(styles).toEqual({ claude: { "account-a": { label: "Work Max", color: "coral" } } });
    const merged = applyProviderAccountStyles(
      {
        claude: [
          { id: "default", label: "Host default", color: "#111" },
          { id: "account-a", label: "Claude account 1", color: "#222" },
          { id: "account-b", label: "Claude account 2", color: "#333" },
        ],
      },
      styles,
    );
    expect(merged.claude?.[1]).toMatchObject({ label: "Work Max" });
    expect(merged.claude?.[1].color).not.toBe("#222");
    expect(merged.claude?.[2]).toEqual({
      id: "account-b",
      label: "Claude account 2",
      color: "#333",
    });
  });
});

describe("providerAccountDir with the desktop database found late", () => {
  it("sees a database that appeared after the Host started, once the cache is stale", async () => {
    const saved = process.env.BYCODA_DESKTOP_DB;
    const root = temp();
    process.env.BYCODA_DESKTOP_DB = join(root, "bycoda.db");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-21T10:00:00Z"));
      expect(await providerAccountDir("codex", "work")).toBeNull();
      writeFileSync(join(root, "bycoda.db"), "");
      const profile = join(root, "provider-accounts", "codex", "work");
      mkdirSync(profile, { recursive: true });
      vi.setSystemTime(new Date("2026-11-21T10:01:00Z"));
      expect(await providerAccountDir("codex", "work")).toBe(profile);
    } finally {
      vi.useRealTimers();
      if (saved === undefined) delete process.env.BYCODA_DESKTOP_DB;
      else process.env.BYCODA_DESKTOP_DB = saved;
    }
  });
});
