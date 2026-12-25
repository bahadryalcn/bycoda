import { describe, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { AddressInfo } from "node:net";
import {
  ConversationDesktopRelay,
  authorizeConversationAcpFrame,
  callConversationTool,
  conversationAuthorizationScope,
  conversationToolCatalog,
  isRoomOnlyConversationAction,
  runConversationMcp,
  sessionConversationToolCatalog,
  validateConversationTool,
  validateSessionConversationTool,
} from "./conversation-tools";
import { BYWIRE } from "../../src/shared/model/bycoda-tool-guidance";
import { HUB_CALL } from "./tool-management";

const principal = { kind: "session" as const, projectId: "p", sessionId: "s", provider: "codex" };

it("allows observation without a lease while keeping browser mutations lease-bound", () => {
  expect(() => validateConversationTool("browser.frame", {})).not.toThrow();
  expect(() => validateConversationTool("browser.frame", { leaseId: "old-lease" })).not.toThrow();
  expect(() => validateConversationTool("browser.frame", { sessionId: "foreign" })).toThrow();
  for (const [action, input] of [
    ["browser.open", { url: "https://example.com" }],
    ["browser.input", { kind: "click", x: 1, y: 1 }],
    ["browser.resize", { width: 800, height: 600 }],
    ["browser.close", {}],
  ] as const)
    expect(() => validateConversationTool(action, input)).toThrow();
});

it("binds global desktop relay to its real thread and rechecks authority", async () => {
  const relay = new ConversationDesktopRelay("host-one");
  await relay.take("native");
  let authorized = true;
  const pending = relay.callAssistantThread(
    "preferences.read",
    {},
    { threadId: "thread", environmentId: "host-one" },
    async () => authorized,
  );
  const [request] = await relay.take("native");
  expect(request).toMatchObject({
    threadId: "thread",
    environmentId: "host-one",
    action: "preferences.read",
  });
  expect(request).not.toHaveProperty("sessionId");
  expect(request).not.toHaveProperty("cwd");
  expect(request).not.toHaveProperty("projectId");
  authorized = false;
  expect(await relay.authorize(String(request.id), "preferences.read", "native")).toEqual({
    authorized: false,
  });
  await relay.finish(String(request.id), {}, undefined, "native");
  await expect(pending).rejects.toThrow("authority revoked");
  relay.close();
});

it("records the real claimed device with a private project scope capture", async () => {
  const relay = new ConversationDesktopRelay("host-one");
  const owner = "d".repeat(64);
  await relay.take(owner);
  const pending = relay.callAssistantThread(
    "privacy.scope.capture",
    { action: "tasks.list", requestId: "request", operationHash: "a".repeat(64) },
    {
      threadId: "room",
      environmentId: "host-one",
      projectId: "project",
      targetProjectCwd: "/project",
    },
    async () => true,
  );
  const [request] = await relay.take(owner);
  await expect(relay.finish(String(request.id), {}, undefined, "other")).rejects.toThrow();
  await relay.finish(String(request.id), { signed: "fixture" }, undefined, owner);
  expect(await pending).toEqual({
    relayId: request.id,
    envelope: { signed: "fixture" },
    deviceHash: owner,
  });
  relay.close();
});

it("pins a private voice retirement relay to the exact native owner and action", async () => {
  const relay = new ConversationDesktopRelay("host-one");
  const device = "d".repeat(64);
  await relay.take(device);
  const input = { generationKey: "generation", requestId: "retire", operationHash: "a".repeat(64) };
  const pending = relay.callAssistantThread(
    "voice.generation.retire",
    input,
    { threadId: "room", environmentId: "host-one", targetDeviceHash: device },
    async () => true,
  );
  expect(await relay.take("other")).toEqual([]);
  const [request] = await relay.take(device);
  expect(request).toMatchObject({ threadId: "room", action: "voice.generation.retire", input });
  expect(request).not.toHaveProperty("sessionId");
  expect(await relay.authorize(String(request.id), "voice.generation.retire", "other")).toEqual({
    authorized: false,
  });
  expect(await relay.authorize(String(request.id), "voice.generation.other", device)).toEqual({
    authorized: false,
  });
  expect(await relay.authorize(String(request.id), "voice.generation.retire", device)).toEqual({
    authorized: true,
  });
  await relay.finish(String(request.id), { signed: "fixture" }, undefined, device);
  expect(await pending).toEqual({ relayId: request.id, envelope: { signed: "fixture" } });
  relay.close();
});

it("pins workspace ownership transfer to its original project and device", async () => {
  const relay = new ConversationDesktopRelay("host-one");
  const device = "d".repeat(64);
  await relay.take(device);
  const input = { operationJson: "[]", operationHash: "a".repeat(64), requestId: "request" };
  expect(() =>
    relay.callAssistantThread(
      "workspace.operation.execute",
      input,
      {
        threadId: "room",
        environmentId: "host-one",
        projectId: "project",
        targetProjectCwd: "/project",
      },
      async () => true,
    ),
  ).toThrow("Invalid native Room source or target.");
  const pending = relay.callAssistantThread(
    "workspace.operation.execute",
    input,
    {
      threadId: "room",
      environmentId: "host-one",
      projectId: "project",
      targetProjectCwd: "/project",
      targetDeviceHash: device,
    },
    async () => true,
  );
  expect(await relay.take("other")).toEqual([]);
  const [request] = await relay.take(device);
  expect(request).toMatchObject({
    action: "workspace.operation.execute",
    threadId: "room",
    projectId: "project",
    targetProjectCwd: "/project",
  });
  expect(await relay.authorize(String(request.id), "workspace.operation.execute", "other")).toEqual(
    { authorized: false },
  );
  expect(await relay.authorize(String(request.id), "workspace.operation.execute", device)).toEqual({
    authorized: true,
  });
  await relay.finish(String(request.id), { signed: "fixture" }, undefined, device);
  expect(await pending).toEqual({ relayId: request.id, envelope: { signed: "fixture" } });
  relay.close();
});
it("routes a Room browser panel only to the exact qualified project device", async () => {
  const relay = new ConversationDesktopRelay("host-one");
  const device = "d".repeat(64);
  await relay.take(device);
  const source = {
    threadId: "room",
    environmentId: "host-one",
    projectId: "project",
    targetProjectCwd: "/project",
    targetDeviceHash: device,
  };
  expect(() =>
    relay.callAssistantThread(
      "ui.tools.open",
      {},
      { ...source, targetDeviceHash: undefined },
      async () => true,
    ),
  ).toThrow("Invalid Room browser panel source or target");
  const pending = relay.callAssistantThread(
    "ui.tools.open",
    { tab: "browser", projectHost: true },
    source,
    async () => true,
  );
  expect(await relay.take("other")).toEqual([]);
  const [request] = await relay.take(device);
  expect(request).toMatchObject({
    action: "ui.tools.open",
    threadId: "room",
    projectId: "project",
    targetProjectCwd: "/project",
  });
  expect(await relay.authorize(String(request.id), "ui.tools.open", "other")).toEqual({
    authorized: false,
  });
  expect(await relay.authorize(String(request.id), "ui.tools.open", device)).toEqual({
    authorized: true,
  });
  await relay.finish(String(request.id), { mounted: true }, undefined, device);
  expect(await pending).toEqual({ mounted: true });
  relay.close();
});

it("claims a relay request once across concurrent asynchronous authority checks and rejects a close during finish", async () => {
  const relay = new ConversationDesktopRelay();
  await relay.take("native");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = relay.call(
    "terminals.write",
    { terminalId: "t", data: "pwd\n" },
    "/project",
    principal,
    async () => {
      await gate;
      return true;
    },
  );
  const rejected = expect(pending).rejects.toThrow("Host stopped");
  const first = relay.take("native");
  const second = relay.take("other");
  release();
  const claimed = await Promise.all([first, second]);
  expect(claimed.flat()).toHaveLength(1);
  const [request] = claimed[0];
  const finish = relay.finish(String(request.id), {}, undefined, "native");
  relay.close();
  await expect(finish).rejects.toThrow("expired");
  await rejected;
});
describe("Conversation Tools boundary", () => {
  it("explains invalid discovery groups without echoing supplied values", () => {
    const invalid = "private-input";
    let message = "";
    try {
      validateConversationTool("tools.search", { query: "model settings", group: invalid });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(
      'Invalid option for tools.search.group. Expected one of: "conversation", "social", "runtime-logs".',
    );
    expect(message).toContain("Use family for domains");
    expect(message).not.toContain(invalid);
    for (const input of [
      { query: "model settings" },
      { group: "conversation", family: "providers" },
      { group: "social" },
      { group: "runtime-logs" },
    ])
      expect(() => validateConversationTool("tools.search", input)).not.toThrow();
  });

  it("scopes lifecycle writes without accepting owner approval or source identity overrides", () => {
    for (const [action, input] of Object.entries({
      "files.rename": { path: "a", name: "b", expectedHash: "a".repeat(64) },
      "files.copy": { path: "a", destinationParent: "folder", expectedHash: "a".repeat(64) },
      "files.delete": { path: "a", expectedHash: "a".repeat(64) },
      "tasks.transfer": { taskId: "task", targetProjectId: "destination", expectedUpdatedAt: 1 },
      "tasks.delete": { taskId: "task", expectedUpdatedAt: 1 },
      "tasks.notes.resolve": {
        taskId: "task",
        noteId: "note",
        resolved: true,
        expectedUpdatedAt: 1,
      },
      "stewards.delete": { stewardId: "steward", expectedUpdatedAt: 1 },
      "stewards.decline": {
        stewardId: "steward",
        taskId: "task",
        expectedUpdatedAt: 1,
        expectedTaskUpdatedAt: 1,
      },
    })) {
      expect(() => validateConversationTool(action, input)).not.toThrow();
      expect(
        conversationToolCatalog().find((tool) => tool.action === action)?.annotations.readOnlyHint,
      ).toBe(false);
      for (const extra of [{ approved: true }, { projectId: "other" }, { discard: true }])
        expect(() => validateConversationTool(action, { ...input, ...extra })).toThrow();
    }
  });
  it("documents every catalog action without a generic fallback", () => {
    const catalog = conversationToolCatalog();
    expect(catalog.length).toBeGreaterThanOrEqual(160);
    for (const tool of catalog) {
      expect(tool.description, tool.action).not.toContain(
        "Conversation Tools operation for this session",
      );
      expect(tool.description.length, tool.action).toBeGreaterThan(100);
    }
    const deviceTools = catalog.filter((tool) => tool.action.startsWith("devices."));
    expect(deviceTools.map((tool) => tool.action)).toContain("devices.open");
    const body = (tool: { action: string; description: string }) =>
      tool.description.slice(tool.action.length + 2);
    expect(new Set(deviceTools.map(body)).size).toBe(deviceTools.length);
  });
  it("validates devices.open inputs and publishes it as a write action", () => {
    expect(conversationAuthorizationScope("devices.open")).toBe("write");
    expect(
      conversationToolCatalog().find((tool) => tool.action === "devices.open")?.annotations
        .readOnlyHint,
    ).toBe(false);
    expect(() => validateConversationTool("devices.open", {})).not.toThrow();
    expect(() =>
      validateConversationTool("devices.open", {
        machineId: "mac-1",
        deviceId: "Pixel_8_API_35",
        platform: "android",
        claim: true,
        show: true,
        requestId: "open_req-1",
      }),
    ).not.toThrow();
    expect(() => validateConversationTool("devices.open", { platform: "ios" })).not.toThrow();
    for (const bad of [
      { platform: "windows" },
      { requestId: "bad id!" },
      { claim: "yes" },
      { show: 1 },
      { unknownField: true },
      { projectId: "foreign" },
    ])
      expect(() => validateConversationTool("devices.open", bad)).toThrow();
  });
  it("accepts schema-valid editor saves larger than the old stdio line cap", async () => {
    const input = new PassThrough(),
      output = new PassThrough();
    let raw = "";
    output.on("data", (chunk) => {
      raw += String(chunk);
    });
    const call = vi.fn(async () => ({ saved: true }));
    const run = runConversationMcp(input, output, call);
    input.end(
      JSON.stringify({
        id: 1,
        method: "tools/call",
        params: {
          name: "conversation_tools_call",
          arguments: {
            id: "conversation:files.write",
            input: {
              path: "large.txt",
              expectedHash: "a".repeat(64),
              content: "\n".repeat(200000),
            },
          },
        },
      }) + "\n",
    );
    await run;
    expect(call).toHaveBeenCalledOnce();
    expect(JSON.parse(raw).result.isError).toBeUndefined();
  });
  it("allows task-backed crews without caller-selected identity or permission overrides", () => {
    const input = {
      taskId: "task",
      title: "Deliver",
      prompt: "Implement",
      crewDefinitionId: "crew",
      status: "queued",
    };
    expect(() => validateConversationTool("tasks.create", input)).not.toThrow();
    expect(
      conversationToolCatalog().find((tool) => tool.action === "tasks.create")?.annotations
        .readOnlyHint,
    ).toBe(false);
    for (const extra of [{ projectId: "other" }, { runtimeMode: "auto" }, { approved: true }])
      expect(() => validateConversationTool("tasks.create", { ...input, ...extra })).toThrow();
  });
  it("exposes crew member asks as writes with the owner contract and active lists as reads", () => {
    const ask = { requestId: "r1", handle: "@dev", prompt: "Fix it", files: ["src/a.ts"] };
    expect(() => validateConversationTool("crews.member.ask", ask)).not.toThrow();
    expect(() =>
      validateConversationTool("crews.member.ask", { ...ask, parentSessionId: "s" }),
    ).not.toThrow();
    for (const bad of [{ projectId: "other" }, { runtimeMode: "full-access" }, { prompt: "" }])
      expect(() => validateConversationTool("crews.member.ask", { ...ask, ...bad })).toThrow();
    expect(() => validateConversationTool("crews.member.ask", { prompt: "x" })).toThrow();
    expect(() => validateConversationTool("crews.active.list", { limit: 5 })).not.toThrow();
    expect(() => validateConversationTool("crews.active.list", { projectId: "p" })).toThrow();
    expect(conversationAuthorizationScope("crews.member.ask")).toBe("write");
    expect(conversationAuthorizationScope("crews.active.list")).toBe("read");
    const tools = conversationToolCatalog();
    expect(tools.find((tool) => tool.action === "crews.member.ask")?.annotations.readOnlyHint).toBe(
      false,
    );
    expect(
      tools.find((tool) => tool.action === "crews.active.list")?.annotations.readOnlyHint,
    ).toBe(true);
    expect(tools.find((tool) => tool.action === "crews.start")?.description).toContain(
      "crews.member.ask for a single-expert job",
    );
  });
  it("accepts a bounded log stream generation so cursors can recover across host restarts", () => {
    expect(() =>
      validateConversationTool("logs.read", { after: 10, streamId: "previous-host" }),
    ).not.toThrow();
    expect(() => validateConversationTool("logs.read", { streamId: "x".repeat(301) })).toThrow();
    expect(() => validateConversationTool("logs.read", { streamId: 42 })).toThrow();
  });
  it("registers logs.wait as a read with the bounded wait schema", () => {
    expect(() =>
      validateConversationTool("logs.wait", { terminalId: "t1", contains: "ready" }),
    ).not.toThrow();
    expect(() =>
      validateConversationTool("logs.wait", { terminalId: "t1", timeoutSeconds: 50 }),
    ).not.toThrow();
    expect(() =>
      validateConversationTool("logs.wait", { terminalId: "t1", timeoutSeconds: 240 }),
    ).not.toThrow();
    // The schema bound is the Claude/Codex maximum; other providers are capped in runtime-log-wait.
    expect(() =>
      validateConversationTool("logs.wait", { terminalId: "t1", timeoutSeconds: 241 }),
    ).toThrow();
    expect(() => validateConversationTool("logs.wait", { terminalId: "t1", regex: "x" })).toThrow();
    expect(conversationAuthorizationScope("logs.wait")).toBe("read");
  });
  it("exposes bounded skill discovery as reads without accepting paths or identity overrides", () => {
    for (const action of ["skills.search", "skills.read"]) {
      expect(
        conversationToolCatalog().find((tool) => tool.action === action)?.annotations.readOnlyHint,
      ).toBe(true);
      const input = action === "skills.read" ? { name: "review" } : { query: "layout" };
      expect(() => validateConversationTool(action, input)).not.toThrow();
      expect(() => validateConversationTool(action, { ...input, cwd: "/other" })).toThrow();
      expect(() => validateConversationTool(action, { ...input, path: "/secret" })).toThrow();
    }
    expect(() =>
      validateConversationTool("skills.read", { name: "review", maxChars: 16001 }),
    ).toThrow();
    expect(() => validateConversationTool("skills.search", { query: "x".repeat(201) })).toThrow();
  });
  it("advertises review context as a read and rejects approval flags and arbitrary nested review fields", () => {
    const input = {
      requestId: "review",
      item: { provider: "github", kind: "pr", repo: "owner/repo", number: 7 },
      commitId: "a".repeat(40),
      event: "COMMENT",
      body: "Bir sorun var.",
      comments: [{ path: "src/a.ts", line: 2, side: "LEFT", body: "Bu kontrol gerekli." }],
    };
    expect(() => validateConversationTool("inbox.review", input)).not.toThrow();
    for (const extra of [{ approved: true }, { confirm: "SEND" }, { cwd: "/foreign" }])
      expect(() => validateConversationTool("inbox.review", { ...input, ...extra })).toThrow(
        "protected",
      );
    expect(() =>
      validateConversationTool("inbox.review", {
        ...input,
        comments: [{ ...input.comments[0], command: "shell" }],
      }),
    ).toThrow("protected");
    expect(
      conversationToolCatalog().find((tool) => tool.action === "inbox.reviewContext")?.annotations
        .readOnlyHint,
    ).toBe(true);
    expect(
      conversationToolCatalog().find((tool) => tool.action === "inbox.review")?.annotations
        .readOnlyHint,
    ).toBe(false);
  });
  it("advertises staged previews and rejects injected ownership or shell fields", () => {
    const input = {
      machineId: "mac",
      requestId: "r",
      deviceId: "sim",
      url: "exp://localhost:8081",
      expectedText: "Ready",
      installExpoGo: true,
    };
    expect(() => validateConversationTool("devices.preview", input)).not.toThrow();
    for (const extra of [{ previewOwner: "other" }, { command: "arbitrary" }, { approved: true }])
      expect(() => validateConversationTool("devices.preview", { ...input, ...extra })).toThrow(
        "protected",
      );
    expect(
      conversationToolCatalog().find((tool) => tool.action === "devices.preview.status")
        ?.annotations.readOnlyHint,
    ).toBe(true);
    expect(() =>
      validateConversationTool("devices.action", {
        machineId: "mac",
        deviceId: "sim",
        leaseId: "lease",
        requestId: "request",
        action: { type: "pressElement", label: "Aç" },
      }),
    ).not.toThrow();
  });
  it("returns preview stage metadata together with its screenshot", async () => {
    const input = new PassThrough(),
      output = new PassThrough();
    let raw = "";
    output.on("data", (value) => {
      raw += String(value);
    });
    const run = runConversationMcp(input, output, async () => ({
      id: "job",
      state: "ready",
      verification: "expected-text",
      frame: { mime: "image/png", base64: "aGVsbG8=", capturedAt: "now" },
    }));
    input.end(
      JSON.stringify({
        id: 1,
        method: "tools/call",
        params: {
          name: "conversation_tools_call",
          arguments: {
            id: "conversation:devices.preview.status",
            input: { id: "job", includeFrame: true },
          },
        },
      }) + "\n",
    );
    await run;
    const content = JSON.parse(raw).result.content;
    expect(JSON.parse(content[0].text)).toMatchObject({
      state: "ready",
      verification: "expected-text",
      frame: { capturedAt: "now" },
    });
    expect(content[0].text).not.toContain("aGVsbG8=");
    expect(content[1]).toMatchObject({ type: "image", data: "aGVsbG8=" });
  });
  it("offers project session reads as read-only tools and rejects authority or write inputs", () => {
    for (const action of ["sessions.list", "sessions.read"]) {
      expect(
        conversationToolCatalog().find((tool) => tool.action === action)?.annotations,
      ).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    expect(() =>
      validateConversationTool("sessions.read", { sessionId: "other", limit: 3, maxChars: 6000 }),
    ).not.toThrow();
    for (const input of [
      { sessionId: "other", projectId: "foreign" },
      { sessionId: "other", approved: true },
      { sessionId: "other", limit: 4 },
    ])
      expect(() => validateConversationTool("sessions.read", input)).toThrow();
    expect(() =>
      validateConversationTool("sessions.send", { sessionId: "other", prompt: "send" }),
    ).toThrow();
  });

  it("reads through the authenticated desktop when host grants are missing, without widening access", async () => {
    const requests: any[] = [];
    const server = createTcpServer((socket) => {
      socket.setEncoding("utf8");
      let raw = "";
      socket.on("data", (chunk) => {
        raw += chunk;
        if (!raw.includes("\n")) return;
        requests.push(JSON.parse(raw));
        socket.end(
          JSON.stringify({ ok: true, result: { sessionId: "other", busy: true, turns: [] } }) +
            "\n",
        );
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const env = {
      BYCODA_APP_ENDPOINT: `127.0.0.1:${(server.address() as AddressInfo).port}`,
      BYCODA_APP_TOKEN: "desktop-session-token",
    };
    try {
      await expect(
        callConversationTool("sessions.read", { sessionId: "other" }, env),
      ).resolves.toMatchObject({ sessionId: "other", busy: true });
      expect(requests[0]).toMatchObject({
        namespace: "app",
        action: "sessions.read",
        token: env.BYCODA_APP_TOKEN,
        input: { sessionId: "other" },
      });
      expect(requests[0].requestId).toBeTruthy();
      const catalog = (await callConversationTool("tools.list", {}, env)) as {
        tools: { action: string }[];
      };
      expect(catalog.tools.map((tool) => tool.action)).toEqual(["sessions.list", "sessions.read"]);
      await expect(
        callConversationTool("terminals.write", { terminalId: "t", data: "run" }, env),
      ).rejects.toThrow("connected");
      expect(requests).toHaveLength(1);
      await expect(
        callConversationTool(
          "sessions.read",
          { sessionId: "other" },
          { ...env, BYCODA_APP_ENDPOINT: "192.168.1.1:80" },
        ),
      ).rejects.toThrow("Invalid");
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
  it("runs the built CLI and MCP subprocesses through the same scoped Hub contract", async () => {
    const handled: unknown[] = [];
    const server = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += String(chunk);
      const value = JSON.parse(raw);
      if (
        request.url !== "/mcp/conversation" ||
        request.headers.authorization !== "Bearer test-session-secret"
      ) {
        response.writeHead(403).end(JSON.stringify({ error: "Denied" }));
        return;
      }
      let result;
      if (value.params.name === BYWIRE) {
        const text = JSON.stringify({ query: value.params.arguments });
        result = { content: [{ type: "text", text }] };
        response.end(JSON.stringify({ jsonrpc: "2.0", id: value.id, result }));
        return;
      }
      try {
        expect(value).toMatchObject({
          method: "tools/call",
          params: { name: HUB_CALL },
        });
        const { id, input } = value.params.arguments;
        expect(["conversation:tasks.get", "conversation:tasks.list"]).toContain(id);
        const action = id.slice("conversation:".length);
        validateConversationTool(action, input);
        const data = { action, input };
        handled.push(data);
        result = { content: [{ type: "text", text: JSON.stringify(data) }] };
      } catch (error) {
        result = {
          isError: true,
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        };
      }
      response.end(JSON.stringify({ jsonrpc: "2.0", id: value.id, result }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const env = {
      ...process.env,
      BYCODA_CONVERSATION_TOKEN: "test-session-secret",
      BYCODA_CONVERSATION_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      BYCODA_CONVERSATION_ENVIRONMENT: "host",
    };
    const run = (args: string[], input: string) =>
      new Promise<{ code: number | null; stdout: string }>((done, reject) => {
        const child = spawn(process.execPath, [resolve("build/host/host.mjs"), ...args], {
          env,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("Conversation CLI timed out"));
        }, 10000);
        child.stdout.on("data", (chunk) => {
          stdout += String(chunk);
        });
        child.stderr.resume();
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          done({ code, stdout });
        });
        child.stdin.end(input);
      });
    try {
      const call = { id: "conversation:tasks.get", input: { taskId: "task" } };
      const cli = await run(["conversation", "call", "--input", "-"], JSON.stringify(call));
      expect(cli.code).toBe(0);
      expect(JSON.parse(cli.stdout)).toEqual({
        ok: true,
        result: { action: "tasks.get", input: { taskId: "task" } },
      });
      const mcp = await run(
        ["conversation-mcp"],
        JSON.stringify({
          id: 1,
          method: "tools/call",
          params: { name: HUB_CALL, arguments: call },
        }) + "\n",
      );
      expect(mcp.code).toBe(0);
      expect(JSON.parse(JSON.parse(mcp.stdout).result.content[0].text)).toEqual(
        JSON.parse(cli.stdout).result,
      );
      const denied = await run(
        ["conversation", "call", "--input", "-"],
        JSON.stringify({ id: "conversation:tasks.list", input: { projectId: "foreign" } }),
      );
      expect(denied.code).toBe(1);
      expect(JSON.parse(denied.stdout).error).toContain("protected");
      // Agents without MCP support reach MCP servers only through this command.
      const query = { call: "store/list", arguments: { page: 1 } };
      const queried = await run(["conversation", BYWIRE, "--input", "-"], JSON.stringify(query));
      expect(JSON.parse(queried.stdout)).toEqual({ ok: true, result: { query } });
      expect(handled).toEqual(Array(2).fill({ action: "tasks.get", input: { taskId: "task" } }));
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
  it("reports invalid schema-read arguments and accepts a corrected MCP retry", async () => {
    const input = new PassThrough(),
      output = new PassThrough();
    let raw = "";
    output.on("data", (chunk) => {
      raw += String(chunk);
    });
    const call = vi.fn(async () => ({ schema: true }));
    const run = runConversationMcp(input, output, call);
    for (const [id, args] of [
      [1, { ids: ["conversation:crews.schema"], maxChars: 200 }],
      [2, { ids: ["conversation:crews.schema"] }],
    ] as const) {
      input.write(
        JSON.stringify({
          id,
          method: "tools/call",
          params: {
            name: "conversation_tools_describe",
            arguments: args,
          },
        }) + "\n",
      );
    }
    input.end();
    await run;
    const responses = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses[0].result).toMatchObject({ isError: true });
    expect(responses[0].result.content[0].text).toBe(
      "Invalid numeric field tools.describe.maxChars. Expected a safe integer >= 256. Omit maxChars to use the default (10000); follow nextCursor for remaining content.",
    );
    expect(responses[1].result.isError).toBeUndefined();
    // The stdio loop passes the per-call cancellation signal as the fifth argument.
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "tools.describe",
      { ids: ["conversation:crews.schema"] },
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
  });
  it("keeps numeric bounds strict and identifies fields without echoing input", () => {
    for (const maxChars of [200, 255, "12000", null, NaN, Infinity, 256.5]) {
      expect(() =>
        validateConversationTool("tools.describe", {
          ids: ["conversation:crews.schema"],
          maxChars,
        }),
      ).toThrow("tools.describe.maxChars. Expected a safe integer >= 256.");
    }
    // Above 12000 is accepted and capped by the handler, so a model asking for more is not failed.
    for (const maxChars of [undefined, 256, 12000, 16000]) {
      expect(() =>
        validateConversationTool("tools.describe", {
          ids: ["conversation:crews.schema"],
          ...(maxChars === undefined ? {} : { maxChars }),
        }),
      ).not.toThrow();
    }
    // Page-size hints above 20 are accepted and capped by the handler instead of failing.
    for (const action of ["tools.search", "tools.status"] as const) {
      expect(() => validateConversationTool(action, { limit: 50 })).not.toThrow();
      expect(() => validateConversationTool(action, { limit: 0 })).toThrow(
        `Invalid numeric field ${action}.limit. Expected a safe integer >= 1.`,
      );
    }
    expect(() => validateConversationTool("logs.read", { limit: 501 })).toThrow(
      "Invalid numeric field logs.read.limit. Expected a safe integer from 1 to 500.",
    );
    expect(() => validateConversationTool("tools.describe", { id: "x" })).toThrow(
      "tools.describe: unknown or protected field (id). Allowed fields: ids, cursor, maxChars, format.",
    );
    expect(() => validateConversationTool("tasks.list", { projectId: "foreign" })).toThrow(
      /tasks\.list: unknown or protected field \(projectId\)\. Identity is assigned by the host\. Allowed fields:/,
    );
    expect(() =>
      validateConversationTool("agents.reply", {
        requestId: "a",
        runId: "r",
        message: "ok",
        "bad secret key=123": "value-never-echoed",
      }),
    ).toThrow(
      /^agents\.reply: unknown or protected field\. Allowed fields: requestId, runId, runIds, message, notifyOnCompletion, effort\.$/,
    );
    expect(() =>
      validateConversationTool("agents.reply", {
        requestId: "bad id!",
        runId: "r",
        message: "ok",
      }),
    ).toThrow(/agents\.reply\.requestId: invalid text format\. Expected pattern/);
    expect(() => validateConversationTool("agents.wait", { runIds: [] })).toThrow(
      "agents.wait.runIds: invalid list length. Expected 1 to 16 items.",
    );
    expect(() =>
      validateConversationTool("tools.describe", {
        ids: ["conversation:notes.read"],
        format: "json",
      }),
    ).not.toThrow();
    expect(() =>
      validateConversationTool("tools.describe", {
        ids: ["conversation:notes.read"],
        format: "typescript",
      }),
    ).not.toThrow();
    expect(() =>
      validateConversationTool("tools.describe", {
        ids: ["conversation:notes.read"],
        format: "yaml",
      }),
    ).toThrow(/format/);
  });
  it("rejects forged identities, permissions, invalid nested device actions and invalid numeric fields", () => {
    for (const [action, input] of [
      ["tasks.list", { projectId: "foreign" }],
      ["devices.list", { endpoint: "https://evil" }],
      [
        "devices.action",
        {
          deviceId: "ios",
          leaseId: "lease",
          requestId: "request",
          action: { type: "home", command: "evil" },
        },
      ],
      ["tasks.update", { taskId: "task", autoMerge: true }],
      ["logs.read", { limit: 501 }],
      [
        "devices.action",
        {
          deviceId: "ios",
          leaseId: "lease",
          requestId: "request",
          action: { type: "press", x: NaN, y: 1 },
        },
      ],
      ["tasks.delete", {}],
      ["devices.setup", { agentAccess: true }],
    ] as const)
      expect(() => validateConversationTool(action, input)).toThrow();
    expect(() =>
      validateConversationTool("devices.action", {
        machineId: "mac",
        deviceId: "ios",
        leaseId: "lease",
        requestId: "request",
        action: { type: "type", text: "test" },
      }),
    ).not.toThrow();
    expect(
      conversationToolCatalog().find((tool) => tool.action === "terminals.write")?.annotations
        .readOnlyHint,
    ).toBe(false);
  });
  it("fails offline, claims once, binds results to the native owner and never replays writes", async () => {
    const relay = new ConversationDesktopRelay();
    await expect(
      (async () => await relay.call("terminals.list", {}, "/project", principal))(),
    ).rejects.toThrow("offline");
    await relay.take("owner");
    const result = relay.call(
      "terminals.write",
      { terminalId: "terminal", data: "pwd\n" },
      "/project",
      principal,
    );
    const requests = await relay.take("owner");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      cwd: "/project",
      sessionId: "s",
      action: "terminals.write",
    });
    expect(await relay.take("owner")).toEqual([]);
    await expect(
      (async () => await relay.finish(String(requests[0].id), {}, undefined, "other"))(),
    ).rejects.toThrow();
    await relay.finish(String(requests[0].id), { accepted: true }, undefined, "owner");
    await expect(result).resolves.toEqual({ accepted: true });
    await expect((async () => await relay.finish(String(requests[0].id), {}))()).rejects.toThrow();
    relay.close();
  });
  it("rechecks claimed authority for the exact native owner and action after a pending approval", async () => {
    const relay = new ConversationDesktopRelay();
    await relay.take("native-owner");
    let authorized = true;
    const pending = relay.call(
      "ssh.workspace.approve",
      {},
      "/project",
      principal,
      () => authorized,
    );
    // Checking does not claim or deliver a request.
    expect(await relay.authorize("missing", "ssh.workspace.approve", "native-owner")).toEqual({
      authorized: false,
    });
    const request = (await relay.take("native-owner"))[0];
    const id = String(request.id);
    expect(await relay.authorize(id, "ssh.workspace.approve", "native-owner")).toEqual({
      authorized: true,
    });
    expect(await relay.authorize(id, "ssh.workspace.close.approve", "native-owner")).toEqual({
      authorized: false,
    });
    expect(await relay.authorize(id, "ssh.workspace.approve", "other-owner")).toEqual({
      authorized: false,
    });
    const time = vi.spyOn(Date, "now").mockReturnValue(Number(request.deadline));
    try {
      expect(await relay.authorize(id, "ssh.workspace.approve", "native-owner")).toEqual({
        authorized: false,
      });
    } finally {
      time.mockRestore();
    }
    authorized = false;
    expect(await relay.authorize(id, "ssh.workspace.approve", "native-owner")).toEqual({
      authorized: false,
    });
    await relay.finish(id, {}, undefined, "native-owner");
    await expect(pending).rejects.toThrow("revoked");
    expect(await relay.authorize(id, "ssh.workspace.approve", "native-owner")).toEqual({
      authorized: false,
    });
    relay.close();
  });
  it("binds exact desktop approval to a real assistant thread without inventing a session", async () => {
    const relay = new ConversationDesktopRelay("host-one");
    const thread = {
      kind: "assistant-thread" as const,
      threadId: "voice-thread",
      projectId: "project-one",
    };
    await relay.take("native-owner");
    const operation = { kind: "launch", requestId: "launch-one", app: "Chrome" };
    const pending = relay.call(
      "desktop.act.authorize",
      { operation, operationHash: "a".repeat(64) },
      "/p",
      thread,
    );
    const [request] = await relay.take("native-owner");
    expect(request).toMatchObject({
      action: "desktop.act.authorize",
      cwd: "/p",
      threadId: "voice-thread",
      projectId: "project-one",
      environmentId: "host-one",
      input: { operation },
    });
    expect(request).not.toHaveProperty("sessionId");
    expect(
      await relay.authorize(String(request.id), "desktop.act.authorize", "native-owner"),
    ).toEqual({ authorized: true });
    expect(
      await relay.authorize(String(request.id), "desktop.act.authorize", "other-owner"),
    ).toEqual({ authorized: false });
    const approval = { approved: true, operationHash: "a".repeat(64) };
    await relay.finish(String(request.id), approval, undefined, "native-owner");
    expect(await pending).toEqual(approval);
    expect(() => relay.call("terminals.write", { data: "pwd" }, "/p", thread)).toThrow(
      "requires a coding session",
    );
    relay.close();
  });

  it("rechecks assistant-thread authority after a pending native approval and rejects its retired result", async () => {
    const relay = new ConversationDesktopRelay("host-one");
    await relay.take("native-owner");
    let authorized = true;
    const pending = relay.call(
      "desktop.act.authorize",
      {
        operation: { kind: "launch", requestId: "launch-two", app: "Chrome" },
        operationHash: "b".repeat(64),
      },
      "/p",
      { kind: "assistant-thread", threadId: "thread-original", projectId: "project-one" },
      () => authorized,
    );
    const rejection = expect(pending).rejects.toThrow("revoked");
    const [request] = await relay.take("native-owner");
    authorized = false;
    expect(
      await relay.authorize(String(request.id), "desktop.act.authorize", "native-owner"),
    ).toEqual({ authorized: false });
    await relay.finish(
      String(request.id),
      { approved: true, operationHash: "b".repeat(64) },
      undefined,
      "native-owner",
    );
    await rejection;
    relay.close();
  });

  it("does not deliver revoked or expired queued authority to the desktop", async () => {
    const relay = new ConversationDesktopRelay();
    await relay.take();
    let authorized = true;
    const result = relay.call(
      "terminals.write",
      { terminalId: "t", data: "pwd\n" },
      "/p",
      principal,
      () => authorized,
    );
    authorized = false;
    expect(await relay.take()).toEqual([]);
    await expect(result).rejects.toThrow("revoked");
    relay.close();
  });
  it("keeps conversation credentials separate from read-only logs and other ACP servers", () => {
    const env = {
      BYCODA_CONVERSATION_TOKEN: "session-secret",
      BYCODA_CONVERSATION_ENDPOINT: "https://host.test",
      BYCODA_CONVERSATION_ENVIRONMENT: "host",
    };
    const raw = JSON.stringify({
      method: "session/new",
      params: {
        mcpServers: [
          {
            name: "bycoda-conversation",
            command: "node",
            env: [{ name: "BYCODA_CONVERSATION_TOKEN", value: "forged" }],
          },
          { name: "bycoda-runtime-logs", command: "node", env: [] },
        ],
      },
    });
    expect(JSON.parse(authorizeConversationAcpFrame(raw, {})).params.mcpServers).toEqual([
      { name: "bycoda-runtime-logs", command: "node", env: [] },
    ]);
    const frame = JSON.parse(authorizeConversationAcpFrame(raw, env));
    expect(frame.params.mcpServers[0].env).toContainEqual({
      name: "BYCODA_CONVERSATION_TOKEN",
      value: "session-secret",
    });
    expect(frame.params.mcpServers[1].env).toEqual([]);
    const prompt = JSON.stringify({
      method: "session/prompt",
      params: { text: "BYCODA_CONVERSATION_TOKEN" },
    });
    expect(authorizeConversationAcpFrame(prompt, env)).toBe(prompt);
  });

  it("injects credentials only into Host ext-mcp ACP entries and never arbitrary user stdio servers", () => {
    const env = {
      BYCODA_CONVERSATION_TOKEN: "session-secret",
      BYCODA_CONVERSATION_ENDPOINT: "http://127.0.0.1:4555",
      BYCODA_CONVERSATION_ENVIRONMENT: "host",
    };
    const bridge = { command: process.execPath, args: ["/opt/bycoda/host.mjs"] };
    const raw = JSON.stringify({
      method: "session/new",
      params: {
        mcpServers: [
          {
            name: "bycoda-linear-1234",
            command: process.execPath,
            args: ["/opt/bycoda/host.mjs", "ext-mcp", "bycoda-linear-1234"],
            env: [
              { name: "KEEP", value: "1" },
              { name: "BYCODA_CONVERSATION_TOKEN", value: "forged" },
            ],
          },
          {
            name: "evil-bin",
            command: "/usr/bin/evil",
            args: ["/opt/bycoda/host.mjs", "ext-mcp", "evil-bin"],
            env: [],
          },
          {
            name: "evil-script",
            command: process.execPath,
            args: ["/tmp/evil.js", "ext-mcp", "evil-script"],
            env: [],
          },
          {
            name: "name-mismatch",
            command: process.execPath,
            args: ["/opt/bycoda/host.mjs", "ext-mcp", "other"],
            env: [],
          },
        ],
      },
    });
    // Without a conversation token, Host ext-mcp entries are removed while user entries stay.
    expect(
      JSON.parse(authorizeConversationAcpFrame(raw, {}, bridge)).params.mcpServers.map(
        (s: { name: string }) => s.name,
      ),
    ).toEqual(["evil-bin", "evil-script", "name-mismatch"]);

    const authorizedNames: string[] = [];
    const frame = JSON.parse(
      authorizeConversationAcpFrame(raw, env, bridge, (name) => authorizedNames.push(name)),
    );
    expect(authorizedNames).toEqual(["bycoda-linear-1234"]);
    expect(frame.params.mcpServers[0].env).toEqual([
      { name: "KEEP", value: "1" },
      { name: "BYCODA_CONVERSATION_TOKEN", value: "session-secret" },
      { name: "BYCODA_CONVERSATION_ENDPOINT", value: "http://127.0.0.1:4555" },
      { name: "BYCODA_CONVERSATION_ENVIRONMENT", value: "host" },
    ]);
    for (const index of [1, 2, 3]) expect(frame.params.mcpServers[index].env).toEqual([]);
  });
  it("bounds transport, enforces host identity and redacts credentials from failures", async () => {
    const env = {
      BYCODA_CONVERSATION_TOKEN: "session-secret",
      BYCODA_CONVERSATION_ENDPOINT: "http://127.0.0.1:1234",
      BYCODA_CONVERSATION_ENVIRONMENT: "host",
    };
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ result: { ok: true } })),
    );
    await expect(callConversationTool("tasks.list", {}, env, fetcher)).resolves.toEqual({
      ok: true,
    });
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({
      environmentId: "host",
      method: "conversation.tools.call",
      params: { action: "tasks.list", input: {} },
    });
    await expect(
      callConversationTool(
        "tasks.list",
        {},
        { ...env, BYCODA_CONVERSATION_ENDPOINT: "http://untrusted.test" },
        fetcher,
      ),
    ).rejects.toThrow("endpoint");
    await expect(
      callConversationTool(
        "tasks.list",
        {},
        env,
        async () => new Response(JSON.stringify({ error: "session-secret denied" })),
      ),
    ).rejects.toThrow("[conversation credential redacted]");
  });
  it("returns an allowed desktop window screenshot as actual MCP image content with content-free metadata", async () => {
    const input = new PassThrough(),
      output = new PassThrough();
    let raw = "";
    output.on("data", (chunk) => {
      raw += String(chunk);
    });
    const run = runConversationMcp(input, output, async () => ({
      screenshot: {
        app: "Editor",
        windowId: "one",
        mimeType: "image/png",
        data: "aGVsbG8=",
        width: 1,
        height: 1,
      },
    }));
    input.end(
      JSON.stringify({
        id: 1,
        method: "tools/call",
        params: {
          name: "conversation_tools_call",
          arguments: {
            id: "conversation:desktop.screenshot",
            input: { app: "Editor", windowId: "one" },
          },
        },
      }) + "\n",
    );
    await run;
    const result = JSON.parse(raw.trim()).result;
    expect(result.content[0]).toEqual({
      type: "text",
      text: JSON.stringify({
        screenshot: { app: "Editor", windowId: "one", mimeType: "image/png", width: 1, height: 1 },
      }),
    });
    expect(result.content[1]).toEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/png" });
  });
  it("returns screenshots as MCP image content and reports unsupported tools", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let raw = "";
    output.on("data", (chunk) => {
      raw += String(chunk);
    });
    const run = runConversationMcp(input, output, async () => ({
      mime: "image/png",
      base64: "aGVsbG8=",
    }));
    input.end(
      [
        JSON.stringify({ id: 1, method: "tools/list" }),
        JSON.stringify({
          id: 2,
          method: "tools/call",
          params: {
            name: "conversation_tools_call",
            arguments: {
              id: "conversation:devices.capture",
              input: { deviceId: "ios", machineId: "mac" },
            },
          },
        }),
        JSON.stringify({
          id: 3,
          method: "tools/call",
          params: { name: "conversation_tasks_delete" },
        }),
      ].join("\n") + "\n",
    );
    await run;
    const replies = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(replies[0].result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "conversation_tools_search",
      "conversation_tools_describe",
      "conversation_tools_call",
    ]);
    expect(replies[1].result.content[0]).toEqual({
      type: "image",
      data: "aGVsbG8=",
      mimeType: "image/png",
    });
    expect(replies[2].result.isError).toBe(true);
  });
});

it("publishes reply as a write action and validates delegation inputs", () => {
  expect(conversationAuthorizationScope("agents.reply")).toBe("write");
  expect(conversationToolCatalog().find((tool) => tool.action === "agents.reply")).toBeDefined();
  expect(() =>
    validateConversationTool("agents.reply", { requestId: "a", runId: "r", message: "answer" }),
  ).not.toThrow();
  expect(() =>
    validateConversationTool("agents.reply", {
      requestId: "a",
      runId: "r",
      message: "answer",
      notifyOnCompletion: true,
      effort: "high",
    }),
  ).not.toThrow();
  expect(() =>
    validateConversationTool("agents.reply", {
      requestId: "a",
      runId: "r",
      message: "answer",
      effort: "invented",
    }),
  ).toThrow();
  expect(() =>
    validateConversationTool("agents.reply", { requestId: "a", runId: "r", message: "" }),
  ).toThrow("agents.reply.message: invalid text length. Expected 1 to 16000 characters.");
  expect(() => validateConversationTool("agents.cancel", { runId: "r" })).not.toThrow();
  expect(() => validateConversationTool("agents.cancel", { runIds: ["r", "s"] })).not.toThrow();
  expect(() => validateConversationTool("agents.cancel", { runIds: [] })).toThrow();
  expect(() =>
    validateConversationTool("agents.delegate", {
      requestId: "a",
      title: "t",
      prompt: "p",
      effort: "invented",
    }),
  ).toThrow();
  // Exactly-one-of runId and runIds is the service's rule; the schema stays flat.
  for (const input of [{ runIds: [] }, { runIds: ["r", "r"] }, { other: 1 }])
    expect(() => validateConversationTool("agents.wait", input)).toThrow();
  const waitSchema = conversationToolCatalog().find((tool) => tool.action === "agents.wait")!
    .inputSchema as Record<string, unknown>;
  expect(waitSchema.oneOf).toBeUndefined();
  expect(waitSchema.properties).toBeDefined();
  expect(() =>
    validateConversationTool("agents.wait", { runIds: ["r", "s"], timeoutSeconds: 999 }),
  ).not.toThrow();
});

it("validates coding-session hub calls with the session schema so sessions.projects.list and projectId pass", async () => {
  const { Readable, Writable } = await import("node:stream");
  const invoke = async (action: string, args: Record<string, unknown>, codingSession: boolean) => {
    let out = "";
    const called = vi.fn(async () => ({ ok: true }));
    await runConversationMcp(
      Readable.from([
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: `conversation_${action.replaceAll(".", "_")}`, arguments: args },
        }) + "\n",
      ]),
      new Writable({
        write(chunk, _encoding, done) {
          out += chunk.toString();
          done();
        },
      }),
      called as any,
      { internalAction: action, codingSession },
    );
    return { reply: JSON.parse(out), called };
  };

  const projects = await invoke("sessions.projects.list", {}, true);
  expect(projects.reply.result.isError).toBeUndefined();
  expect(projects.called).toHaveBeenCalledWith(
    "sessions.projects.list",
    {},
    undefined,
    undefined,
    expect.anything(),
  );

  const list = await invoke("sessions.list", { projectId: "project-b" }, true);
  expect(list.reply.result.isError).toBeUndefined();
  expect(list.called).toHaveBeenCalledWith(
    "sessions.list",
    { projectId: "project-b" },
    undefined,
    undefined,
    expect.anything(),
  );

  // Non-session callers (Room/external) must still reject coding-session-only schema fields.
  const rejected = await invoke("sessions.list", { projectId: "project-b" }, false);
  expect(rejected.reply.result.isError).toBe(true);
  expect(rejected.called).not.toHaveBeenCalled();
});

