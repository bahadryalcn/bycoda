import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ConversationDesktopRelay } from "../conversation/conversation-desktop-relay";
import { HUB_CALL, HUB_DESCRIBE, HUB_SEARCH } from "../conversation/tool-management";
import { HostEngine } from "../engine";
import { createHostServer } from "../server";
import { HostStore } from "../store";
import { dispatchConversationTools } from "./tools-conversation";

const sessionPrincipal = {
  kind: "session" as const,
  projectId: "project",
  sessionId: "owner-session",
  provider: "codex",
};

function dispatchFixture(
  overrides: {
    role?: "owner" | "subagent" | "leaf" | "advisor";
    runtimeMode?: string;
    cwd?: string;
    ingress?: "direct" | "mobile" | "tunnel";
    voiceBrowserOwner?: string;
    delegation?: { kind: "subagent" | "advisor"; parentSessionId: string; readOnly: boolean };
    principal?:
      | typeof sessionPrincipal
      | { kind: "assistant-thread"; threadId: string; projectId: string; provider: string };
    revoked?: boolean;
  } = {},
) {
  const relay = new ConversationDesktopRelay("host");
  let mode = overrides.runtimeMode ?? "supervised";
  let revoked = overrides.revoked ?? false;
  const principal = overrides.principal ?? sessionPrincipal;
  const featureMeta = vi.fn(async (id: string) => {
    expect(id).toBe(sessionPrincipal.sessionId);
    return {
      projectId: "project",
      session: { runtimeMode: mode, modelSettings: {} },
    };
  });
  const dependencies = {
    conversationAccess: {
      authorization: () => ({}),
      principalForToken: async () => (revoked ? undefined : principal),
    },
    engine: {
      store: {
        environmentId: "host",
        db: { withAuthorization: async (_scope: unknown, run: () => Promise<unknown>) => run() },
        project: async () => ({ id: "project", cwd: overrides.cwd ?? "/local/project" }),
        session: featureMeta,
      },
    },
    conversationDesktop: relay,
    conversationDelegation: {
      agentRole: async () => overrides.role ?? "owner",
      mcpDelegation: async () => overrides.delegation,
    },
    inHost: async () => true,
    featureMeta,
  };
  const run = (action: string, input: Record<string, unknown>) => {
    const request = {
      conversationPrincipal: principal,
      params: { action, input },
      token: "session-token",
      tokenHash: "session-hash",
      result: undefined as unknown,
      voiceBrowserOwner: overrides.voiceBrowserOwner,
      ingress: overrides.ingress ?? "direct",
      endResult: vi.fn(async (_value: unknown, verify?: () => Promise<void>) => {
        await verify?.();
      }),
    };
    return {
      request,
      promise: dispatchConversationTools(dependencies as never, request as never),
    };
  };
  return {
    relay,
    featureMeta,
    setMode(next: string) {
      mode = next;
    },
    revoke() {
      revoked = true;
    },
    run,
  };
}

it("routes sessionMail.search and sessionMail.read with exact actions/inputs and derives fullAccess from Host session metadata", async () => {
  const f = dispatchFixture({ runtimeMode: "full-access" });
  await f.relay.take("native");

  const search = f.run("sessionMail.search", { query: "invoice" });
  let delivered: Record<string, unknown>[] = [];
  await vi.waitFor(async () => {
    delivered = await f.relay.take("native");
    expect(delivered).toHaveLength(1);
  });
  expect(delivered[0]).toMatchObject({
    action: "sessionMail.search",
    input: { query: "invoice" },
    cwd: "/local/project",
    sessionId: "owner-session",
  });
  const searchId = String(delivered[0].id);
  expect(await f.relay.authorize(searchId, "sessionMail.search", "native")).toEqual({
    authorized: true,
  });
  expect(await f.relay.authorize(searchId, "sessionMail.search.permission", "native")).toEqual({
    authorized: true,
    fullAccess: true,
  });
  f.setMode("supervised");
  expect(await f.relay.authorize(searchId, "sessionMail.search.permission", "native")).toEqual({
    authorized: true,
    fullAccess: false,
  });
  const ref = "01234567-abcd-4321-abcd-012345678901_42_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const searchResult = {
    items: [{ token: `@mail:${ref}`, title: "Invoice", subtitle: "Ada · me@example.org" }],
  };
  await f.relay.finish(searchId, searchResult, undefined, "native");
  await search.promise;
  expect(search.request.result).toEqual(searchResult);

  const read = f.run("sessionMail.read", { ref: `@mail:${ref}` });
  await vi.waitFor(async () => {
    delivered = await f.relay.take("native");
    expect(delivered).toHaveLength(1);
  });
  expect(delivered[0]).toMatchObject({
    action: "sessionMail.read",
    input: { ref: `@mail:${ref}` },
    cwd: "/local/project",
    sessionId: "owner-session",
  });
  const readId = String(delivered[0].id);
  expect(await f.relay.authorize(readId, "sessionMail.read.permission", "native")).toEqual({
    authorized: true,
    fullAccess: false,
  });
  const readResult = { title: "me@example.org · Ada", body: "Ada\nInvoice details" };
  await f.relay.finish(readId, readResult, undefined, "native");
  await read.promise;
  expect(read.request.result).toEqual(readResult);
  f.relay.close();
});

