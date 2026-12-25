import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import {
  HUB_CALL,
  HUB_DESCRIBE,
  HUB_SEARCH,
  hubCoreTools,
  managedExternalTool,
  type ManagedTool,
} from "../../conversation/tool-management";
import { DELEGATION_PARENT_KEY } from "../../../src/shared/model/host-contracts/delegation";
import { executionPlanSchema } from "../hub/execution-plan";
import { byfuseTool } from "./byfuse";
import { McpJsonRpc } from "./json-rpc";
import type { McpAdmission, McpReject } from "./request-gate";

const TOKEN = "t".repeat(43);

function makeRequest(body: unknown, headers: Record<string, string | string[] | undefined> = {}) {
  const emitter = new EventEmitter() as IncomingMessage;
  emitter.headers = headers;
  emitter.resume = vi.fn(() => emitter);
  queueMicrotask(() => {
    emitter.emit("data", Buffer.from(JSON.stringify(body), "utf8"));
    emitter.emit("end");
  });
  return emitter;
}

function makeResponse() {
  const emitter = new EventEmitter() as ServerResponse & {
    statusCode: number;
    body: string;
    headers: Record<string, string>;
  };
  emitter.statusCode = 200;
  emitter.body = "";
  emitter.headers = {};
  Object.defineProperty(emitter, "writableEnded", { writable: true, value: false });
  emitter.destroyed = false;
  emitter.setHeader = vi.fn((name: string, value: string | number | readonly string[]) => {
    emitter.headers[name.toLowerCase()] = String(value);
    return emitter;
  }) as unknown as typeof emitter.setHeader;
  emitter.writeHead = vi.fn((status: number) => {
    emitter.statusCode = status;
    return emitter;
  }) as unknown as typeof emitter.writeHead;
  emitter.end = vi.fn((chunk?: string | Buffer) => {
    if (chunk !== undefined) emitter.body += String(chunk);
    (emitter as { writableEnded: boolean }).writableEnded = true;
    return emitter;
  }) as unknown as typeof emitter.end;
  return emitter;
}

function makeTools(): ManagedTool[] {
  const base = {
    family: "demo",
    summary: "summary",
    inputSchema: { type: "object", properties: {} },
    description: "desc",
    annotations: { readOnlyHint: true },
    authorizationScope: "read" as const,
    fingerprint: "fp",
    supported: true,
    authorization: {
      legacyScope: "read" as const,
      requirement: "existing-host-gates" as const,
    },
    effects: ["read" as const],
    retry: {
      mode: "safe-read" as const,
      persistence: "none" as const,
      identityFields: [],
      instruction: "",
    },
    preconditions: [],
    invalidates: [],
    readback: [],
    cancellation: [],
    presentation: "none" as const,
    capability: { state: "available" as const, evidence: null },
  };
  return [
    managedExternalTool("demo", { name: "save" }, "write", false),
    {
      ...base,
      id: "external:demo:look",
      group: "external",
      action: "mcp.tools.call",
      name: "conversation_mcp_tools_call",
      external: { server: "demo", tool: "look" },
    },
    {
      ...base,
      id: "conversation:mcp.execute",
      group: "conversation",
      action: "mcp.execute",
      name: "conversation_mcp_execute",
    },
  ];
}

function makeHarness(options?: {
  principal?: Record<string, unknown>;
  grant?: Record<string, unknown>;
  modelSettings?: Record<string, string>;
  tools?: ManagedTool[];
  delegateModelCount?: () => Promise<number>;
}) {
  const tools = options?.tools ?? makeTools();
  const identity = vi.fn(async () => ({
    principal:
      options && "principal" in options
        ? options.principal
        : { kind: "session", sessionId: "s1", projectId: "p1" },
    ...(options?.grant ? { grant: options.grant } : {}),
  }));
  const hubCatalog = vi.fn(async () => ({
    tools,
    connections: [] as { id: string; name: string; indexed: boolean; toolCount: number }[],
    projectId: "p1",
    byfuseAllowed: true,
  }));
  const dispatch = vi.fn(
    async (
      _s: unknown,
      _id: unknown,
      _g: unknown,
      _t: unknown,
      _gr: unknown,
      _target: unknown,
      _call: unknown,
      _coding: unknown,
      _signal?: AbortSignal,
    ) => ({
      content: [{ type: "text", text: JSON.stringify({ data: { rows: [] } }) }],
    }),
  );
  const rpc = new McpJsonRpc(
    {
      store: {
        session: vi.fn(async () =>
          options?.modelSettings
            ? { session: { modelSettings: options.modelSettings } }
            : undefined,
        ),
      } as never,
      delegateModelCount: options?.delegateModelCount,
      redactProjectResult: undefined,
      conversationAccess: undefined as never,
      runtimeLogAccess: undefined as never,
    },
    { identity, hubCatalog } as never,
    { dispatch } as never,
    { observe: vi.fn() } as never,
  );
  const call = async (
    body: unknown,
    headers: Record<string, string | string[] | undefined> = {},
  ) => {
    const request = makeRequest(body, headers);
    const response = makeResponse();
    const admission: McpAdmission = {
      token: TOKEN,
      selected: "conversation",
      allowed: ["conversation"],
      maxBytes: 1024 * 1024,
      release: vi.fn(),
    };
    const reject: McpReject = (status, message) => {
      response.writeHead(status).end(JSON.stringify({ error: message }));
      return true;
    };
    await rpc.handle(request, response, {} as Server, admission, reject);
    return {
      status: response.statusCode,
      body: response.body ? JSON.parse(response.body) : undefined,
      raw: response.body,
    };
  };
  return { rpc, call, hubCatalog, dispatch };
}