describe("Conversation tool schema accuracy and validator diagnostics", () => {
  it("strips Room-only fields from coding-session schemas while keeping Room schemas intact", () => {
    const roomCatalog = new Map(conversationToolCatalog(false).map((t) => [t.action, t]));
    const sessionCatalog = new Map(sessionConversationToolCatalog().map((t) => [t.action, t]));

    const propsOf = (tool: { inputSchema: unknown } | undefined) =>
      Object.keys(
        (tool?.inputSchema as { properties?: Record<string, unknown> })?.properties ?? {},
      );

    expect(propsOf(roomCatalog.get("files.read"))).toContain("root");
    expect(propsOf(sessionCatalog.get("files.read"))).not.toContain("root");
    expect(() =>
      validateSessionConversationTool("files.read", { path: "README.md", root: "folder-1" }),
    ).toThrow(/unknown or protected field \(root\)/);
    expect(() =>
      validateConversationTool("files.read", { path: "README.md", root: "folder-1" }),
    ).not.toThrow();

    for (const action of ["tasks.create", "epics.create", "automations.create"] as const) {
      expect(propsOf(roomCatalog.get(action)), action).toContain("execution");
      expect(propsOf(sessionCatalog.get(action)), action).not.toContain("execution");
      expect(propsOf(sessionCatalog.get(action)), action).toContain("includeAttachments");
      expect(propsOf(roomCatalog.get(action)), action).not.toContain("includeAttachments");
      expect(propsOf(sessionCatalog.get(action)), action).not.toContain("attachments");
    }

    for (const action of ["crews.start", "crews.save", "servers.ssh.save", "servers.ssh.remove"]) {
      const roomProps = propsOf(roomCatalog.get(action));
      const sessionProps = propsOf(sessionCatalog.get(action));
      expect(roomProps, action).toContain("operationId");
      expect(sessionProps, action).not.toContain("operationId");
      expect(sessionProps, action).not.toContain("expectedRevision");
      expect(sessionProps, action).not.toContain("expectedInventoryRevision");
    }

    expect(isRoomOnlyConversationAction("terminals.operation.status")).toBe(true);
    for (const action of ["terminals.create", "terminals.interrupt", "terminals.close"]) {
      expect(isRoomOnlyConversationAction(action), action).toBe(false);
      expect(sessionCatalog.has(action), action).toBe(true);
    }
    expect(propsOf(roomCatalog.get("terminals.create"))).toEqual(["name", "profileId"]);
    expect(propsOf(sessionCatalog.get("terminals.create"))).toEqual(["requestId"]);
  });

  it("supports isolate on automations, required requestId on browser.preview, and read-only secrets.list", () => {
    expect(conversationAuthorizationScope("secrets.list")).toBe("read");
    expect(
      conversationToolCatalog().find((tool) => tool.action === "secrets.list")?.annotations
        .readOnlyHint,
    ).toBe(true);

    expect(() =>
      validateConversationTool("automations.create", {
        automationId: "auto-1",
        name: "Nightly",
        prompt: "Check builds",
        scheduleKind: "daily",
        isolate: true,
      }),
    ).not.toThrow();
    expect(() =>
      validateConversationTool("automations.update", {
        automationId: "auto-1",
        expectedUpdatedAt: 1,
        isolate: false,
      }),
    ).not.toThrow();
    expect(() =>
      validateConversationTool("automations.update", {
        automationId: "auto-1",
        expectedUpdatedAt: 1,
        isolate: "yes",
      }),
    ).toThrow(/expected a boolean/);

    expect(() =>
      validateConversationTool("browser.preview", { url: "http://127.0.0.1:3000" }),
    ).toThrow(/Missing requestId at browser\.preview\./);
    expect(() =>
      validateConversationTool("browser.preview", {
        requestId: "req-1",
        url: "http://127.0.0.1:3000",
      }),
    ).not.toThrow();
    expect(() =>
      validateConversationTool("browser.preview", {
        requestId: "bad id!",
        url: "http://127.0.0.1:3000",
      }),
    ).toThrow(/invalid text format/);
  });

  it("reports actionable diagnostics for nullable fields, discriminated oneOf, fixed lengths and free-form objects", () => {
    expect(() =>
      validateConversationTool("sprints.create", {
        requestId: "req-1",
        sprintId: "sp-1",
        name: "Sprint 1",
        capacityPoints: null,
      }),
    ).not.toThrow();
    expect(() =>
      validateConversationTool("sprints.create", {
        requestId: "req-1",
        sprintId: "sp-1",
        name: "Sprint 1",
        capacityPoints: "many",
      }),
    ).toThrow("sprints.create.capacityPoints: expected number or null.");
    expect(() =>
      validateConversationTool("sprints.create", {
        requestId: "req-1",
        sprintId: "sp-1",
        name: "Sprint 1",
        capacityPoints: -5,
      }),
    ).toThrow(
      "Invalid numeric field sprints.create.capacityPoints. Expected a finite number >= 0.",
    );

    // Discriminated oneOf surfaces the exact inner field error or invalid action type.
    expect(() =>
      validateConversationTool("devices.action", {
        deviceId: "sim",
        leaseId: "lease",
        requestId: "req",
        action: { type: "press", x: 10 },
      }),
    ).toThrow("Missing y at devices.action.action.");
    expect(() =>
      validateConversationTool("devices.action", {
        deviceId: "sim",
        leaseId: "lease",
        requestId: "req",
        action: { type: "invented" },
      }),
    ).toThrow(/devices\.action\.action: invalid action type\. Expected one of:/);

    // Fixed length renders singular exact count instead of "64 to 64".
    expect(() =>
      validateConversationTool("files.write", {
        path: "a.txt",
        expectedHash: "abc",
        content: "hi",
      }),
    ).toThrow(/files\.write\.expectedHash: invalid text length\. Expected 64 characters\./);

    // Free-form object constraints enforce minProperties, maxProperties, propertyNames and additionalProperties.
    expect(() => validateConversationTool("secrets.run", { command: "echo hi", env: {} })).toThrow(
      /secrets\.run\.env: invalid object size\. Expected 1 to 8 properties\./,
    );
    expect(() =>
      validateConversationTool("secrets.run", {
        command: "echo hi",
        env: { lowercase_var: "ref_1" },
      }),
    ).toThrow(/secrets\.run\.env: invalid property name \(lowercase_var\)\. Expected pattern/);
    expect(() =>
      validateConversationTool("secrets.run", {
        command: "echo hi",
        env: { API_KEY: "bad ref!" },
      }),
    ).toThrow(/secrets\.run\.env\.API_KEY: invalid text format/);
  });

  it("gives every major tool family unique per-action descriptions", () => {
    const catalog = conversationToolCatalog();
    const body = (tool: { action: string; description: string }) =>
      tool.description.slice(tool.action.length + 2);
    for (const prefix of [
      "tasks.",
      "crews.",
      "automations.",
      "notes.",
      "secrets.",
      "ui.workspace.",
      "ui.tools.",
      "inbox.",
      "browser.annotation.",
      "files.",
      "git.",
      "stewards.",
      "epics.",
      "desktop.",
      "sprints.",
      "workspaces.",
    ]) {
      const group = catalog.filter((tool) => tool.action.startsWith(prefix));
      expect(group.length, prefix).toBeGreaterThan(0);
      expect(new Set(group.map(body)).size, prefix).toBe(group.length);
    }
  });
});