it("denies non-owner, delegated, voice, remote-ingress, remote-project, assistant-thread, and revoked mail calls before relay", async () => {
  const cases = [
    { label: "subagent", opts: { role: "subagent" as const } },
    { label: "leaf", opts: { role: "leaf" as const } },
    { label: "advisor", opts: { role: "advisor" as const } },
    {
      label: "delegated child",
      opts: { delegation: { kind: "subagent" as const, parentSessionId: "p", readOnly: false } },
    },
    { label: "voice", opts: { voiceBrowserOwner: "voice:abc" } },
    { label: "tunnel ingress", opts: { ingress: "tunnel" as const } },
    { label: "mobile ingress", opts: { ingress: "mobile" as const } },
    { label: "remote project", opts: { cwd: "remote://other-host/repo" } },
    {
      label: "assistant-thread",
      opts: {
        principal: {
          kind: "assistant-thread" as const,
          threadId: "room-1",
          projectId: "project",
          provider: "assistant",
        },
      },
    },
  ];

  for (const { label, opts } of cases) {
    const f = dispatchFixture(opts);
    await f.relay.take("native");
    const callSpy = vi.spyOn(f.relay, "call");
    await expect(f.run("sessionMail.search", {}).promise, label).rejects.toThrow();
    await expect(f.run("sessionMail.read", { ref: "abc123" }).promise, label).rejects.toThrow();
    expect(callSpy, label).not.toHaveBeenCalled();
    f.relay.close();
  }

  // Revocation while in flight prevents mail content from returning.
  const revoking = dispatchFixture();
  await revoking.relay.take("native");
  const pending = revoking.run("sessionMail.read", { ref: "abc123" });
  let delivered: Record<string, unknown>[] = [];
  await vi.waitFor(async () => {
    delivered = await revoking.relay.take("native");
    expect(delivered).toHaveLength(1);
  });
  revoking.revoke();
  await revoking.relay.finish(
    String(delivered[0].id),
    { title: "t", body: "secret" },
    undefined,
    "native",
  );
  await expect(pending.promise).rejects.toThrow(/revoked/i);
  revoking.relay.close();
});

