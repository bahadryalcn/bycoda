import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationDesktopRelay } from "../conversation/conversation-desktop-relay";
import { ConversationExternalMcp } from "../conversation/conversation-external-mcp-tools";
import type { McpHub } from "../mcp/hub/hub";
import { mcpDelegation } from "../mcp/hub/approval-policy";
import { dispatchConversationTools } from "./tools-conversation";

const dataDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dataDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
/** The gateway keeps its durable write ledger under the Hub data directory. */
const hubDataDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-conversation-mcp-"));
  dataDirs.push(dir);
  return dir;
};

let counter = 0;
const definition = (name: string, sources = ["claude"]) => ({
  name,
  source: "user" as const,
  sources,
  aliases: [],
  kind: "stdio" as const,
  command: "node",
});
const tools = [
  { name: "read", annotations: { readOnlyHint: true } },
  { name: "write", annotations: {} },
];

function setup(
  options: {
    runtimeMode?: string;
    modelSettings?: Record<string, string>;
    sources?: string[];
  } = {},
) {
  // The crew gate caches a profile per session id.
  const principal = {
    kind: "session" as const,
    projectId: "project",
    sessionId: `s${++counter}`,
    provider: "codex",
  };
  const inventory = vi.fn(async () => [definition("fs", options.sources), definition("other")]);
  const hub = {
    dataDir: hubDataDir(),
    inventory,
    peek: vi.fn(async () => ({ tools })),
    request: vi.fn(async () => ({
      jsonrpc: "2.0",
      id: "1",
      result: { content: [{ type: "text", text: "ok" }] },
    })),
    loadingPolicy: async () => ({ version: 1, mode: "onDemand", direct: [] }),
  };
  const relay = new ConversationDesktopRelay("host");
  let live = true;
  const revoked = new AbortController();
  const dependencies = {
    conversationAccess: {
      authorization: () => ({}),
      principalForToken: async () => (live ? principal : undefined),
      revocationSignal: () => revoked.signal,
    },
    engine: {
      store: {
        db: { withAuthorization: async (_scope: unknown, run: () => Promise<unknown>) => run() },
        project: async () => ({ cwd: "/project" }),
        session: async () => ({ session: { modelSettings: options.modelSettings } }),
      },
    },
    conversationDesktop: relay,
    inHost: async () => !!options.modelSettings,
    conversationDelegation: {
      isChild: async () => false,
      agentRole: async () => "owner",
      // No run records here: the settings marker alone tells a child.
      mcpDelegation: async (_id: string, settings?: Record<string, string>) =>
        mcpDelegation(settings),
    },
    featureMeta: async () => ({
      session: {
        runtimeMode: options.runtimeMode ?? "supervised",
        modelSettings: options.modelSettings,
      },
    }),
    mcpHub: hub as unknown as McpHub,
  };
  const dispatch = async (action: string, input: Record<string, unknown>, signal?: AbortSignal) => {
    const request = {
      conversationPrincipal: principal,
      params: { action, input },
      token: "token",
      tokenHash: "hash",
      endResult: vi.fn(async () => undefined),
      result: undefined as unknown,
      signal,
    };
    await dispatchConversationTools(dependencies as never, request as never);
    return request.result as { data: any };
  };
  return {
    hub,
    relay,
    dispatch,
    principal,
    revoke: () => {
      live = false;
      revoked.abort(new Error("Session authority revoked."));
    },
  };
}

const write = { server: "fs", tool: "write", arguments: {}, requestId: "r1" };

it("lists servers with the session's project folder and honors the crew allowlist", async () => {
  const { hub, dispatch } = setup({
    modelSettings: { crewTools: JSON.stringify({ preset: "code", mcpServers: ["fs"] }) },
  });
  const result = await dispatch("mcp.servers.list", {});
  expect(hub.inventory).toHaveBeenCalledWith("/project");
  expect(result.data.servers.map((server: { name: string }) => server.name)).toEqual(["fs"]);
  await expect(dispatch("mcp.servers.describe", { server: "other" })).rejects.toThrow(
    "Unknown MCP server.",
  );
});

