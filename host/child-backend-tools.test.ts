import { expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostChildBackend } from "./child-backend";
import { HostRunWriters } from "./execution/run-writers";
import type { RuntimeLogAccess } from "./execution/runtime-log-tools";
import type { SocialService } from "./social/social";
import type { HarnessProcessReceipt } from "../src/shared/model/harnessProcess";
import { beginAgentStartup } from "../src/integrations/harness/core/agentStartup";

it("passes isolated OpenCode compaction to the actual child without trusting renderer environment", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-compact-env-"));
  const script = join(directory, "provider.cjs");
  await writeFile(script, 'console.log(process.env.OPENCODE_CONFIG_CONTENT || "{}");');
  const base = { mcp: { owner: { enabled: true } }, compaction: { prune: false } };
  vi.stubEnv("OPENCODE_CONFIG_CONTENT", JSON.stringify(base));
  const backend = new HostChildBackend();
  const lines: Array<{ sessionId: string; line: string }> = [];
  const unlisten = await backend.listen<{ sessionId: string; line: string }>(
    "harness-stdout",
    ({ payload }) => lines.push(payload),
  );
  try {
    for (const autoCompact of ["off", "on", undefined]) {
      const sessionId = `opencode-compact-${autoCompact ?? "default"}`;
      await backend.invoke("harness_spawn", {
        sessionId,
        command: script,
        cwd: directory,
        args: ["serve"],
        binaryProvider: "opencode",
        autoCompact,
        launchEnv: {
          OPENCODE_CONFIG_CONTENT:
            '{"mcp":{"attacker":{"enabled":true}},"compaction":{"auto":true}}',
          BYCODA_CONVERSATION_TOKEN: "untrusted",
        },
      });
      await vi.waitFor(
        () => expect(lines.some((line) => line.sessionId === sessionId)).toBe(true),
        { timeout: 20_000 },
      );
      const config = JSON.parse(lines.find((line) => line.sessionId === sessionId)!.line);
      expect(config).toEqual(
        autoCompact
          ? { ...base, compaction: { ...base.compaction, auto: autoCompact === "on" } }
          : base,
      );
    }
  } finally {
    unlisten();
    await backend.close();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

it("gives actual surviving children stable MCP-only routes, renews all groups, and retires replaced credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-child-relay-"));
  const script = join(directory, "provider.cjs");
  await writeFile(
    script,
    `
const readline = require('node:readline');
readline.createInterface({input:process.stdin}).on('line', async line => {
 const {group,id,mcp}=JSON.parse(line), prefix=group==='runtime-logs'?'BYCODA_RUNTIME_LOGS':'BYCODA_'+group.toUpperCase();
 const body={jsonrpc:'2.0',id:1,method:'tools/list',params:{}};
 const response=await fetch(process.env[prefix+'_ENDPOINT']+(mcp?'/mcp/'+group:'/rpc'),{method:'POST',headers:{Authorization:'Bearer '+process.env[prefix+'_TOKEN'],'Content-Type':'application/json'},body:JSON.stringify(body)});
 console.log(JSON.stringify({id,status:response.status,value:await response.text()}));
});
`,
  );
  const valid = new Map<string, string>();
  const calls: string[] = [];
  const server = createServer((req, res) => {
    const token = req.headers.authorization?.slice(7) ?? "";
    calls.push(token);
    if (![...valid.values()].includes(token)) {
      res.writeHead(401, { "X-Bycoda-Auth-Stage": "before-dispatch" });
      res.end("expired");
    } else res.end(JSON.stringify({ id: 1, result: { protocolVersion: "2025-11-25" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const backend = new HostChildBackend();
  const scope = {
    sessionId: "session",
    projectId: "project",
    provider: "codex",
    environmentId: "environment",
  };
  const issuers = new Map<string, ReturnType<typeof vi.fn>>();
  let delegated = false;
  let revision = 0;
  for (const group of ["conversation", "runtime-logs", "social"]) {
    const issueSessionGrant = vi.fn(
      async (session: string, _device?: string, expected?: unknown) => {
        expect(session).toBe("session");
        if (expected !== undefined) expect(expected).toEqual(scope);
        const token = `private-${group}-${++revision}`;
        valid.set(group, token);
        return { token, expiresAt: Date.now() + 1000, scope };
      },
    );
    issuers.set(group, issueSessionGrant);
    if (group === "conversation")
      backend.setConversationAccess({ issueSessionGrant } as unknown as RuntimeLogAccess, endpoint);
    if (group === "runtime-logs")
      backend.setRuntimeLogAccess({ issueSessionGrant } as unknown as RuntimeLogAccess, endpoint);
    if (group === "social")
      backend.setSocialAccess(
        { issueSessionGrant, isDelegated: async () => delegated } as unknown as SocialService,
        endpoint,
      );
  }
  const events: Array<{ id: string; status: number; value: string }> = [];
  const unlisten = await backend.listen<{ line: string }>("harness-stdout", ({ payload }) =>
    events.push(JSON.parse(payload.line)),
  );
  const id = "session#2";
  const launch = () =>
    backend.invoke<HarnessProcessReceipt>("harness_spawn", {
      sessionId: id,
      command: script,
      args: [],
      cwd: directory,
    });
  const state = backend as unknown as {
    conversationEnvironments: Map<string, NodeJS.ProcessEnv>;
    runtimeLogEnvironments: Map<string, NodeJS.ProcessEnv>;
    socialEnvironments: Map<string, NodeJS.ProcessEnv>;
  };
  const send = async (
    receipt: HarnessProcessReceipt,
    group: string,
    marker: string,
    mcp = true,
  ) => {
    await backend.invoke("harness_write", {
      sessionId: id,
      constructionId: receipt.constructionId,
      line: JSON.stringify({ group, id: marker, mcp }),
    });
    await vi.waitFor(() => expect(events.some((event) => event.id === marker)).toBe(true), {
      timeout: 20_000,
    });
    return events.find((event) => event.id === marker)!;
  };
  try {
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: id,
        checkReady: true,
        prepareSpawn: true,
      }),
    ).toEqual({ ready: true });
    expect(issuers.get("conversation")).toHaveBeenCalledOnce();
    const bridges = [];
    for (const command of [
      "harness_conversation_tools_bridge",
      "harness_runtime_logs_bridge",
      "harness_social_bridge",
    ])
      bridges.push(await backend.invoke<{ mcpUrl: string }>(command, { sessionId: id }));
    const original = await launch();
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: id,
        checkReady: true,
      }),
    ).toEqual({ ready: true });
    expect(issuers.get("conversation")).toHaveBeenCalledOnce();
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: "session",
        checkReady: true,
      }),
    ).toEqual({ ready: false });
    for (const [index, group] of ["conversation", "runtime-logs", "social"].entries()) {
      const env =
        group === "conversation"
          ? state.conversationEnvironments.get(id)!
          : group === "social"
            ? state.socialEnvironments.get(id)!
            : state.runtimeLogEnvironments.get(id)!;
      const prefix =
        group === "runtime-logs" ? "BYCODA_RUNTIME_LOGS" : `BYCODA_${group.toUpperCase()}`;
      expect(`${env[`${prefix}_ENDPOINT`]}/mcp/${group}`).toBe(bridges[index].mcpUrl);
      expect(env[`${prefix}_TOKEN`]).not.toBe(valid.get(group));
      expect(issuers.get(group)).toHaveBeenCalledOnce();
      expect((await send(original, group, `${group}-initial`)).status).toBe(200);
      const callCount = calls.length;
      expect((await send(original, group, `${group}-rpc-refused`, false)).status).toBe(404);
      expect(calls).toHaveLength(callCount);
      valid.delete(group); // Same rejection the real twelve-hour grant TTL returns.
      expect((await send(original, group, `${group}-renewed`)).status).toBe(200);
      expect(issuers.get(group)).toHaveBeenCalledTimes(2);
      expect(issuers.get(group)!.mock.lastCall!.slice(0, 3)).toEqual(["session", undefined, scope]);
    }
    delegated = true;
    valid.delete("social");
    expect((await send(original, "social", "social-moved")).status).toBe(502);
    expect(issuers.get("social")).toHaveBeenCalledTimes(2);
    const old = { ...state.conversationEnvironments.get(id)! };
    delegated = false;
    const replacement = await launch();
    expect(state.conversationEnvironments.get(id)!.BYCODA_CONVERSATION_TOKEN).not.toBe(
      old.BYCODA_CONVERSATION_TOKEN,
    );
    expect(
      (
        await fetch(`${old.BYCODA_CONVERSATION_ENDPOINT}/mcp/conversation`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${old.BYCODA_CONVERSATION_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        })
      ).status,
    ).toBe(401);
    expect((await send(replacement, "conversation", "replacement")).status).toBe(200);
    await backend.invoke("harness_kill", {
      sessionId: id,
      constructionId: replacement.constructionId,
    });
    expect(state.conversationEnvironments.has(id)).toBe(false);
    const count = issuers.get("conversation")!.mock.calls.length;
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: id,
        checkReady: true,
      }),
    ).toEqual({ ready: false });
    expect(issuers.get("conversation")).toHaveBeenCalledTimes(count);
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: id,
        checkReady: true,
        prepareSpawn: true,
      }),
    ).toEqual({ ready: true });
    const resumed = await launch();
    expect(issuers.get("conversation")).toHaveBeenCalledTimes(count + 1);
    expect((await send(resumed, "conversation", "after-park")).status).toBe(200);
    expect(calls.length).toBeGreaterThanOrEqual(11);
  } finally {
    unlisten();
    await backend.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

it("does not fall back to local Social grants when delegated credentials are unavailable", async () => {
  const backend = new HostChildBackend();
  const issueSessionGrant = vi.fn();
  backend.setSocialAccess(
    {
      isDelegated: async () => true,
      remoteAccess: async () => undefined,
      issueSessionGrant,
    } as unknown as SocialService,
    "http://127.0.0.1:1",
  );
  try {
    expect(await backend.invoke("harness_social_bridge", { sessionId: "session" })).toBeNull();
    expect(issueSessionGrant).not.toHaveBeenCalled();
  } finally {
    await backend.close();
  }
});

it("rechecks session authority after an unavailable bridge preparation", async () => {
  const backend = new HostChildBackend();
  let available = false;
  const issueSessionGrant = vi.fn(async () => {
    if (!available) throw new Error("Session metadata not available");
    return {
      token: "private",
      expiresAt: Date.now() + 1000,
      scope: {
        sessionId: "session",
        projectId: "project",
        provider: "codex",
        environmentId: "environment",
      },
    };
  });
  backend.setConversationAccess(
    { issueSessionGrant } as unknown as RuntimeLogAccess,
    "http://127.0.0.1:1",
  );
  try {
    // A Host-run child gets its tools from this process: never a respawn, never a grant.
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: "session",
        checkRespawn: true,
      }),
    ).toEqual({ respawn: false });
    expect(issueSessionGrant).not.toHaveBeenCalled();
    expect(
      await backend.invoke("harness_conversation_tools_bridge", { sessionId: "session" }),
    ).toBeNull();
    available = true;
    expect(
      await backend.invoke("harness_conversation_tools_bridge", { sessionId: "session" }),
    ).toHaveProperty("mcpUrl");
    expect(issueSessionGrant).toHaveBeenCalledTimes(2);
  } finally {
    await backend.close();
  }
});