it("enforces local owner MCP Hub exposure and denies external grants, Room threads, and voice over HTTP", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-mail-mcp-"));
  const store = new HostStore(join(directory, "host.db"));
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
  const project = await engine.openProject(directory);
  const server = await createHostServer(engine, ["codex"]);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const owner = await store.issueDevice("desktop");
    const created = await engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: "mail-session",
      projectId: project.id,
      harness: "codex",
      model: "gpt",
      runtimeMode: "supervised",
    });
    const sessionGrant = await server.conversationAccess.issueSessionGrant(created.sessionId!);
    vi.spyOn(server.assistant, "threadBinding").mockResolvedValue({
      id: "room-mail",
      projectId: project.id,
    });
    const roomGrant = await server.conversationAccess.issueThreadGrant("room-mail", project.id);

    const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
      const response = await fetch(`${base}/mcp/conversation`, {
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
          params: { name, arguments: args },
        }),
      });
      return (await response.json()) as { result?: any; error?: any };
    };

    const rpc = async (method: string, params: object, token: string) =>
      (await (
        await fetch(`${base}/rpc`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: JSON.stringify({ version: 1, environmentId: store.environmentId, method, params }),
        })
      ).json()) as { result?: any; error?: string };

    const externalGrant = (
      await rpc(
        "mcp.tokens.create",
        {
          name: "external-client",
          projectId: project.id,
          scopes: { conversation: ["read", "write"] },
          expiresAt: Date.now() + 60_000,
        },
        owner.token,
      )
    ).result as { token: string };

    // 1. Local owner session discovers sessionMail.search and sessionMail.read, and both stay non-passive.
    const found = await mcp(sessionGrant.token, HUB_SEARCH, { family: "sessionMail" });
    const tools = found.result.structuredContent.data.tools as Array<{
      id: string;
      effects: string[];
    }>;
    expect(tools.map((tool) => tool.id)).toEqual([
      "conversation:sessionMail.search",
      "conversation:sessionMail.read",
    ]);
    for (const tool of tools) expect(tool.effects).toContain("execution");

    // 2. External grant cannot search, describe, or call mail tools.
    const extSearch = await mcp(externalGrant.token, HUB_SEARCH, { query: "sessionMail.search" });
    expect(
      extSearch.result.structuredContent.data.tools.some((tool: { id: string }) =>
        tool.id.startsWith("conversation:mail."),
      ),
    ).toBe(false);
    const extDescribe = await mcp(externalGrant.token, HUB_DESCRIBE, {
      ids: ["conversation:sessionMail.search"],
    });
    expect(extDescribe.result.isError).toBe(true);
    const extCall = await mcp(externalGrant.token, HUB_CALL, {
      id: "conversation:sessionMail.search",
      input: {},
    });
    expect(extCall.result.isError).toBe(true);

    // 3. Room thread cannot search or call mail tools over MCP or /rpc.
    const roomSearch = await mcp(roomGrant.token, HUB_SEARCH, { family: "sessionMail" });
    expect(roomSearch.result.structuredContent.data.tools).toEqual([]);
    const roomCall = await mcp(roomGrant.token, HUB_CALL, {
      id: "conversation:sessionMail.read",
      input: { ref: "abc123" },
    });
    expect(roomCall.result.isError).toBe(true);
    const roomRpc = await rpc(
      "conversation.tools.call",
      { action: "sessionMail.search", input: {} },
      roomGrant.token,
    );
    expect(roomRpc.error).toContain("Unsupported conversation tool.");

    // 4. Voice cannot list or call mail tools.
    const voiceList = await rpc(
      "voice.tools.list",
      { projectId: project.id, sessionId: created.sessionId },
      owner.token,
    );
    expect(
      voiceList.result.tools.some(
        (tool: { action: string }) =>
          tool.action === "sessionMail.search" || tool.action === "sessionMail.read",
      ),
    ).toBe(false);
    const voiceCall = await rpc(
      "voice.tools.call",
      {
        projectId: project.id,
        sessionId: created.sessionId,
        family: "conversation",
        action: "sessionMail.search",
        input: {},
      },
      owner.token,
    );
    expect(voiceCall.error).toContain("Unknown voice tool");

    // 5. Local owner Hub call routes through conversationDesktop relay and returns exact shape.
    await rpc("conversation.desktop.take", {}, owner.token);
    const ref = "01234567-abcd-4321-abcd-012345678901_42_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const pendingSearch = mcp(sessionGrant.token, HUB_CALL, {
      id: "conversation:sessionMail.search",
      input: { query: "invoice" },
    });
    let taken: Record<string, unknown>[] = [];
    await vi.waitFor(async () => {
      taken = (await rpc("conversation.desktop.take", {}, owner.token)).result ?? [];
      expect(taken).toHaveLength(1);
    });
    expect(taken[0]).toMatchObject({
      action: "sessionMail.search",
      input: { query: "invoice" },
      sessionId: created.sessionId,
    });
    const perm = await rpc(
      "conversation.desktop.authorize",
      { id: taken[0].id, action: "sessionMail.search.permission" },
      owner.token,
    );
    expect(perm.result).toEqual({ authorized: true, fullAccess: false });
    await rpc(
      "conversation.desktop.finish",
      {
        id: taken[0].id,
        result: { items: [{ token: `@mail:${ref}`, title: "Invoice", subtitle: "Ada" }] },
      },
      owner.token,
    );
    const searchReply = await pendingSearch;
    expect(searchReply.result.isError).toBeUndefined();
    expect(JSON.parse(searchReply.result.content[0].text)).toEqual({
      items: [{ token: `@mail:${ref}`, title: "Invoice", subtitle: "Ada" }],
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await server.closeResources();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