describe("McpJsonRpc transform offset continuation and session cancellation", () => {
  it("answers initialize without the listing when the MCP inventory is too slow", async () => {
    const h = makeHarness();
    h.hubCatalog.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const pending = h.call({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      // The stdio proxy reports a failed server after 5 seconds.
      await vi.advanceTimersByTimeAsync(4_000);
      expect((await pending).body.result.serverInfo.name).toBe("bycoda-conversation");
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes ByFuse to the authorized plan without external discovery", async () => {
    const h = makeHarness();
    const reads = { orders: { server: "demo", tool: "look", path: "items" } };
    const run = (args: object) =>
      h.call({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "byfuse", arguments: args },
      });
    await run({ reads, groupBy: "kind" });
    expect(h.hubCatalog).toHaveBeenCalledWith(expect.anything(), undefined, false);
    expect(h.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      1,
      "conversation",
      TOKEN,
      undefined,
      expect.objectContaining({ id: "conversation:mcp.execute" }),
      expect.objectContaining({
        input: {
          sources: [
            {
              ...reads.orders,
              arguments: {},
              collectCursor: true,
              stream: true,
              countBy: "kind",
              requestId: expect.any(String),
            },
          ],
        },
      }),
      true,
      expect.anything(),
      "byfuse",
    );
    for (const args of [
      {
        reads: { ...reads, other: { server: "another", tool: "look" } },
        code: "m=>1",
        arguments: { state: "open" },
      },
      { reads, id: "conversation:mcp.apply" },
      { reads, offset: 20 },
      { reads, cachedOnly: true },
    ]) {
      expect((await run(args)).body.result.isError).toBe(true);
    }
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    await run({ reads, code: "m=>m.orders()", arguments: { state: "open" } });
    expect(h.dispatch.mock.calls.at(-1)?.[6]).toMatchObject({
      input: {
        program: { reads: { orders: { ...reads.orders, fixedArguments: { state: "open" } } } },
      },
    });
  });

  it("keeps live tools/list clean of dynamic Reads bloat and marks byfuseRead on connection describe only when permitted", async () => {
    const parent = makeHarness();
    parent.hubCatalog.mockResolvedValue({
      tools: makeTools(),
      connections: [{ id: "external:demo", name: "demo", indexed: true, toolCount: 2 }],
      projectId: "p1",
      byfuseAllowed: true,
    });
    const listed = await parent.call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(parent.hubCatalog).toHaveBeenCalledWith(expect.any(Map), undefined, false);
    expect(listed.body.result.tools).toEqual([...hubCoreTools(), byfuseTool]);

    const indexed = await parent.call({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: HUB_DESCRIBE, arguments: { ids: ["external:demo"] } },
    });
    const externalTools = indexed.body.result.structuredContent.data.tools as Array<{
      id: string;
      byfuseRead?: string;
    }>;
    expect(externalTools.find((tool) => tool.id === "external:demo:look")?.byfuseRead).toBe(
      "demo/look",
    );
    expect(externalTools.find((tool) => tool.id === "external:demo:save")).not.toHaveProperty(
      "byfuseRead",
    );

    const noCachedReads = makeHarness({
      tools: makeTools().filter((tool) => tool.id !== "external:demo:look"),
    });
    const plainList = await noCachedReads.call({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(plainList.body.result.tools).toEqual([...hubCoreTools(), byfuseTool]);

    const crewRestricted = makeHarness();
    crewRestricted.hubCatalog.mockResolvedValue({
      tools: makeTools(),
      connections: [{ id: "external:demo", name: "demo", indexed: true, toolCount: 2 }],
      projectId: "p1",
      byfuseAllowed: false,
    });
    expect(
      (await crewRestricted.call({ jsonrpc: "2.0", id: 4, method: "tools/list" })).body.result
        .tools,
    ).toEqual(hubCoreTools());
    const restrictedDescribe = await crewRestricted.call({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: HUB_DESCRIBE, arguments: { ids: ["external:demo"] } },
    });
    expect(restrictedDescribe.raw).not.toContain("byfuseRead");
  });

  it("requires an outer requestId for external writes and leaves read IDs optional", async () => {
    const h = makeHarness();
    const run = (id: string, requestId?: string) =>
      h.call({
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: HUB_CALL, arguments: { id, input: { requestId: "domain-id" }, requestId } },
      });
    const missing = await run("external:demo:save");
    expect(missing.body.result.content[0].text).toContain("requestId");
    expect(h.dispatch).not.toHaveBeenCalled();
    await run("external:demo:save", "save-1");
    await run("external:demo:look");
    expect(h.dispatch).toHaveBeenCalledTimes(2);
  });

  it("requires a model only for multi-model delegation without changing the shared catalog", async () => {
    const tool = {
      ...makeTools()[2],
      id: "conversation:agents.delegate",
      action: "agents.delegate",
      family: "agents",
      inputSchema: {
        type: "object",
        properties: { model: { type: "string" } },
        required: ["title"],
      },
    };
    const refs = ["a", "b"];
    const h = makeHarness({ tools: [tool], delegateModelCount: async () => refs.length });
    const lookup = async () =>
      (
        await h.call({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: HUB_SEARCH, arguments: { query: tool.id } },
        })
      ).body.result.structuredContent.data.tools[0].inputSchema;
    expect((await lookup()).required).toContain("model");
    const description = (
      await h.call({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: HUB_DESCRIBE, arguments: { ids: [tool.id] } },
      })
    ).body.result.structuredContent.data;
    expect(JSON.parse(description.content).tools[0].inputSchema.required).toContain("model");
    refs.pop();
    expect((await lookup()).required).toEqual(["title"]);
    expect(tool.inputSchema.required).toEqual(["title"]);
  });

  it("attaches managed list type hints only for parent project sessions and keeps explicit describe full", async () => {
    const planTools = makeTools().map((tool) =>
      tool.id === "conversation:mcp.execute" ? { ...tool, inputSchema: executionPlanSchema } : tool,
    );
    const parent = makeHarness({ tools: planTools });
    const search = await parent.call({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: HUB_SEARCH, arguments: { group: "conversation", query: "mcp.execute" } },
    });
    expect(parent.hubCatalog).toHaveBeenCalledWith(expect.any(Map), undefined, false);
    const found = search.body.result.structuredContent.data.tools[0];
    expect(found).toMatchObject({
      id: "conversation:mcp.execute",
      describe: "conversation:mcp.execute",
      managedListTypes: {
        servers: expect.arrayContaining(["bycoda:github", "bycoda:jira"]),
        tool: "list",
        path: "items",
      },
    });
    expect(found).not.toHaveProperty("inputSchema");

    const tsDescribe = await parent.call({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: HUB_DESCRIBE,
        arguments: { ids: ["conversation:mcp.execute"], format: "typescript" },
      },
    });
    expect(tsDescribe.body.result.structuredContent.data.content).toContain("ManagedListInput");
    expect(tsDescribe.body.result.structuredContent.data.content).toContain("ManagedListRow");

    const jsonDescribe = await parent.call({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: HUB_DESCRIBE, arguments: { ids: ["conversation:mcp.execute"] } },
    });
    expect(jsonDescribe.body.result.structuredContent.data.encoding).toBe("json");
    expect(
      JSON.parse(jsonDescribe.body.result.structuredContent.data.content).tools[0].inputSchema,
    ).toEqual(executionPlanSchema);

    // Delegated child sessions cannot call managed integrations and must not receive those hints.
    const child = makeHarness({
      tools: planTools,
      modelSettings: { [DELEGATION_PARENT_KEY]: JSON.stringify({ parentSessionId: "parent" }) },
    });
    const childSearch = await child.call({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: HUB_SEARCH, arguments: { query: "mcp.execute" } },
    });
    expect(childSearch.body.result.structuredContent.data.tools[0]).not.toHaveProperty(
      "managedListTypes",
    );
    const childTs = await child.call({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: HUB_DESCRIBE,
        arguments: { ids: ["conversation:mcp.execute"], format: "typescript" },
      },
    });
    expect(childTs.body.result.structuredContent.data.content).not.toContain("ManagedListInput");

    // External grant clients are non-plan clients and never receive managed list hints.
    const externalClient = makeHarness({
      tools: planTools.filter((tool) => tool.id !== "conversation:mcp.execute"),
      principal: undefined,
      grant: { id: "g1", projectId: "p1", scopes: { conversation: ["read"] } },
    });
    const externalSearch = await externalClient.call({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: HUB_SEARCH, arguments: { query: "mcp.execute" } },
    });
    expect(
      externalSearch.body.result.structuredContent.data.tools.some(
        (tool: { id: string }) => tool.id === "conversation:mcp.execute",
      ),
    ).toBe(false);
    expect(externalSearch.raw).not.toContain("managedListTypes");
  });

  it("recovers a singular conversation tool lookup without indexing or dispatching", async () => {
    const h = makeHarness();
    const describe = async (args: Record<string, unknown>) =>
      (
        await h.call({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: HUB_DESCRIBE, arguments: args },
        })
      ).body.result;
    const id = "conversation:mcp.execute";
    const quick = await describe({ id });
    expect(quick.structuredContent.data.encoding).toBe("typescript");
    expect(quick).toEqual(await describe({ ids: [id], format: "typescript" }));
    expect(await describe({ id, format: "json" })).toEqual(await describe({ ids: [id] }));
    expect((await describe({ id: "conversation:unavailable" })).isError).toBe(true);
    expect((await describe({ id: "connection:demo" })).isError).toBe(true);
    expect((await describe({ id, ids: [id] })).isError).toBe(true);
    expect(h.hubCatalog).toHaveBeenCalledWith(expect.any(Map), undefined, false);
    await describe({ ids: [id, "external:demo:look"] });
    expect(h.hubCatalog).toHaveBeenLastCalledWith(expect.any(Map), undefined, true);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it("shows the describe array shape without echoing a rejected id", async () => {
    const h = makeHarness();
    const res = await h.call({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: HUB_DESCRIBE, arguments: { id: "private-value" } },
    });
    expect(res.body.result.content[0].text).toContain('{"ids":[');
    expect(res.raw).not.toContain("private-value");
    expect(h.hubCatalog).not.toHaveBeenCalled();
  });

  it("recovers Antigravity's names array only for visible built-in conversation IDs", async () => {
    const plan = makeTools().find((tool) => tool.id === "conversation:mcp.execute")!;
    const second = {
      ...plan,
      id: "conversation:mcp.list",
      name: "conversation_mcp_list",
      action: "mcp.list",
    };
    const h = makeHarness({ tools: [plan, second] });
    const describe = async (args: object) =>
      (
        await h.call({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: HUB_DESCRIBE, arguments: args },
        })
      ).body.result;
    const ids = [plan.id, second.id];
    const recovered = await describe({ names: ids });
    expect(recovered.structuredContent?.data.encoding).toBe("typescript");
    expect(recovered).toEqual(await describe({ ids, format: "typescript" }));
    expect(await describe({ names: ids, format: "json" })).toEqual(await describe({ ids }));
    expect((await describe({ names: ["conversation:hidden"] })).isError).toBe(true);
    for (const call of h.hubCatalog.mock.calls)
      expect(call).toEqual([expect.any(Map), undefined, false]);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it("rejects ambiguous or malformed describe inputs before catalog access with a safe example", async () => {
    const h = makeHarness();
    const id = "conversation:mcp.execute";
    for (const args of [
      {},
      { ids: [] },
      { ids: id },
      { ids: [""] },
      { ids: [id, null] },
      { ids: Array(5).fill(id) },
      { names: [] },
      { names: id },
      { names: [id, 1] },
      { names: Array(5).fill(id) },
      { names: [id], ids: [id] },
      { id, names: [id] },
      { id, ids: [id] },
      { names: ["external:private-value"] },
      { names: [id, "external:private-value:tool"] },
      { id: "external:private-value" },
      { names: ["private-value"] },
    ]) {
      const result = await h.call({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: HUB_DESCRIBE, arguments: args },
      });
      expect(result.body.result.isError).toBe(true);
      expect(result.body.result.content[0].text).toContain('{"ids":[');
      expect(result.raw).not.toContain("private-value");
    }
    expect(h.hubCatalog).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it("rejects transform offset continuation missing requestId with a clear error before dispatch", async () => {
    const h = makeHarness();
    const res = await h.call({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: HUB_CALL,
        arguments: {
          id: "external:demo:look",
          input: {},
          transform: "rows => rows",
          offset: 20,
        },
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.result?.isError).toBe(true);
    const text = String(res.body.result?.content?.[0]?.text ?? "");
    expect(text).toMatch(/offset/i);
    expect(text).toContain("requestId");
    expect(h.hubCatalog).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();

    const emptyId = await h.call({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: HUB_CALL,
        arguments: {
          id: "external:demo:look",
          input: {},
          transform: "rows => rows",
          offset: 20,
          requestId: "",
        },
      },
    });
    expect(emptyId.status).toBe(200);
    expect(emptyId.body.result?.isError).toBe(true);
    expect(String(emptyId.body.result?.content?.[0]?.text ?? "")).toContain("requestId");
    expect(h.hubCatalog).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it("dispatches transform offset continuation with cachedOnly and the caller requestId", async () => {
    const h = makeHarness();
    const res = await h.call({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: HUB_CALL,
        arguments: {
          id: "external:demo:look",
          input: { limit: 50 },
          transform: "rows => rows",
          offset: 20,
          requestId: "prev-read-1",
        },
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.result?.isError).not.toBe(true);
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    const dispatchedCall = h.dispatch.mock.calls[0]?.[6] as {
      id: string;
      input: {
        sources: Array<{ requestId: string }>;
        offset?: number;
        cachedOnly?: boolean;
      };
    };
    expect(dispatchedCall.id).toBe("conversation:mcp.execute");
    expect(dispatchedCall.input.cachedOnly).toBe(true);
    expect(dispatchedCall.input.offset).toBe(20);
    expect(dispatchedCall.input.sources[0]?.requestId).toBe("prev-read-1");
  });

  it("keeps initial transform with offset 0 non-cachedOnly even without requestId", async () => {
    const h = makeHarness();
    const res = await h.call({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: HUB_CALL,
        arguments: {
          id: "external:demo:look",
          input: {},
          transform: "rows => rows",
          offset: 0,
        },
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.result?.isError).not.toBe(true);
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    const dispatchedCall = h.dispatch.mock.calls[0]?.[6] as {
      input: { sources: Array<{ requestId: string }>; offset?: number; cachedOnly?: boolean };
    };
    expect(dispatchedCall.input.cachedOnly).toBe(false);
    expect(dispatchedCall.input.offset).toBe(0);
    expect(dispatchedCall.input.sources[0]?.requestId).toBeTruthy();
  });

  it("treats trimmed Mcp-Session-Id values consistently and blank headers as headerless", async () => {
    const h = makeHarness();
    const signals: AbortSignal[] = [];
    const releases: Array<() => void> = [];
    h.dispatch.mockImplementation(
      async (_s, _id, _g, _t, _gr, _target, _call, _coding, signal?: AbortSignal) => {
        signals.push(signal!);
        await new Promise<void>((resolve, reject) => {
          releases.push(resolve);
          signal?.addEventListener("abort", () => reject(new Error("MCP request cancelled.")), {
            once: true,
          });
        });
        return { content: [{ type: "text", text: "ok" }] };
      },
    );

    const callBody = {
      jsonrpc: "2.0",
      id: "req-1",
      method: "tools/call",
      params: {
        name: HUB_CALL,
        arguments: { id: "external:demo:look", input: {} },
      },
    };
    const cancelBody = {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: "req-1" },
    };

    const pSession = h.call(callBody, { "mcp-session-id": "  sess-trim  " });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const pBlank = h.call(callBody, { "mcp-session-id": "   " });
    await vi.waitFor(() => expect(signals).toHaveLength(2));

    // Trimmed session header cancels only the trimmed-session call.
    const cancelTrim = await h.call(cancelBody, { "mcp-session-id": "sess-trim" });
    expect(cancelTrim.status).toBe(202);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    await pSession;

    // Headerless cancel cancels the whitespace-only header call.
    const cancelHeaderless = await h.call(cancelBody);
    expect(cancelHeaderless.status).toBe(202);
    expect(signals[1].aborted).toBe(true);
    await pBlank;
  });
});