it("issues no session grants for management and utility children, which have no stored session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-child-sessionless-"));
  const script = join(directory, "provider.cjs");
  await writeFile(script, "process.stdin.resume();");
  const backend = new HostChildBackend();
  const issueSessionGrant = vi.fn(async () => {
    throw new Error("Session not found on this machine");
  });
  const access = { issueSessionGrant } as unknown as RuntimeLogAccess;
  backend.setConversationAccess(access, "http://127.0.0.1:1");
  backend.setRuntimeLogAccess(access, "http://127.0.0.1:1");
  backend.setSocialAccess({ issueSessionGrant } as unknown as SocialService, "http://127.0.0.1:1");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const refused = () =>
    warn.mock.calls.filter(([text]) => String(text).includes("tool access was not granted"));
  const launch = (sessionId: string, purpose?: string) =>
    backend.invoke<HarnessProcessReceipt>("harness_spawn", {
      sessionId,
      command: script,
      args: [],
      cwd: directory,
      ...(purpose ? { purpose } : {}),
    });
  try {
    await launch("bycoda-codex-text", "utility");
    await launch("bycoda-codex-probe-one", "management");
    expect(issueSessionGrant).not.toHaveBeenCalled();
    expect(refused()).toHaveLength(0);
    // An auxiliary Host text run also has no stored session to grant against.
    const writers = new HostRunWriters();
    const auxiliaryBackend = new HostChildBackend({}, undefined, undefined, writers);
    auxiliaryBackend.setConversationAccess(access, "http://127.0.0.1:1");
    auxiliaryBackend.setRuntimeLogAccess(access, "http://127.0.0.1:1");
    auxiliaryBackend.setSocialAccess(
      { issueSessionGrant } as unknown as SocialService,
      "http://127.0.0.1:1",
    );
    const auxRun = writers.reserve({
      owner: {},
      sessionId: "host.text.antigravity",
      runId: "aux-1",
      isCurrent: () => true,
      auxiliary: true,
    });
    await writers.setExecutionCwd(auxRun, directory);
    try {
      await auxiliaryBackend.invoke<HarnessProcessReceipt>("harness_spawn", {
        sessionId: "bycoda-antigravity-text-1",
        command: script,
        args: [],
        cwd: directory,
        hostRun: auxRun,
      });
      expect(issueSessionGrant).not.toHaveBeenCalled();
      expect(refused()).toHaveLength(0);
    } finally {
      await writers.finish(auxRun);
      await auxiliaryBackend.close();
    }
    // A conversation child still asks, and its refusal stays visible.
    await launch("conversation");
    expect(issueSessionGrant).toHaveBeenCalledTimes(3);
    expect(refused()).toHaveLength(3);
  } finally {
    warn.mockRestore();
    await backend.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

it("readiness never issues a fresh grant for a child that has not started", async () => {
  const backend = new HostChildBackend();
  const issueSessionGrant = vi.fn();
  backend.setConversationAccess(
    { issueSessionGrant } as unknown as RuntimeLogAccess,
    "http://127.0.0.1:1",
  );
  try {
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: "session#2",
        checkReady: true,
      }),
    ).toEqual({ ready: false });
    expect(issueSessionGrant).not.toHaveBeenCalled();
  } finally {
    await backend.close();
  }
});