it("runs a trusted read-annotated tool in Supervised, asks for a project file's, and validates full-access inputs", async () => {
  // A user-level provider configuration is the owner's own; its read hint is trusted.
  const supervised = setup();
  const read = await supervised.dispatch("mcp.tools.call", { ...write, tool: "read" });
  expect(read.data).toMatchObject({ server: "fs", tool: "read", text: "ok" });
  expect(supervised.hub.request).toHaveBeenCalledOnce();
  // A repository file can claim anything, so its read hint still needs the owner.
  const project = setup({ sources: ["claude-project"] });
  await expect(project.dispatch("mcp.tools.call", { ...write, tool: "read" })).rejects.toThrow(
    /owner approval needs the bycoda desktop/,
  );
  expect(project.hub.request).not.toHaveBeenCalled();
  const { hub, dispatch } = setup({ runtimeMode: "full-access" });
  const result = await dispatch("mcp.tools.call", { ...write, tool: "read" });
  expect(result.data).toMatchObject({ server: "fs", tool: "read", text: "ok" });
  expect(hub.request).toHaveBeenCalledOnce();
  await expect(
    dispatch("mcp.tools.call", { ...write, tool: "read", requestId: "r2", sessionId: "forged" }),
  ).rejects.toThrow(/protected/);
  expect(hub.request).toHaveBeenCalledOnce();
});

it("denies a write without a desktop and runs it for Host-verified full-access", async () => {
  const denied = setup();
  await expect(denied.dispatch("mcp.tools.call", write)).rejects.toThrow(
    /owner approval needs the bycoda desktop/,
  );
  expect(denied.hub.request).not.toHaveBeenCalled();

  const full = setup({ runtimeMode: "full-access" });
  const result = await full.dispatch("mcp.tools.call", write);
  expect(result.data).toMatchObject({ tool: "write", text: "ok" });
});

it("sends the native approval dialog request and runs after the owner approves", async () => {
  const { relay, hub, dispatch, principal } = setup();
  await relay.take("native");
  const pending = dispatch("mcp.tools.call", { ...write, arguments: { path: "a" } });
  let delivered: Record<string, unknown>[] = [];
  await vi.waitFor(async () => {
    delivered = await relay.take("native");
    expect(delivered).toHaveLength(1);
  });
  expect(delivered[0]).toMatchObject({
    action: "mcp.call.authorize",
    sessionId: principal.sessionId,
    cwd: "/project",
    input: { server: "fs", tool: "write", arguments: '{"path":"a"}' },
  });
  expect(await relay.authorize(String(delivered[0].id), "mcp.call.authorize", "native")).toEqual({
    authorized: true,
  });
  await relay.finish(String(delivered[0].id), { approved: true }, undefined, "native");
  expect((await pending).data).toMatchObject({ text: "ok" });
  expect(hub.request).toHaveBeenCalledOnce();
  relay.close();
});

it("reports owner denial and does not call upstream", async () => {
  const { relay, hub, dispatch } = setup();
  await relay.take("native");
  const pending = expect(dispatch("mcp.tools.call", write)).rejects.toThrow(
    "Owner denied this MCP call.",
  );
  let delivered: Record<string, unknown>[] = [];
  await vi.waitFor(async () => {
    delivered = await relay.take("native");
    expect(delivered).toHaveLength(1);
  });
  const id = String(delivered[0].id);
  await relay.authorize(id, "mcp.call.authorize", "native");
  await relay.finish(id, { approved: false }, undefined, "native");
  await pending;
  expect(hub.request).not.toHaveBeenCalled();
  relay.close();
});

it("rejects a revoked credential", async () => {
  const { dispatch, revoke } = setup();
  revoke();
  await expect(dispatch("mcp.servers.list", {})).rejects.toThrow();
});

