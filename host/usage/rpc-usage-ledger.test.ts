import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HOST_USAGE_LEDGER_CAPABILITY,
  HOST_USAGE_LEDGER_QUERY_METHOD,
  USAGE_LEDGER_RETENTION_DAYS,
  type UsageLedgerQueryResult,
} from "../../src/shared/model/host-contracts/usage-ledger";
import {
  HOST_USAGE_ROWS_METHOD,
  type UsageRowsResult,
} from "../../src/shared/model/host-contracts/usage-rows";
import { saveProviderAccountStyles } from "../providers/provider-account-styles";
import { createEnvironmentRuntime } from "../server/environment";
import type { OwnerRpcRequest } from "../server/owner-rpc-context";
import {
  ensureUsageLedgerFresh,
  handleUsageRpc,
  providerAccountLogRoots,
} from "../server/rpc-usage";
import { HostStore } from "../store";
import { clearScanCache } from "./cost-scan";
import { clearUsageRowsCache } from "./rows-read";

const tempDirs: string[] = [];
const stores: HostStore[] = [];
const savedEnv: Record<string, string | undefined> = {};

function setEnv(key: string, value: string | undefined) {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(async () => {
  clearScanCache();
  clearUsageRowsCache();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    delete savedEnv[key];
  }
  for (const store of stores.splice(0)) await store.close();
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  );
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function claudeLine(iso: string, id: string, input: number, output = 15, cwd = "/work/demo") {
  return JSON.stringify({
    type: "assistant",
    timestamp: iso,
    cwd,
    message: {
      id,
      model: "claude-sonnet-4-5",
      usage: { input_tokens: input, output_tokens: output },
    },
  });
}

function makeRpcRequest(method: string, params: Record<string, unknown> = {}): OwnerRpcRequest {
  return {
    input: { method, params },
    params,
    result: undefined,
  } as unknown as OwnerRpcRequest;
}

async function setupProfilesFixture() {
  const root = await makeTempDir("rpc-usage-ledger-");
  const desktopData = join(root, "desktop-data");
  const defaultClaude = join(root, "default-claude");
  const defaultCodex = join(root, "default-codex");
  await mkdir(join(defaultClaude, "projects", "default-proj"), { recursive: true });
  await mkdir(join(defaultCodex, "sessions"), { recursive: true });

  // Active signed-in Claude profile.
  const workProfile = join(desktopData, "provider-accounts", "claude", "work-acct");
  await mkdir(join(workProfile, "projects", "acme"), { recursive: true });
  await writeFile(join(workProfile, ".credentials.json"), "{}");

  // Signed-out / historical Claude profile with log files on disk (no credentials).
  const signedOutProfile = join(desktopData, "provider-accounts", "claude", "signed-out-acct");
  await mkdir(join(signedOutProfile, "projects", "legacy"), { recursive: true });

  // Signed-out profile with no log files on disk (must be ignored).
  const emptySignedOut = join(desktopData, "provider-accounts", "claude", "empty-old");
  await mkdir(emptySignedOut, { recursive: true });

  const recentIso = new Date(Date.now() - 3_600_000).toISOString();
  await writeFile(
    join(defaultClaude, "projects", "default-proj", "s0.jsonl"),
    claudeLine(recentIso, "m-default", 50, 5, "/work/personal") + "\n",
  );
  await writeFile(
    join(workProfile, "projects", "acme", "s1.jsonl"),
    claudeLine(recentIso, "m-work", 200, 20, "/work/acme") + "\n",
  );
  await writeFile(
    join(signedOutProfile, "projects", "legacy", "s2.jsonl"),
    claudeLine(recentIso, "m-old", 300, 30, "/work/legacy") + "\n",
  );

  setEnv("BYCODA_DESKTOP_DB", undefined);
  setEnv("BYCODA_DESKTOP_DATA_DIR", desktopData);
  setEnv("CLAUDE_CONFIG_DIR", defaultClaude);
  setEnv("CODEX_HOME", defaultCodex);
  // The other providers' stores resolve from the home folder; never read the developer's own.
  setEnv("HOME", root);
  setEnv("USERPROFILE", root);
  for (const key of ["GROK_HOME", "GEMINI_HOME", "XDG_DATA_HOME", "PI_CODING_AGENT_DIR"])
    setEnv(key, undefined);

  const store = new HostStore(join(root, "host.db"));
  stores.push(store);
  await store.ready;
  await saveProviderAccountStyles(store, {
    claude: {
      default: { label: "Personal Default", kind: "personal" },
      "work-acct": { label: "Acme Work", kind: "work" },
      "signed-out-acct": { label: "Former Client", derivedKind: "work" },
    },
  });
  return { root, desktopData, store };
}

describe("usage RPC wiring, account styles/kinds, and ledger query", () => {
  it("applies custom styles, account kinds, and includes historical signed-out profiles on usage.rows.read", async () => {
    const { store } = await setupProfilesFixture();
    const roots = await providerAccountLogRoots(store);
    const claudeRoots = roots.filter((entry) => entry.provider === "claude");

    expect(claudeRoots.map((entry) => entry.accountId)).toEqual(
      expect.arrayContaining(["default", "work-acct", "signed-out-acct"]),
    );
    expect(claudeRoots.map((entry) => entry.accountId)).not.toContain("empty-old");

    const req = makeRpcRequest(HOST_USAGE_ROWS_METHOD, {
      sinceMs: Date.now() - 86_400_000,
    });
    await handleUsageRpc({ engine: { store } } as never, req);
    const result = req.result as UsageRowsResult;

    const byId = new Map(
      result.accounts
        .filter((account) => account.provider === "claude")
        .map((account) => [account.accountId, account]),
    );
    expect(byId.get("default")).toMatchObject({
      label: "Personal Default",
      kind: "personal",
    });
    expect(byId.get("work-acct")).toMatchObject({
      label: "Acme Work",
      kind: "work",
    });
    expect(byId.get("work-acct")?.rows[0]).toMatchObject({ input: 200, output: 20 });
    expect(byId.get("signed-out-acct")).toMatchObject({
      label: "Former Client",
      kind: "work",
    });
    expect(byId.get("signed-out-acct")?.rows[0]).toMatchObject({ input: 300, output: 30 });
    expect(byId.has("empty-old")).toBe(false);
  });

  it("validates usage.ledger.query params strictly", async () => {
    const store = new HostStore(":memory:");
    stores.push(store);
    await store.ready;
    const deps = { engine: { store } } as never;

    await expect(
      handleUsageRpc(deps, makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, {})),
    ).rejects.toThrow();
    await expect(
      handleUsageRpc(deps, makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, { sinceMs: -1 })),
    ).rejects.toThrow();
    await expect(
      handleUsageRpc(
        deps,
        makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, { sinceMs: 0, extra: true }),
      ),
    ).rejects.toThrow();
    await expect(
      handleUsageRpc(
        deps,
        makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, { sinceMs: 0, untilMs: 0 }),
      ),
    ).rejects.toThrow();
  });

  it("indexes CLI logs and serves rollups + sessions from usage.ledger.query with coalescing", async () => {
    const { store } = await setupProfilesFixture();
    const deps = { engine: { store } } as never;
    const sinceMs = Date.now() - 86_400_000;

    // Concurrent requests coalesce onto one refresh and return identical ledger data.
    const req1 = makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, { sinceMs });
    const req2 = makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, { sinceMs });
    await Promise.all([handleUsageRpc(deps, req1), handleUsageRpc(deps, req2)]);

    const res1 = req1.result as UsageLedgerQueryResult;
    const res2 = req2.result as UsageLedgerQueryResult;
    expect(res1.environmentId).toBe(store.environmentId);
    expect(res1.coverage.retentionDays).toBe(USAGE_LEDGER_RETENTION_DAYS);
    expect(res1.rollups.length).toBeGreaterThanOrEqual(3);
    expect(res2.rollups.length).toBe(res1.rollups.length);

    const workRollup = res1.rollups.find((row) => row.accountId === "work-acct");
    expect(workRollup).toMatchObject({
      provider: "claude",
      accountLabel: "Acme Work",
      accountKind: "work",
      input: 200,
      output: 20,
    });

    const signedOutRollup = res1.rollups.find((row) => row.accountId === "signed-out-acct");
    expect(signedOutRollup).toMatchObject({
      provider: "claude",
      accountLabel: "Former Client",
      accountKind: "work",
      input: 300,
      output: 30,
    });

    // Follow-up query within cooldown serves directly from SQLite and supports includeSessions=false.
    const req3 = makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, {
      sinceMs,
      includeSessions: false,
    });
    await handleUsageRpc(deps, req3);
    const res3 = req3.result as UsageLedgerQueryResult;
    expect(res3.sessions).toEqual([]);
    expect(res3.rollups.length).toBe(res1.rollups.length);
  });

  it("labels an unnamed profile cleanly and folds worktrees into registered projects", async () => {
    const { store, desktopData, root } = await setupProfilesFixture();
    const raw = "account-2910468d-e6d4-42be-afd4-a9b5ee27433e";
    const profile = join(desktopData, "provider-accounts", "claude", raw, "projects", "x");
    await mkdir(profile, { recursive: true });
    const repo = join(root, "repo");
    await mkdir(repo, { recursive: true });
    await store.addProject(repo, "repo");
    const worktree = join(
      root,
      ".bycoda",
      "worktrees",
      "repo",
      "feat-document-review-d4bd8befc6390e53",
    );
    await writeFile(
      join(profile, "s3.jsonl"),
      claudeLine(new Date(Date.now() - 3_600_000).toISOString(), "m-raw", 70, 7, worktree) + "\n",
    );

    const req = makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, {
      sinceMs: Date.now() - 86_400_000,
    });
    await handleUsageRpc({ engine: { store } } as never, req);
    const res = req.result as UsageLedgerQueryResult;
    const session = res.sessions.find((row) => row.accountId === raw);
    expect(session).toMatchObject({ accountLabel: "Account", project: repo, input: 70 });
    expect(res.rollups.every((row) => !row.accountLabel.startsWith("account-"))).toBe(true);
  });

  it("advertises usage.ledger.v1 alongside usage.rows.v1 in Host environment capabilities", async () => {
    const store = new HostStore(":memory:");
    stores.push(store);
    await store.ready;
    const runtime = createEnvironmentRuntime({
      engine: {
        store,
        orchestratorOn: false,
        operatorOn: false,
        supportsSteer: () => false,
        supportsItemStop: () => false,
      },
      providers: [],
      domainDispatcher: { methods: [] },
      webControl: undefined,
      mobileLan: { status: async () => undefined },
      mobileTailnet: { status: async () => undefined },
      tunnels: {
        publicPhoneUrls: () => [],
        publicHostUrl: () => undefined,
        publicHostOrigins: () => [],
      },
      buildIdentity: undefined,
      genericAcp: { list: async () => [] },
      managed: { exactGitRewind: { enabled: async () => false } },
      desktop: { live: { groupLock: { ready: () => false } } },
    } as never);
    const info = await runtime.environmentService.describe();
    expect(info.capabilities).toContain(HOST_USAGE_LEDGER_CAPABILITY);
    expect(info.capabilities).toContain("usage.rows.v1");
    expect(info.capabilities).toContain("usage.limits.read");
    expect(info.capabilities).toContain("usage.cost.read");
    expect(info.capabilities).toContain("usage.sessions.read");
  });

  it("serves persisted rollups first and coalesces the follow-up with the same scan", async () => {
    const { store } = await setupProfilesFixture();
    await store.db
      .prepare("INSERT OR REPLACE INTO usage_ledger_meta (key,value) VALUES ('last_indexed_at',?)")
      .run(String(Date.now() - 60000));
    const deps = { engine: { store } } as never;
    const params = { sinceMs: Date.now() - 86400000, includeSessions: false };
    const first = makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, params);
    await handleUsageRpc(deps, first);
    const second = makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, params);
    await handleUsageRpc(deps, second);
    expect((first.result as UsageLedgerQueryResult).coverage).toMatchObject({ refreshing: true });
    expect((second.result as UsageLedgerQueryResult).rollups.length).toBeGreaterThanOrEqual(3);
  });

  it("bounds wait time on ensureUsageLedgerFresh while allowing the background scan to finish", async () => {
    const { store } = await setupProfilesFixture();
    const deps = { engine: { store } } as never;
    const sinceMs = Date.now() - 86_400_000;

    // Zero wait budget kicks off the refresh in the background without blocking.
    await ensureUsageLedgerFresh(store, 0);

    // Waiting with a normal budget coalesces on the in-flight scan and serves complete rollups.
    const req = makeRpcRequest(HOST_USAGE_LEDGER_QUERY_METHOD, { sinceMs });
    await handleUsageRpc(deps, req);
    const res = req.result as UsageLedgerQueryResult;
    expect(res.rollups.length).toBeGreaterThanOrEqual(3);
    expect(res.rollups.find((row) => row.accountId === "work-acct")).toMatchObject({
      input: 200,
      output: 20,
    });
  });
});
