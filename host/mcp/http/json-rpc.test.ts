import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import {
  HUB_CALL,
  HUB_DESCRIBE,
  managedExternalTool,
  type ManagedTool,
} from "../../conversation/tool-management";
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
  emitter.writableEnded = false;
  emitter.destroyed = false;
  emitter.setHeader = vi.fn((name: string, value: string | number | readonly string[]) => {
    emitter.headers[name.toLowerCase()] = String(value);
    return emitter;
  }) as unknown as ServerResponse["setHeader"];
  emitter.writeHead = vi.fn((status: number) => {
    emitter.statusCode = status;
    return emitter;
  }) as unknown as ServerResponse["writeHead"];
  emitter.end = vi.fn((chunk?: string | Buffer) => {
    if (chunk !== undefined) emitter.body += String(chunk);
    (emitter as { writableEnded: boolean }).writableEnded = true;
    return emitter;
  }) as unknown as ServerResponse["end"];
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

function makeHarness() {
  const tools = makeTools();
  const identity = vi.fn(async () => ({
    principal: { kind: "session", sessionId: "s1", projectId: "p1" },
  }));
  const hubCatalog = vi.fn(async () => ({ tools, connections: [], projectId: "p1" }));
  const dispatch = vi.fn(async () => ({
    content: [{ type: "text", text: JSON.stringify({ data: { rows: [] } }) }],
  }));
  const rpc = new McpJsonRpc(
    {
      store: { session: vi.fn(async () => undefined) } as never,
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
