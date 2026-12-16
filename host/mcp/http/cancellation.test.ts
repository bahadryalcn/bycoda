import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { PassThrough, Writable } from "node:stream";
import { HOST_PROTOCOL_VERSION } from "../../../src/features/connections/model/protocol";
import { ConversationExternalMcp } from "../../conversation/conversation-external-mcp-tools";
import { runConversationMcp } from "../../conversation/conversation-tools";
import { HUB_CALL } from "../../conversation/tool-management";
import { HostEngine } from "../../engine";
import { createHostServer } from "../../server";
import { HostStore } from "../../store";
import { McpHub } from "../hub/hub";
import { inventoryFiles } from "../hub/inventory-sources";

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  vi.restoreAllMocks();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-cancel-"));
  const store = new HostStore(join(dir, "host.db"));
  const project = await store.addProject(dir, "MCP cancel test");
  const engine = new HostEngine(store, {
    codex: {
      send: async () => {},
      stop: async () => {},
      cancel: async () => {},
      bind: () => {},
      approve: () => {},
      answer: () => {},
    },
  });
  const mcpHub = new McpHub({
    dataDir: dir,
    files: inventoryFiles({}, dir),
    accountDirs: async () => ({ claude: [], codex: [] }),
    projectCwd: async (id) => (await store.project(id).catch(() => undefined))?.cwd,
  });
  const server = await createHostServer(
    engine,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mcpHub,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanup.push(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await server.closeResources();
    await engine.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  let sessionCount = 0;
  const createSessionGrant = async (wiredServers: string[] = []) => {
    const created = await engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: `cancel-session-${++sessionCount}`,
      projectId: project.id,
      harness: "codex",
      model: "fixture",
      runtimeMode: "supervised",
    });
    const grant = await server.conversationAccess.issueSessionGrant(
      created.sessionId,
      undefined,
      undefined,
      undefined,
      undefined,
      wiredServers.length
        ? () => ({ wiredServers, tokenForGroup: async () => undefined })
        : undefined,
    );
    return { sessionId: created.sessionId, token: grant.token };
  };
  return { store, engine, project, server, mcpHub, url, createSessionGrant };
}

/** Captures the AbortSignal delivered to ExternalMcpCallContext and holds the call until aborted. */
function holdExternalMcpCall() {
  let captured: AbortSignal | undefined;
  let release!: () => void;
  let enteredResolve!: () => void;
  const entered = new Promise<void>((resolve) => {
    enteredResolve = resolve;
  });
  const spy = vi
    .spyOn(ConversationExternalMcp.prototype, "call")
    .mockImplementation(async (_action, _args, context) => {
      const signal = (context as { signal?: AbortSignal }).signal;
      captured = signal;
      enteredResolve();
      await new Promise<void>((resolve, reject) => {
        release = resolve;
        if (signal?.aborted) {
          reject(new Error("MCP call aborted."));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("MCP call aborted.")), {
          once: true,
        });
      });
      return { untrusted: true, source: "mcp-server", data: { text: "ok" } };
    });
  return {
    spy,
    entered,
    signal: () => captured,
    release: () => release?.(),
  };
}

/** Holds each ExternalMcpCallContext invocation independently so concurrent calls can be tested. */
function holdExternalMcpCalls() {
  const entries: Array<{ signal: AbortSignal | undefined; release: () => void }> = [];
  const waiters: Array<() => void> = [];
  const spy = vi
    .spyOn(ConversationExternalMcp.prototype, "call")
    .mockImplementation(async (_action, _args, context) => {
      const signal = (context as { signal?: AbortSignal }).signal;
      let release!: () => void;
      const done = new Promise<void>((resolve, reject) => {
        release = resolve;
        if (signal?.aborted) {
          reject(new Error("MCP call aborted."));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("MCP call aborted.")), {
          once: true,
        });
      });
      entries.push({ signal, release });
      for (const notify of waiters.splice(0)) notify();
      await done;
      return { untrusted: true, source: "mcp-server", data: { text: "ok" } };
    });
  const waitForCount = async (count: number) => {
    while (entries.length < count) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
  };
  return { spy, entries, waitForCount };
}