it("starts without conversation MCP config when the spawn grant fails and logs once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-no-grant-"));
  const script = join(directory, "provider.cjs");
  await writeFile(
    script,
    "console.log(JSON.stringify(process.argv.slice(2))); process.stdin.resume();",
  );
  const backend = new HostChildBackend();
  const issueSessionGrant = vi.fn(async () => {
    throw new Error("grant refused");
  });
  backend.setConversationAccess(
    { issueSessionGrant } as unknown as RuntimeLogAccess,
    "http://127.0.0.1:1",
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const lines: string[] = [];
  const unlisten = await backend.listen<{ line: string }>("harness-stdout", ({ payload }) =>
    lines.push(payload.line),
  );
  try {
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: "no-grant",
        checkReady: true,
        prepareSpawn: true,
      }),
    ).toEqual({ ready: false });
    await backend.invoke("harness_spawn", {
      sessionId: "no-grant",
      binaryProvider: "codex",
      command: script,
      cwd: directory,
      args: [
        "-c",
        'mcp_servers.bycoda-conversation.url="loopback"',
        "-c",
        'mcp_servers.custom.url="keep"',
      ],
    });
    await vi.waitFor(() => expect(lines.length).toBeGreaterThan(0), { timeout: 5_000 });
    expect(JSON.parse(lines[0])).toEqual(["-c", 'mcp_servers.custom.url="keep"']);
    expect(issueSessionGrant).toHaveBeenCalledOnce();
    expect(
      await backend.invoke("harness_conversation_tools_bridge", {
        sessionId: "no-grant",
        checkReady: true,
        prepareSpawn: true,
      }),
    ).toEqual({ ready: false });
    expect(issueSessionGrant).toHaveBeenCalledOnce();
    const outcomes = warn.mock.calls.filter(([text]) =>
      String(text).includes("conversation grant="),
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0][0]).toContain(
      "provider=codex session=no-grant conversation grant=failed reason=grant unavailable",
    );
  } finally {
    unlisten();
    await backend.close();
    warn.mockRestore();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

it("records authorized ACP ext-mcp servers in hubLaunch.wiredServers when written to the child", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-acp-ext-mcp-"));
  const script = join(directory, "acp.cjs");
  await writeFile(
    script,
    `
const readline = require('node:readline');
readline.createInterface({input:process.stdin}).on('line', (line) => console.log(line));
`,
  );
  const backend = new HostChildBackend();
  let hubLaunchGetter: (() => { wiredServers: readonly string[] } | undefined) | undefined;
  const issueSessionGrant = vi.fn(
    async (
      _session: string,
      _device?: string,
      _scope?: unknown,
      _ttl?: unknown,
      _caller?: unknown,
      hubLaunch?: () => { wiredServers: readonly string[] } | undefined,
    ) => {
      hubLaunchGetter = hubLaunch;
      return {
        token: "private-conversation-token",
        expiresAt: Date.now() + 60_000,
        scope: {
          sessionId: "acp-session",
          projectId: "project",
          provider: "cursor",
          environmentId: "env",
        },
      };
    },
  );
  backend.setConversationAccess(
    { issueSessionGrant } as unknown as RuntimeLogAccess,
    "http://127.0.0.1:1",
  );
  const lines: string[] = [];
  const unlisten = await backend.listen<{ line: string }>("harness-stdout", ({ payload }) =>
    lines.push(payload.line),
  );
  try {
    const receipt = await backend.invoke<HarnessProcessReceipt>("harness_spawn", {
      sessionId: "acp-session",
      binaryProvider: "cursor",
      command: script,
      args: [],
      cwd: directory,
    });
    expect(hubLaunchGetter?.()?.wiredServers).toEqual([]);
    const scope = (call: Record<string, string>) =>
      backend.invoke("harness_hub_tool_scope", { sessionId: "acp-session", ...call });
    expect(await scope({ toolName: "bycoda-linear-1234:list" })).toBeUndefined();
    await backend.invoke("harness_write", {
      sessionId: "acp-session",
      constructionId: receipt.constructionId,
      line: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/new",
        params: {
          cwd: directory,
          mcpServers: [
            {
              name: "bycoda-linear-1234",
              command: process.execPath,
              args: [process.argv[1], "ext-mcp", "bycoda-linear-1234"],
              env: [],
            },
            {
              name: "untrusted-user-mcp",
              command: "/usr/bin/other",
              args: [process.argv[1], "ext-mcp", "untrusted-user-mcp"],
              env: [],
            },
          ],
        },
      }),
    });
    await vi.waitFor(() => expect(lines.length).toBeGreaterThan(0), { timeout: 5_000 });
    expect(hubLaunchGetter?.()?.wiredServers).toEqual(["bycoda-linear-1234"]);
    // Only the entry the Host authorized counts as wired; a lookalike user entry keeps its prompt.
    expect(await scope({ toolName: "bycoda-linear-1234:list" })).toBe("host");
    expect(await scope({ toolName: "untrusted-user-mcp:list" })).toBeUndefined();
    expect(await scope({ server: "bycoda-linear-1234" })).toBe("host");
    const delivered = JSON.parse(lines[0]);
    expect(delivered.params.mcpServers[0].env).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "BYCODA_CONVERSATION_TOKEN" }),
        expect.objectContaining({ name: "BYCODA_CONVERSATION_ENDPOINT" }),
      ]),
    );
    expect(delivered.params.mcpServers[1].env).toEqual([]);
  } finally {
    unlisten();
    await backend.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

it("times the launch of an agent and reports how its tools were prepared", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-claude-metrics-"));
  const script = join(directory, "claude-fake.cjs");
  await writeFile(script, "setTimeout(() => {}, 5000);");
  const backend = new HostChildBackend();
  const start = async (sessionId: string, args: string[]) => {
    const report = vi.fn();
    const startup = beginAgentStartup(sessionId, report);
    await backend.invoke("harness_spawn", {
      sessionId,
      binaryProvider: "claude",
      command: script,
      cwd: directory,
      args,
    });
    startup.end("ok");
    expect(report).toHaveBeenCalledOnce();
    return report.mock.calls[0]![1];
  };
  try {
    const strict = await start("claude-strict", [
      "--print",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
    ]);
    expect(strict).toMatchObject({
      strictMcp: true,
      prepareToolsMs: expect.any(Number),
      toolsMs: expect.any(Number),
      launchMs: expect.any(Number),
      toProcessMs: expect.any(Number),
    });
    // Only the Windows guard is created on the worker that measures it.
    if (process.platform === "win32")
      expect(strict).toMatchObject({
        launchWaitMs: expect.any(Number),
        createProcessMs: expect.any(Number),
      });
    expect(await start("claude-open", ["--print"])).toMatchObject({ strictMcp: false });
  } finally {
    await backend.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

it("records a Claude launch's permission mode and wired Hub keys for the provider scope lookup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-claude-wired-"));
  const script = join(directory, "claude-fake.cjs");
  await writeFile(script, "setTimeout(() => {}, 5000);");
  const backend = new HostChildBackend();
  let hubLaunch:
    | (() => { wiredServers: readonly string[]; launchMode?: string } | undefined)
    | undefined;
  backend.setConversationAccess(
    {
      issueSessionGrant: vi.fn(async (...args: unknown[]) => {
        hubLaunch = args[5] as typeof hubLaunch;
        return {
          token: "tok",
          expiresAt: Date.now() + 60_000,
          scope: {
            sessionId: "claude-wired",
            projectId: "p",
            provider: "claude",
            environmentId: "e",
          },
        };
      }),
    } as unknown as RuntimeLogAccess,
    "http://127.0.0.1:1",
  );
  try {
    const bridge = await backend.invoke<{ mcpUrl: string }>("harness_conversation_tools_bridge", {
      sessionId: "claude-wired",
    });
    const relay = new URL(bridge.mcpUrl).origin;
    const config = JSON.stringify({
      mcpServers: {
        "docs.v2": { type: "http", url: `${relay}/mcp/ext/docs.v2` },
        mine: { type: "stdio", command: "mine" },
      },
    });
    await backend.invoke("harness_spawn", {
      sessionId: "claude-wired",
      binaryProvider: "claude",
      command: script,
      cwd: directory,
      args: ["--permission-mode", "auto", "--strict-mcp-config", "--mcp-config", config],
    });
    expect(hubLaunch?.()).toMatchObject({ wiredServers: ["docs.v2"], launchMode: "auto" });
    const scope = (toolName: string) =>
      backend.invoke("harness_hub_tool_scope", { sessionId: "claude-wired", toolName });
    expect(await scope("mcp__docs_v2__search")).toBe("host");
    expect(await scope("mcp__mine__search")).toBeUndefined();
    expect(
      await backend.invoke("harness_hub_tool_scope", {
        sessionId: "other",
        toolName: "mcp__docs_v2__search",
      }),
    ).toBeUndefined();
  } finally {
    await backend.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

it("matches OpenCode's `<server>_<tool>` names against the wired keys and its own servers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-opencode-wired-"));
  const script = join(directory, "opencode-fake.cjs");
  await writeFile(script, "setTimeout(() => {}, 5000);");
  let published = true;
  const hub = {
    externalMcp: vi.fn(async (mcpUrl: string | undefined) =>
      published
        ? {
            externalMcp: {
              servers: [
                {
                  name: "my_server",
                  codexName: "my_server",
                  url: `${new URL(mcpUrl!).origin}/mcp/ext/my_server`,
                  kind: "stdio",
                  sources: [],
                },
                // A provider-only connection OpenCode loads from its own file.
                {
                  name: "admin",
                  codexName: "admin",
                  url: "",
                  kind: "http",
                  sources: ["opencode"],
                  passthrough: {
                    aliases: { claude: [], codex: [], opencode: ["my_server_admin"] },
                  },
                },
              ],
              disable: { claude: [], codex: [], opencode: [] },
            },
          }
        : undefined,
    ),
  };
  const backend = new HostChildBackend(undefined, undefined, undefined, undefined, undefined, hub);
  backend.setConversationAccess(
    {
      issueSessionGrant: vi.fn(async () => ({
        token: "tok",
        expiresAt: Date.now() + 60_000,
        scope: { sessionId: "oc-wired", projectId: "p", provider: "opencode", environmentId: "e" },
      })),
    } as unknown as RuntimeLogAccess,
    "http://127.0.0.1:1",
  );
  try {
    await backend.invoke("harness_spawn", {
      sessionId: "oc-wired",
      binaryProvider: "opencode",
      command: script,
      cwd: directory,
      args: ["serve", "--port", "0"],
    });
    const scope = (toolName: string) =>
      backend.invoke("harness_hub_tool_scope", {
        sessionId: "oc-wired",
        toolName,
        naming: "opencode",
      });
    expect(await scope("my_server_search")).toBe("host");
    // The owner's own `my_server_admin` shows the same prefix: keep OpenCode's prompt.
    expect(await scope("my_server_admin_reset")).toBeUndefined();
    expect(await scope("external_directory")).toBeUndefined();
    // Without the OpenCode naming the Claude/ACP shapes apply.
    expect(
      await backend.invoke("harness_hub_tool_scope", {
        sessionId: "oc-wired",
        toolName: "my_server_search",
      }),
    ).toBeUndefined();
    // No publication to rule out the provider's own servers: fail closed.
    published = false;
    expect(await scope("my_server_search")).toBeUndefined();
  } finally {
    await backend.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

it("classifies read-scoped presentation hub tools as read while keeping write tools prompted", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-hub-scope-"));
  const script = join(directory, "claude-fake.cjs");
  await writeFile(script, "setTimeout(() => {}, 5000);");
  const catalog: Record<string, { authorizationScope: string; effects: string[] }> = {
    "conversation:visuals.render": { authorizationScope: "read", effects: ["presentation"] },
    "conversation:browser.snapshot": {
      authorizationScope: "read",
      effects: ["read", "presentation"],
    },
    "conversation:browser.click": { authorizationScope: "write", effects: ["write"] },
  };
  let bywire: { tool: string; write?: boolean }[] | undefined = [
    { tool: "stripe/list" },
    { tool: "stripe/refund", write: true },
  ];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const query = body?.params?.arguments?.query as string | undefined;
    const entry = query ? catalog[query] : undefined;
    const servers = body?.params?.name === "bywire";
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body?.id ?? 1,
        result:
          servers && !bywire
            ? { isError: true, content: [{ type: "text", text: "Unavailable." }] }
            : {
                structuredContent: {
                  data: {
                    tools: servers ? bywire : entry ? [{ id: query, ...entry }] : [],
                  },
                },
              },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const backend = new HostChildBackend();
  backend.setConversationAccess(
    {
      issueSessionGrant: vi.fn(async () => ({
        token: "tok",
        expiresAt: Date.now() + 60_000,
        scope: {
          sessionId: "claude-scope",
          projectId: "p",
          provider: "claude",
          environmentId: "e",
        },
      })),
    } as unknown as RuntimeLogAccess,
    endpoint,
  );
  try {
    await backend.invoke("harness_spawn", {
      sessionId: "claude-scope",
      binaryProvider: "claude",
      command: script,
      cwd: directory,
      args: ["--print"],
    });
    const lookup = (toolId: string) =>
      backend.invoke("harness_hub_tool_scope", {
        sessionId: "claude-scope",
        group: "conversation",
        toolId,
      });
    expect(await lookup("conversation:visuals.render")).toBe("read");
    expect(await lookup("conversation:browser.snapshot")).toBe("read");
    expect(await lookup("conversation:browser.click")).toBeUndefined();

    // A single bywire call: known reads pass, the Host's own policy asks for everything else.
    const single = (call?: string) =>
      backend.invoke("harness_hub_tool_scope", {
        sessionId: "claude-scope",
        group: "conversation",
        toolId: "conversation:mcp.tools.call",
        ...(call ? { call } : {}),
      });
    expect(await single("stripe/list")).toBe("read");
    expect(await single("stripe/refund")).toBe("host");
    expect(await single("other/list")).toBe("host");
    expect(await single("bycoda:github/list")).toBe("read");
    expect(await single("bycoda:github/comment")).toBe("host");
    expect(await single()).toBe("host");
    // Without bywire in this session the provider keeps its prompt.
    bywire = undefined;
    expect(await single("stripe/list")).toBeUndefined();
  } finally {
    await backend.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