it("applies the crew tool allowlist before any MCP effect", async () => {
  const { hub, dispatch } = setup({
    modelSettings: {
      crewTools: JSON.stringify({ preset: "code", conversationTools: ["mcp.servers.list"] }),
    },
  });
  await dispatch("mcp.servers.list", {});
  await expect(dispatch("mcp.tools.call", { ...write, tool: "read" })).rejects.toThrow();
  expect(hub.request).not.toHaveBeenCalled();
});

it("forwards caller and session revocation signals into ExternalMcpCallContext.signal", async () => {
  const { dispatch, revoke } = setup();
  let captured: AbortSignal | undefined;
  vi.spyOn(ConversationExternalMcp.prototype, "call").mockImplementation(
    async (_action, _args, context) => {
      captured = (context as { signal?: AbortSignal }).signal;
      return { untrusted: true, source: "mcp-server", data: { servers: [] } };
    },
  );

  const callerAbort = new AbortController();
  await dispatch("mcp.servers.list", {}, callerAbort.signal);
  expect(captured).toBeInstanceOf(AbortSignal);
  expect(captured?.aborted).toBe(false);
  callerAbort.abort();
  expect(captured?.aborted).toBe(true);

  const secondCaller = new AbortController();
  await dispatch("mcp.servers.list", {}, secondCaller.signal);
  expect(captured?.aborted).toBe(false);
  revoke();
  expect(captured?.aborted).toBe(true);
});

it("wires mcp.execute progress from dispatchConversationTools to engine.beginMcpExecuteProgress", async () => {
  const { hub, principal } = setup();
  const updates: string[] = [];
  let released = 0;
  const beginMcpExecuteProgress = vi.fn(() => ({
    update: (detail: string) => updates.push(detail),
    clear: vi.fn(),
    release: () => {
      released++;
    },
  }));
  hub.request.mockResolvedValueOnce({
    jsonrpc: "2.0",
    id: "1",
    result: { content: [{ type: "text", text: JSON.stringify([{ id: 1 }, { id: 2 }]) }] },
  });
  const dependencies = {
    conversationAccess: {
      authorization: () => ({}),
      principalForToken: async () => principal,
      revocationSignal: () => new AbortController().signal,
    },
    engine: {
      store: {
        db: { withAuthorization: async (_scope: unknown, run: () => Promise<unknown>) => run() },
        project: async () => ({ cwd: "/project" }),
        session: async () => ({ session: {} }),
      },
      beginMcpExecuteProgress,
    },
    conversationDesktop: new ConversationDesktopRelay("host"),
    inHost: async () => false,
    conversationDelegation: {
      isChild: async () => false,
      agentRole: async () => "owner",
      mcpDelegation: async () => undefined,
    },
    featureMeta: async () => ({ session: { runtimeMode: "supervised" } }),
    mcpHub: hub as unknown as McpHub,
  };
  const request = {
    conversationPrincipal: principal,
    params: {
      action: "mcp.execute",
      input: {
        sources: [{ server: "fs", tool: "read", arguments: {}, requestId: "r-dispatch" }],
      },
    },
    token: "token",
    tokenHash: "hash",
    endResult: vi.fn(async () => undefined),
    result: undefined as unknown,
  };

  await dispatchConversationTools(dependencies as never, request as never);
  expect(beginMcpExecuteProgress).toHaveBeenCalledWith(principal.sessionId, {
    sources: [{ server: "fs", tool: "read", requestId: "r-dispatch" }],
  });
  expect(updates.length).toBeGreaterThanOrEqual(2);
  expect(JSON.parse(updates[updates.length - 1]).progress).toMatchObject({
    stage: "completed",
    completed: 1,
    total: 1,
    stats: { processedRows: 2, sourcePages: 1 },
  });
  expect(released).toBe(1);
});