describe("HTTP MCP cancellation plumbing", () => {
  it("aborts ExternalMcpCallContext.signal when the HTTP /mcp client disconnects", async () => {
    const s = await setup();
    const { token } = await s.createSessionGrant();
    const held = holdExternalMcpCall();
    const clientAbort = new AbortController();
    const pending = fetch(`${s.url}/mcp/conversation`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: HUB_CALL,
          arguments: { id: "conversation:mcp.list", input: {} },
        },
      }),
      signal: clientAbort.signal,
    }).catch(() => undefined);

    await held.entered;
    expect(held.signal()).toBeInstanceOf(AbortSignal);
    expect(held.signal()?.aborted).toBe(false);

    clientAbort.abort();
    await vi.waitFor(() => expect(held.signal()?.aborted).toBe(true));
    await pending;

    // Admission and listeners are cleaned up: a follow-up request succeeds.
    const ping = await fetch(`${s.url}/mcp/conversation`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping", params: {} }),
    });
    expect(ping.status).toBe(200);
  });

  it("aborts an in-flight /mcp call on same-credential notifications/cancelled and isolates other tokens", async () => {
    const s = await setup();
    const owner = await s.createSessionGrant();
    const other = await s.createSessionGrant();
    const held = holdExternalMcpCall();

    const pending = fetch(`${s.url}/mcp/conversation`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 42,
        method: "tools/call",
        params: {
          name: HUB_CALL,
          arguments: { id: "conversation:mcp.list", input: {} },
        },
      }),
    });

    await held.entered;
    expect(held.signal()?.aborted).toBe(false);

    // Another session credential cannot cancel this request id.
    const foreignCancel = await fetch(`${s.url}/mcp/conversation`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${other.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 42 },
      }),
    });
    expect(foreignCancel.status).toBe(202);
    expect(held.signal()?.aborted).toBe(false);

    // Same credential cancels the in-flight request id cleanly.
    const ownCancel = await fetch(`${s.url}/mcp/conversation`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 42 },
      }),
    });
    expect(ownCancel.status).toBe(202);
    await vi.waitFor(() => expect(held.signal()?.aborted).toBe(true));

    const response = await pending;
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
    };
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("cancelled");
  });

  it("isolates /mcp cancellations by Mcp-Session-Id for the same token and JSON-RPC id", async () => {
    const s = await setup();
    const owner = await s.createSessionGrant();
    const other = await s.createSessionGrant();
    const held = holdExternalMcpCalls();
    const logSpies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ];

    const post = (token: string | undefined, body: unknown, sessionId?: string) =>
      fetch(`${s.url}/mcp/conversation`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(sessionId !== undefined ? { "Mcp-Session-Id": sessionId } : {}),
        },
        body: JSON.stringify(body),
      });

    const callBody = {
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: {
        name: HUB_CALL,
        arguments: { id: "conversation:mcp.list", input: {} },
      },
    };

    const callAlpha = post(owner.token, callBody, "session-alpha-secret");
    await held.waitForCount(1);
    const callBeta = post(owner.token, callBody, "session-beta-secret");
    await held.waitForCount(2);
    const callHeaderless = post(owner.token, callBody);
    await held.waitForCount(3);

    const [alphaEntry, betaEntry, headerlessEntry] = held.entries;
    expect(alphaEntry.signal?.aborted).toBe(false);
    expect(betaEntry.signal?.aborted).toBe(false);
    expect(headerlessEntry.signal?.aborted).toBe(false);

    const cancelBody = {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 42 },
    };

    // Unauthenticated cancellation must still be rejected before dispatch.
    const anonCancel = await post(undefined, cancelBody, "session-alpha-secret");
    expect(anonCancel.status).toBe(401);
    expect(alphaEntry.signal?.aborted).toBe(false);

    // Another token cannot cancel even when it sends the same Mcp-Session-Id.
    const foreignCancel = await post(other.token, cancelBody, "session-alpha-secret");
    expect(foreignCancel.status).toBe(202);
    expect(alphaEntry.signal?.aborted).toBe(false);
    expect(betaEntry.signal?.aborted).toBe(false);
    expect(headerlessEntry.signal?.aborted).toBe(false);

    // Cancelling alpha must not abort beta or headerless calls sharing token and id.
    const alphaCancel = await post(owner.token, cancelBody, "session-alpha-secret");
    expect(alphaCancel.status).toBe(202);
    await vi.waitFor(() => expect(alphaEntry.signal?.aborted).toBe(true));
    expect(betaEntry.signal?.aborted).toBe(false);
    expect(headerlessEntry.signal?.aborted).toBe(false);

    const alphaRes = await callAlpha;
    expect(alphaRes.status).toBe(200);
    const alphaText = await alphaRes.text();
    expect(alphaText).not.toContain("session-alpha-secret");
    expect(JSON.parse(alphaText).result?.isError).toBe(true);

    // Headerless cancellation still cancels the headerless call without touching beta.
    const headerlessCancel = await post(owner.token, cancelBody);
    expect(headerlessCancel.status).toBe(202);
    await vi.waitFor(() => expect(headerlessEntry.signal?.aborted).toBe(true));
    expect(betaEntry.signal?.aborted).toBe(false);

    const headerlessRes = await callHeaderless;
    expect(headerlessRes.status).toBe(200);
    expect((await headerlessRes.json()).result?.isError).toBe(true);

    // Beta still completes cleanly.
    betaEntry.release();
    const betaRes = await callBeta;
    expect(betaRes.status).toBe(200);
    const betaText = await betaRes.text();
    expect(betaText).not.toContain("session-beta-secret");
    expect(JSON.parse(betaText).result?.isError).not.toBe(true);

    const logged = logSpies
      .flatMap((spy) => spy.mock.calls.flat())
      .map(String)
      .join("\n");
    expect(logged).not.toContain("session-alpha-secret");
    expect(logged).not.toContain("session-beta-secret");
  });

  it("aborts ExternalMcpCallContext.signal and answers 401 on mid-flight session grant revocation", async () => {
    const s = await setup();
    const { token } = await s.createSessionGrant();
    const held = holdExternalMcpCall();

    const pending = fetch(`${s.url}/mcp/conversation`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: HUB_CALL,
          arguments: { id: "conversation:mcp.list", input: {} },
        },
      }),
    });

    await held.entered;
    expect(held.signal()?.aborted).toBe(false);

    s.server.conversationAccess.revokeSessionGrant(token);
    await vi.waitFor(() => expect(held.signal()?.aborted).toBe(true));

    const response = await pending;
    expect(response.status).toBe(401);
    expect(response.headers.get("x-bycoda-auth-stage")).not.toBe("before-dispatch");
  });

  it("aborts ExternalMcpCallContext.signal on wired /mcp/ext disconnect and session revocation", async () => {
    const s = await setup();
    vi.spyOn(s.mcpHub, "hosted").mockResolvedValue({
      name: "demo",
      source: "claude",
      sources: ["claude"],
      aliases: [],
      kind: "stdio",
      command: "node",
    });

    // 1. Caller disconnect
    const first = await s.createSessionGrant(["demo"]);
    const heldDisconnect = holdExternalMcpCall();
    const clientAbort = new AbortController();
    const disconnectReq = fetch(`${s.url}/mcp/ext/demo`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${first.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "read", arguments: {} },
      }),
      signal: clientAbort.signal,
    }).catch(() => undefined);

    await heldDisconnect.entered;
    expect(heldDisconnect.signal()?.aborted).toBe(false);
    clientAbort.abort();
    await vi.waitFor(() => expect(heldDisconnect.signal()?.aborted).toBe(true));
    await disconnectReq;

    heldDisconnect.spy.mockRestore();
    const heldCancel = holdExternalMcpCall();
    const post = (body: unknown) =>
      fetch(`${s.url}/mcp/ext/demo`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${first.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify(body),
      });
    const pending = post({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "read", arguments: {}, _meta: { "bycoda.dev/requestId": "stable-9" } },
    });
    await heldCancel.entered;
    expect(heldCancel.spy.mock.calls[0]?.[1]).toMatchObject({
      requestId: "stable-9",
      arguments: {},
    });
    expect(
      (await post({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } }))
        .status,
    ).toBe(202);
    await pending;
    expect(heldCancel.signal()?.aborted).toBe(true);
    heldCancel.spy.mockRestore();
    // Session revocation
    const second = await s.createSessionGrant(["demo"]);
    const heldRevoke = holdExternalMcpCall();
    const revokeReq = fetch(`${s.url}/mcp/ext/demo`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${second.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "read", arguments: {} },
      }),
    });

    await heldRevoke.entered;
    expect(heldRevoke.signal()?.aborted).toBe(false);
    s.server.conversationAccess.revokeSessionGrant(second.token);
    await vi.waitFor(() => expect(heldRevoke.signal()?.aborted).toBe(true));
    const revokeRes = await revokeReq;
    expect(revokeRes.status).toBe(200);
    const revokeBody = (await revokeRes.json()) as { result?: { isError?: boolean } };
    expect(revokeBody.result?.isError).toBe(true);
  });

  it("isolates wired /mcp/ext cancellations by Mcp-Session-Id for the same token and JSON-RPC id", async () => {
    const s = await setup();
    vi.spyOn(s.mcpHub, "hosted").mockResolvedValue({
      name: "demo",
      source: "claude",
      sources: ["claude"],
      aliases: [],
      kind: "stdio",
      command: "node",
    });

    const owner = await s.createSessionGrant(["demo"]);
    const other = await s.createSessionGrant(["demo"]);
    const held = holdExternalMcpCalls();
    const logSpies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ];

    const post = (token: string | undefined, body: unknown, sessionId?: string) =>
      fetch(`${s.url}/mcp/ext/demo`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(sessionId !== undefined ? { "Mcp-Session-Id": sessionId } : {}),
        },
        body: JSON.stringify(body),
      });

    const callBody = {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "read", arguments: {} },
    };

    const callAlpha = post(owner.token, callBody, "wired-alpha-secret");
    await held.waitForCount(1);
    const callBeta = post(owner.token, callBody, "wired-beta-secret");
    await held.waitForCount(2);
    const callHeaderless = post(owner.token, callBody);
    await held.waitForCount(3);

    const [alphaEntry, betaEntry, headerlessEntry] = held.entries;
    expect(alphaEntry.signal?.aborted).toBe(false);
    expect(betaEntry.signal?.aborted).toBe(false);
    expect(headerlessEntry.signal?.aborted).toBe(false);

    const cancelBody = {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 9 },
    };

    // Unauthenticated and foreign-token cancellations must not abort owner's calls.
    expect((await post(undefined, cancelBody, "wired-alpha-secret")).status).toBe(401);
    expect((await post(other.token, cancelBody, "wired-alpha-secret")).status).toBe(202);
    expect(alphaEntry.signal?.aborted).toBe(false);
    expect(betaEntry.signal?.aborted).toBe(false);
    expect(headerlessEntry.signal?.aborted).toBe(false);

    // Cancelling alpha aborts only alpha, leaving beta and headerless intact.
    expect((await post(owner.token, cancelBody, "wired-alpha-secret")).status).toBe(202);
    await vi.waitFor(() => expect(alphaEntry.signal?.aborted).toBe(true));
    expect(betaEntry.signal?.aborted).toBe(false);
    expect(headerlessEntry.signal?.aborted).toBe(false);

    const alphaRes = await callAlpha;
    expect(alphaRes.status).toBe(200);
    const alphaText = await alphaRes.text();
    expect(alphaText).not.toContain("wired-alpha-secret");
    expect(JSON.parse(alphaText).result?.isError).toBe(true);

    // Headerless cancel aborts only the headerless call, leaving beta intact.
    expect((await post(owner.token, cancelBody)).status).toBe(202);
    await vi.waitFor(() => expect(headerlessEntry.signal?.aborted).toBe(true));
    expect(betaEntry.signal?.aborted).toBe(false);

    const headerlessRes = await callHeaderless;
    expect(headerlessRes.status).toBe(200);
    expect((await headerlessRes.json()).result?.isError).toBe(true);

    // Beta still completes cleanly.
    betaEntry.release();
    const betaRes = await callBeta;
    expect(betaRes.status).toBe(200);
    const betaText = await betaRes.text();
    expect(betaText).not.toContain("wired-beta-secret");
    expect(JSON.parse(betaText).result?.isError).not.toBe(true);

    const logged = logSpies
      .flatMap((spy) => spy.mock.calls.flat())
      .map(String)
      .join("\n");
    expect(logged).not.toContain("wired-alpha-secret");
    expect(logged).not.toContain("wired-beta-secret");
  });

  it("aborts ExternalMcpCallContext.signal on direct /rpc conversation.tools.call disconnect and revocation", async () => {
    const s = await setup();

    // 1. Disconnect on /rpc
    const first = await s.createSessionGrant();
    const heldDisconnect = holdExternalMcpCall();
    const clientAbort = new AbortController();
    const rpcReq = fetch(`${s.url}/rpc`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${first.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        version: HOST_PROTOCOL_VERSION,
        environmentId: s.store.environmentId,
        method: "conversation.tools.call",
        params: { action: "mcp.list", input: {} },
      }),
      signal: clientAbort.signal,
    }).catch(() => undefined);

    await heldDisconnect.entered;
    expect(heldDisconnect.signal()?.aborted).toBe(false);
    clientAbort.abort();
    await vi.waitFor(() => expect(heldDisconnect.signal()?.aborted).toBe(true));
    await rpcReq;

    // 2. Revocation on /rpc
    heldDisconnect.spy.mockRestore();
    const second = await s.createSessionGrant();
    const heldRevoke = holdExternalMcpCall();
    const revokeReq = fetch(`${s.url}/rpc`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${second.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        version: HOST_PROTOCOL_VERSION,
        environmentId: s.store.environmentId,
        method: "conversation.tools.call",
        params: { action: "mcp.list", input: {} },
      }),
    });

    await heldRevoke.entered;
    expect(heldRevoke.signal()?.aborted).toBe(false);
    s.server.conversationAccess.revokeSessionGrant(second.token);
    await vi.waitFor(() => expect(heldRevoke.signal()?.aborted).toBe(true));
    const res = await revokeReq;
    expect(res.ok).toBe(false);
  });

  it("forwards options.signal in runConversationMcp and suppresses output when aborted", async () => {
    const input = new PassThrough();
    let written = "";
    const output = new Writable({
      write(chunk, _encoding, done) {
        written += chunk.toString();
        done();
      },
    });
    const outer = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    const call = vi.fn(
      async (
        _action: string,
        _args: Record<string, unknown>,
        _env?: NodeJS.ProcessEnv,
        _fetcher?: typeof fetch,
        signal?: AbortSignal,
      ) => {
        receivedSignal = signal;
        enteredResolve();
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      },
    );
    const running = runConversationMcp(input, output, call, {
      internalAction: "mcp.list",
      codingSession: true,
      signal: outer.signal,
    });
    input.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "conversation_mcp_list", arguments: {} },
      }) + "\n",
    );
    await entered;
    expect(receivedSignal?.aborted).toBe(false);
    outer.abort(new Error("caller gone"));
    await running;
    expect(receivedSignal?.aborted).toBe(true);
    expect(written).toBe("");

    // Already-aborted signal never invokes the tool callback.
    const skippedCall = vi.fn();
    const skippedInput = new PassThrough();
    const skippedOutput = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    skippedInput.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "conversation_mcp_list", arguments: {} },
      }) + "\n",
    );
    await runConversationMcp(skippedInput, skippedOutput, skippedCall, {
      internalAction: "mcp.list",
      codingSession: true,
      signal: AbortSignal.abort(new Error("already gone")),
    });
    expect(skippedCall).not.toHaveBeenCalled();
  });
});
