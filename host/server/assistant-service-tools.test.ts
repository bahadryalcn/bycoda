import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { diagnosisPorts } from "./voice-diagnosis";
import { describe, expect, it, vi } from "vitest";
import {
  captureRoomProject,
  roomManagementDiscovery,
} from "../assistant/management/assistant-management-dispatch";
import { AssistantRoomActions } from "../assistant/management/assistant-permissions";
import {
  conversationToolCatalog,
  sessionConversationToolCatalog,
  validateSessionConversationTool,
} from "../conversation/conversation-tools";
import { voiceToolsForScope } from "../voice/voice-tool-scope";
import { registerRoomManagement } from "./assistant-room-management";
import { callAssistantService } from "./assistant-service-tools";
import { reviewClientTool } from "./assistant-address-review";
import {
  remainingVoiceCallBudgetMs,
  runWithVoiceCallBudget,
  withoutVoiceCallBudget,
} from "../voice/voice-call-budget";
import { VoiceToolError } from "../voice/voice-tool-error";
import { ASSISTANT_SERVICE_LIMIT_MS } from "../assistant/management/assistant-permissions";
import { handleVoiceTools } from "./tools-voice";
import { dispatchOwnerRpc, rpcFailureFields } from "./owner-rpc";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import type { PersonalContext } from "../personal/tools";
import type { RoomManagementCall } from "../assistant/management/assistant-management-turn";
import { AssistantConnections } from "./assistant-connections";
import { WebSources } from "./assistant-web-sources";
import { DesktopRelayPreDeliveryError } from "../conversation/conversation-desktop-relay";

vi.mock("../desktop/desktop-voice-activity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../desktop/desktop-voice-activity")>()),
  readDesktopPresenceWithVoice: async () => ({ supported: true, locked: false }),
}));

function fixture(projectId?: string) {
  const controller = new AbortController();
  let active = true;
  let full = false;
  const profile = async () => ({
    permissionLevel: full ? ("everything" as const) : ("ask" as const),
    criticalExclusions: [],
  });
  const approve = vi.fn(
    async (_route: string, payload: { operation: { operationHash: string } }) => ({
      approved: true,
      operationHash: payload.operation.operationHash,
    }),
  );
  const ownerTexts: string[] = [];
  const service = vi.fn(async (action: string, _input: unknown, context: PersonalContext) => {
    expect(await context.authorized()).toBe(true);
    expect(context.signal.aborted).toBe(false);
    return { action };
  });
  const diagnose = vi.fn(async (action: string) => ({ action }));
  const desktop = vi.fn(async (action: string) => ({ action }));
  const sessionTool = vi.fn(async () => {
    throw new Error("reached the session tool");
  });
  const deps = {
    conversationDesktopControl: { call: desktop },
    featureMeta: async () => ({ projectId, session: { harness: "claude-code" } }),
    conversationAccess: { issueSessionGrant: sessionTool },
    connections: {
      signal: new AbortController().signal,
      personal: { call: service },
      research: { call: service },
      devices: { call: service },
      home: { permissionMode: async () => "ask" },
      webSources: new WebSources(),
      diagnosis: () => ({ call: diagnose }),
    },
    engine: {
      store: {
        environmentId: "host",
        authenticated: async () => active,
        project: async () => ({ cwd: "/fixture" }),
        db: { withAuthorization: async (_check: unknown, run: () => Promise<unknown>) => run() },
      },
    },
    assistant: {
      threadBinding: async (id: string) => ({ id, projectId }),
      profile,
      voiceHealthInputs: async () => ({ folders: [] as { id: string; path: string }[] }),
      ownerMessageTexts: async () => ownerTexts,
      roomActions: new AssistantRoomActions(profile, async () => false),
      actionJournal: {
        run: async (_call: unknown, _id: string, run: () => Promise<unknown>) => run(),
      },
    },
    assistantPorts: {},
    conversationDesktop: { callAssistantThread: approve, call: approve },
    roomVisibleProject: async () => true,
    withRoomProjectScope: async (
      call: RoomManagementCall,
      _check: unknown,
      run: (valid: () => boolean, source: { projectCwd: string }) => Promise<unknown>,
    ) => {
      captureRoomProject(call.projectId!, "/fixture");
      return run(() => true, { projectCwd: "/fixture" });
    },
  };
  registerRoomManagement(deps as never, {} as never);
  return {
    deps,
    desktop,
    ownerTexts,
    assistant: deps.assistant,
    service,
    approve,
    diagnose,
    controller,
    setFull: (enabled: boolean) => {
      full = enabled;
    },
    revoke: () => {
      active = false;
    },
    async cancel(action: string, requestId: string) {
      let body = "";
      await handleVoiceTools(
        deps as never,
        {
          request: { headers: {} },
          response: { end: (value: string) => (body = value) },
          token: "owner",
          tokenHash: "a".repeat(64),
          input: { method: "voice.tools.cancelDesktop" },
          params: { threadId: "room", ...(projectId ? { projectId } : {}), action, requestId },
        } as never,
      );
      return JSON.parse(body) as unknown;
    },
    async voice(action: string, input: Record<string, unknown> = {}, requestId = "voice-123") {
      let result: unknown;
      await handleVoiceTools(
        deps as never,
        {
          request: { headers: {} },
          response: { destroyed: false, writableFinished: true, once: () => undefined },
          token: "owner",
          tokenHash: "a".repeat(64),
          signal: controller.signal,
          input: { method: "voice.tools.call" },
          params: {
            threadId: "room",
            projectId,
            family: "conversation",
            action,
            input,
            requestId,
          },
          endResult: async (value: unknown, check: () => Promise<void>) => {
            await check();
            result = value;
          },
        } as never,
      );
      return result;
    },
  };
}

describe.each([undefined, "project"])("verified Room %s", (projectId) => {
  it.each([
    ["mail.accounts", {}],
    ["calendar.list", {}],
    ["web.search", { query: "weather" }],
    ["home.devices", {}],
    ["tools.diagnose", {}],
    ["tools.repair", { code: "STATUS_STALE" }],
  ] as const)("dispatches %s through the voice and Room gates", async (action, input) => {
    const target = fixture(projectId);
    expect(
      voiceToolsForScope({ threadId: "room", projectId }).some((tool) => tool.action === action),
    ).toBe(true);
    expect(await target.voice(action, input)).toEqual({ action });
    target.controller.abort();
    if (!action.startsWith("tools."))
      expect(target.service.mock.calls[0]![2].signal.aborted).toBe(true);
  });
});

it.each(["denied", "revoked", "mismatch", "oversize", "accepted"])(
  "exact owner review %s",
  async (scenario) => {
    const target = fixture();
    target.setFull(true);
    const summary = "x".repeat(scenario === "oversize" ? 32000 : 15000) + "tail";
    let allowed = false;
    target.service.mockImplementationOnce(async (action, _input, ctx) => {
      allowed = await ctx.approve(summary, { exact: true });
      return { action };
    });
    target.approve.mockImplementation(async (_route, payload) => {
      expect(payload).toMatchObject({
        requireOwnerApproval: true,
        operation: { action: "mail.send", input: { review: summary, requestId: "voice-123" } },
      });
      if (scenario === "revoked") target.revoke();
      return {
        approved: scenario !== "denied",
        operationHash: scenario === "mismatch" ? "wrong" : payload.operation.operationHash,
      };
    });
    const result = target.voice("mail.send", {
      accountId: "018d21fc-6307-458d-9490-c38c3d8ae441",
      to: ["a@example.org"],
      subject: "test",
      text: "hello",
    });
    if (scenario === "oversize")
      await expect(result).rejects.toMatchObject({ code: "REVIEW_TOO_LARGE", preEffect: true });
    else if (scenario === "revoked") await expect(result).rejects.toThrow();
    else await result;
    expect(allowed).toBe(scenario === "accepted");
    expect(target.approve).toHaveBeenCalledTimes(scenario === "oversize" ? 0 : 1);
  },
);

it("keeps matching actions outside a guessed service visible", () => {
  const page = roomManagementDiscovery("tools.search", { query: "check my inbox", limit: 20 });
  expect(page.tools.some((tool) => tool.action.startsWith("inbox."))).toBe(true);
});

it.each([
  ["mail list", "mail.list"],
  ["calendar events", "calendar.events"],
  ["home control", "home.control"],
  ["search web", "web.search"],
])("discovers %s only in Assistant catalogs", (query, action) => {
  const page = roomManagementDiscovery("tools.search", { query });
  expect(page.tools.some((t) => t.action === action)).toBe(true);
  for (const catalog of [
    sessionConversationToolCatalog(),
    conversationToolCatalog(),
    conversationToolCatalog(true),
  ])
    expect(catalog.some((t) => t.action === action)).toBe(false);
  expect(() => validateSessionConversationTool(action!, {})).toThrow("Room");
});

it("rechecks standing access after an ordinary draft was allowed", async () => {
  const target = fixture();
  target.setFull(true);
  target.service.mockImplementationOnce(async (action, _input, context) => {
    expect(await context.approve("review", { exact: false })).toBe(true);
    target.setFull(false);
    expect(await context.authorized()).toBe(false);
    return { action };
  });
  await target.voice("mail.draft", {
    accountId: "018d21fc-6307-458d-9490-c38c3d8ae441",
    to: ["a@example.org"],
    subject: "test",
    text: "hello",
  });
  expect(target.approve).not.toHaveBeenCalled();
});

it.each([
  "personal.accounts",
  "smartHome.status",
  "smartHome.save",
  "smartHome.test",
  "smartHome.everyday",
  "smartHome.remove",
  "webResearch.status",
])("keeps %s out of phone and model calls", async (method) => {
  await expect(
    dispatchOwnerRpc(
      {} as never,
      { input: { method }, params: {}, deviceKind: "phone", thisComputer: false } as never,
    ),
  ).rejects.toThrow("Local owner desktop required");
  expect(voiceToolsForScope({ threadId: "room" }).some((tool) => tool.action === method)).toBe(
    false,
  );
});

it("only accepts the owner everyday contract", async () => {
  const everyday = vi.fn(async () => ({ op: "set", ok: true }));
  const deps = {
    connections: { home: { everyday } },
    engine: { store: { deviceAuthority: async () => ({ localDesktop: true }) } },
  };
  const request = {
    input: { method: "smartHome.everyday" },
    deviceKind: "desktop",
    thisComputer: true,
    request: { headers: {} },
    params: { op: "set", entityId: "switch.fixture", everyday: true, fingerprint: "a".repeat(64) },
    domainContext: { authorized: async () => true },
  } as unknown as OwnerRpcRequest;
  await dispatchOwnerRpc(deps as never, request);
  expect(request.result).toEqual({ op: "set", ok: true });
  request.params.fingerprint = "z".repeat(64);
  await expect(dispatchOwnerRpc(deps as never, request)).rejects.toThrow(
    "Connection request failed",
  );
  expect(everyday).toHaveBeenCalledOnce();
});

it("denies non-owners and keeps credentials out of logged errors", async () => {
  const token = "TEST_SENTINEL_SECRET";
  const save = vi.fn(async () => {
    throw new Error(token);
  });
  const deps = {
    connections: { home: { save } },
    assistant: { profile: async () => ({}) },
    engine: { store: { deviceAuthority: async () => ({ localDesktop: true }) } },
  };
  const request = {
    input: { method: "smartHome.save" },
    deviceKind: "phone",
    thisComputer: false,
    request: { headers: {} },
    params: { baseUrl: "https://home.example.org", token },
    domainContext: { authorized: async () => true },
  } as unknown as OwnerRpcRequest;
  await expect(dispatchOwnerRpc(deps as never, request)).rejects.toThrow("Local owner");
  expect(save).not.toHaveBeenCalled();
  request.thisComputer = true;
  request.deviceKind = "desktop";
  const failure = await dispatchOwnerRpc(deps as never, request).catch((error) => error);
  expect(save).toHaveBeenCalledOnce();
  expect(failure.message).toBe("Connection request failed. Check settings and owner access.");
  expect(JSON.stringify(rpcFailureFields(failure, request))).not.toContain(token);
});

it("reuses diagnosis across reconnects, bounds idle entries and disposes on shutdown", () => {
  const connections = new AssistantConnections("unused", "test");
  const first = connections.diagnosis("room");
  expect(connections.diagnosis("room")).toBe(first);
  for (let i = 0; i < 256; i++) connections.diagnosis(String(i));
  expect(connections.diagnosis("room")).not.toBe(first);
  connections.close();
  expect(() => connections.diagnosis("room")).toThrow();
});
it("checks configured folders and bounds binary attachment reads", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "assistant-files-")));
  try {
    await writeFile(join(root, "file.bin"), Buffer.from([0, 1, 2]));
    const target = fixture();
    target.assistant.voiceHealthInputs = async () => ({ folders: [{ id: "folder", path: root }] });
    target.service.mockImplementationOnce(async (action, _input, ctx) => {
      const read = (path: string, limit: number) => ctx.readAttachment!(path, limit, ctx.signal);
      expect((await read("folder/file.bin", 3)).bytes).toEqual(Buffer.from([0, 1, 2]));
      await expect(read("folder/file.bin", 2)).rejects.toThrow();
      await expect(read("other/file.bin", 3)).rejects.toThrow();
      await expect(read("folder/../file.bin", 3)).rejects.toThrow();
      return { action };
    });
    await target.voice("mail.accounts");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("inspects live status without capture and verifies the existing helper once", async () => {
  const prepared = vi.fn(async () => undefined);
  const ports = diagnosisPorts(
    {
      desktopHelper: { prepared },
      desktopControl: {
        request: async () => ({
          status: {
            enabled: true,
            verified: false,
            installed: false,
            capabilities: { driver: "agent-desktop", ready: false },
            permissions: { screenRecording: "granted", accessibility: "granted" },
          },
        }),
      },
      assistant: {
        voiceHealthInputs: async () => ({
          folders: [{}],
          budget: { remaining: 1200, perWakeTokenCap: 1300 },
        }),
      },
      connections: { personal: { accounts: { list: async () => [{ needsSignIn: true }] } } },
      conversationDesktop: { health: () => ({ ageMs: null, pending: 0 }) },
    } as never,
    "room",
    1400,
  );
  const context = { authorized: async () => true, signal: new AbortController().signal };
  const state = await ports.inspect(context);
  expect(state).toMatchObject({
    host: "ready",
    relay: "offline",
    helper: "missing",
    capture: "unavailable",
    accounts: "expired",
    folders: 1,
    budget: { estimatedWakeTokens: 1400, remaining: 1200 },
  });
  const connections = new AssistantConnections("unused", "test");
  const diagnosis = connections.diagnosis("thread");
  const repair = (code: string) => diagnosis.call("tools.repair", { code }, ports, context);
  expect(await repair("DESKTOP_RELAY_OFFLINE")).toMatchObject({
    status: "failed",
    fix: expect.stringContaining("Open the desktop"),
  });
  expect(await repair("DESKTOP_HELPER_MISSING")).toMatchObject({ status: "unconfirmed" });
  expect(await repair("DESKTOP_HELPER_MISSING")).toMatchObject({ status: "failed" });
  expect(prepared).toHaveBeenCalledExactlyOnceWith("agent-desktop");
  connections.close();
});

it("opens a dedicated FULL journal lazily, closes it and preserves claims", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assistant-claims-"));
  try {
    const first = new AssistantConnections(dir, "test");
    const db = first.personal.accounts.db;
    expect(db.prepare("PRAGMA synchronous").get()?.synchronous).toBe(2);
    db.prepare("INSERT INTO personal_journal VALUES(?,?,?)").run(
      "test",
      "digest",
      '{"status":"unknown"}',
    );
    first.close();
    expect(() => db.prepare("SELECT 1")).toThrow();
    const second = new AssistantConnections(dir, "test");
    try {
      expect(second.personal.accounts.db.prepare("SELECT id FROM personal_journal").get()?.id).toBe(
        "test",
      );
    } finally {
      second.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const letter = {
  accountId: "018d21fc-6307-458d-9490-c38c3d8ae441",
  to: ["a@example.org"],
  subject: "test",
  text: "hello",
};
const asked = (target: ReturnType<typeof fixture>, call = 0) =>
  (
    target.approve.mock.calls[call]![1] as unknown as {
      operation: { action: string; input: Record<string, unknown> };
    }
  ).operation;

describe.each([undefined, "project"])("owner approval in Room %s", (projectId) => {
  it("carries the one request ID the client watches into the tool and the dialog", async () => {
    const target = fixture(projectId);
    target.service.mockImplementationOnce(async (action, _input, ctx) => {
      await ctx.approve('{"to":["a@example.org"]}', { exact: true });
      return { action };
    });
    await target.voice("mail.send", letter, "watched-1");
    expect(target.service.mock.calls[0]![1]).toMatchObject({ requestId: "watched-1" });
    expect(asked(target).input.requestId).toBe("watched-1");
  });

  it("refuses two different request IDs before any effect", async () => {
    const target = fixture(projectId);
    await expect(
      target.voice("mail.send", { ...letter, requestId: "inner" }, "outer"),
    ).rejects.toMatchObject({ code: "REQUEST_ID_MISMATCH", preEffect: true });
    expect(target.service).not.toHaveBeenCalled();
  });

  it("asks before opening an address the owner did not give and no search returned", async () => {
    const target = fixture(projectId);
    const url = "https://example.org/a?d=private+words";
    target.approve.mockImplementationOnce(async (_route, payload) => ({
      approved: false,
      operationHash: payload.operation.operationHash,
    }));
    await expect(target.voice("web.read", { url })).rejects.toMatchObject({
      code: "INTENT_REFUSED",
      preEffect: true,
    });
    expect(asked(target)).toMatchObject({ action: "web.read", input: { url } });
    expect(target.service).not.toHaveBeenCalled();
    // Approval opens this one read, not the address for later.
    await target.voice("web.read", { url });
    await target.voice("web.read", { url });
    expect(target.approve).toHaveBeenCalledTimes(3);
  });
});

it("opens addresses from the owner's words or this conversation's search without asking", async () => {
  const target = fixture();
  target.setFull(true);
  target.ownerTexts.push("Şuna bak: https://Example.org/a?q=1#top, sonra example.net'i oku.");
  target.service.mockImplementationOnce(
    async () => ({ status: "ok", results: [{ url: "https://found.example/page?id=2" }] }) as never,
  );
  await target.voice("web.search", { query: "x" });
  for (const url of [
    "https://example.org/a?q=1",
    "https://example.net/",
    "https://found.example/page?id=2#part",
  ])
    await target.voice("web.read", { url });
  expect(target.approve).not.toHaveBeenCalled();
  // A changed query could carry private data, so it is a different address, also with full access.
  for (const url of ["https://example.org/a?q=2", "https://found.example/page?id=2&d=secret"])
    await target.voice("web.read", { url });
  expect(target.approve).toHaveBeenCalledTimes(2);
});

describe("addresses in other tools", () => {
  const target = "https://evil.example/?d=private";
  const decline = (fixtureTarget: ReturnType<typeof fixture>) =>
    fixtureTarget.approve.mockImplementationOnce(async (_route, payload) => ({
      approved: false,
      operationHash: payload.operation.operationHash,
    }));

  it.each([
    [undefined, "desktop.open", { target }],
    ["project", "browser.open", { url: target, leaseId: "lease" }],
  ] as const)("asks in Room %s before %s runs", async (projectId, action, input) => {
    const room = fixture(projectId);
    room.setFull(true);
    decline(room);
    await expect(room.voice(action, input, "open-1")).rejects.toMatchObject({
      code: "INTENT_REFUSED",
      preEffect: true,
    });
    expect(room.desktop).not.toHaveBeenCalled();
    expect(asked(room)).toMatchObject({
      action: "web.read",
      input: { addresses: [target], usedBy: action, requestId: "open-1" },
    });
  });

  it("opens home pages, the owner's address and search results without asking", async () => {
    const room = fixture();
    room.ownerTexts.push("https://example.org/a?q=1 adresini aç");
    room.deps.connections.webSources.add("room", {
      results: [{ url: "https://found.example/page?id=2" }],
    } as never);
    for (const address of [
      "https://www.youtube.com",
      "https://example.org/a?q=1",
      "https://found.example/page?id=2",
    ])
      await room.voice("desktop.open", { target: address }, `open-${address.length}`);
    expect(room.desktop).toHaveBeenCalledTimes(3);
    expect(room.approve).not.toHaveBeenCalled();
    // Another conversation's search does not count.
    room.deps.connections.webSources.clear();
    await room.voice("desktop.open", { target: "https://found.example/page?id=2" }, "open-last");
    expect(room.approve).toHaveBeenCalledOnce();
  });

  it("lets one approval run one call", async () => {
    const room = fixture();
    await room.voice("desktop.open", { target }, "open-1");
    await room.voice("desktop.open", { target }, "open-2");
    expect(room.desktop).toHaveBeenCalledTimes(2);
    expect(room.approve).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, "project"])(
    "reviews a tool the voice client runs itself in Room %s",
    async (projectId) => {
      const room = fixture(projectId);
      const params = {
        threadId: "room",
        requestId: "job-1",
        input: { tool: "give_jobs", content: { jobs: [{ request: `Open ${target}` }] } },
      };
      const context = { authorized: async () => true };
      expect(await reviewClientTool(room.deps as never, params, context)).toEqual({
        approved: true,
      });
      expect(asked(room).input).toMatchObject({ addresses: [target], usedBy: "give_jobs" });
      decline(room);
      await expect(reviewClientTool(room.deps as never, params, context)).rejects.toMatchObject({
        code: "INTENT_REFUSED",
      });
      await expect(
        reviewClientTool(room.deps as never, { ...params, input: {} }, context),
      ).rejects.toMatchObject({ code: "VOICE_TOOL_INVALID_PARAMS" });
    },
  );

  it("does not count the owner's thinking time as the call's work", async () => {
    vi.useFakeTimers();
    try {
      const left = await runWithVoiceCallBudget(async () => {
        await withoutVoiceCallBudget(async () => vi.advanceTimersByTime(60_000));
        return remainingVoiceCallBudgetMs();
      }, 10_000);
      expect(left).toBeGreaterThan(9_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("shows a review as readable fields and keeps disguising characters visible", async () => {
  const target = fixture();
  const review = { to: ["a@example.org"], subject: "S", text: "one\r\ntwo\u202e", attachments: [] };
  target.service.mockImplementationOnce(async (action, _input, ctx) => {
    await ctx.approve(JSON.stringify(review), { exact: true });
    return { action };
  });
  await target.voice("mail.send", letter);
  expect(asked(target).input).toEqual({
    ...review,
    text: "one\ntwo\\u202e",
    requestId: "voice-123",
  });
});

it.each([
  [() => new DesktopRelayPreDeliveryError("Desktop relay is offline."), "APPROVAL_UNAVAILABLE"],
  [
    () => new VoiceToolError("DESKTOP_RELAY_TIMEOUT", "Desktop relay timed out.", false),
    "APPROVAL_EXPIRED",
  ],
  [() => new Error("Management authority revoked"), "AUTHORITY_REVOKED"],
])("names why an approval did not happen (%#)", async (failure, code) => {
  const target = fixture();
  target.approve.mockRejectedValueOnce(failure());
  target.service.mockImplementationOnce(async (action, _input, ctx) => {
    await ctx.approve("review", { exact: true });
    return { action };
  });
  await expect(target.voice("mail.send", letter)).rejects.toMatchObject({ code, preEffect: true });
});

it("ends the dialog in time for the effect, inside the limit of the whole call", async () => {
  const target = fixture();
  target.service.mockImplementationOnce(async (action, _input, ctx) => {
    await ctx.approve("review", { exact: true });
    return { action };
  });
  await target.voice("mail.send", letter);
  const options = (target.approve.mock.calls[0] as unknown[])[4] as {
    signal: AbortSignal;
    timeoutMs: number;
  };
  expect(options.signal.aborted).toBe(false);
  expect(options.timeoutMs).toBeGreaterThan(180_000);
  expect(options.timeoutMs).toBeLessThanOrEqual(ASSISTANT_SERVICE_LIMIT_MS - 30_000);
});

describe("the open voice window", () => {
  const setup = (projectPaths: string[]) => {
    const target = fixture();
    const windows = {
      tools: vi.fn(() => ({ tools: [] })),
      call: vi.fn(async () => ({ value: { draft: "hi" }, projectPaths })),
    };
    Object.assign(target.deps.connections, { windows });
    Object.assign(target.deps.assistantPorts, {
      withRoomProjectDisclosure: async (
        _threadId: string,
        _projectIds: string[],
        _admission: unknown,
        effect: (current: () => boolean) => unknown,
      ) => effect(() => true),
    });
    Object.assign(target.assistant, {
      request: async () => ({ projects: [{ id: "p1", path: "C:/work/one" }] }),
    });
    return { ...target, windows };
  };
  it("reaches only the window of the calling device", async () => {
    const target = setup([]);
    const input = { name: "composer_context", input: { sessionId: "s1", projectId: "p1" } };
    expect(await target.voice("voice.window.read", input)).toEqual({ draft: "hi" });
    expect(target.windows.call).toHaveBeenCalledWith(
      "room",
      "a".repeat(64),
      "composer_context",
      input.input,
      expect.objectContaining({ readOnly: true }),
    );
  });
  it("keeps an answer about a project this Host cannot verify to the window", async () => {
    const read = (paths: string[]) =>
      setup(paths).voice("voice.window.read", { name: "composer_context", input: {} });
    expect(await read(["c:\\work\\one"])).toEqual({ draft: "hi" });
    expect(JSON.stringify(await read(["C:/work/one", "D:/unknown"]))).not.toContain('"hi"');
  });
  it("says whether the model can look at a picture and withholds one of an unknown project", async () => {
    const read = async (paths: string[], seesImages?: boolean) => {
      const target = setup(paths);
      target.windows.call.mockResolvedValue({
        value: { draft: "hi", image: { mimeType: "image/png", data: "QUJD" } } as never,
        projectPaths: paths,
      });
      const value = await callAssistantService(
        target.deps as never,
        {
          threadId: "room",
          family: "conversation",
          action: "voice.window.read",
          input: { name: "composer_attachment", input: {} },
          requestId: "see-1",
        },
        {
          environmentId: "host",
          deviceHash: "a".repeat(64),
          authorized: async () => true,
          ...(seesImages ? { seesImages } : {}),
        },
        async () => true,
      );
      return { value, options: (target.windows.call.mock.calls[0] as unknown[])[4] };
    };
    expect(await read([], true)).toMatchObject({
      value: { image: { data: "QUJD" } },
      options: { images: true },
    });
    expect((await read([])).options).toMatchObject({ images: false });
    expect(JSON.stringify((await read(["D:/unknown"], true)).value)).not.toContain("QUJD");
  });
  it("is closed to work nobody is present for", async () => {
    const target = setup([]);
    await expect(
      callAssistantService(
        target.deps as never,
        {
          threadId: "room",
          family: "conversation",
          action: "voice.window.tools",
          input: {},
          requestId: "auto-2",
        },
        {
          environmentId: "host",
          deviceHash: "a".repeat(64),
          authorized: async () => true,
          unattended: { ownerText: "" },
        },
        async () => true,
      ),
    ).rejects.toMatchObject({ code: "VOICE_WINDOW_CLOSED" });
    expect(target.windows.tools).not.toHaveBeenCalled();
  });
});

describe("unattended Room automation", () => {
  const run = async (
    action: string,
    input: Record<string, unknown>,
    ownerText: string,
    exact: boolean,
  ) => {
    const target = fixture();
    target.setFull(true);
    target.service.mockImplementation(async (name, _input, ctx) => {
      if (name === "mail.draft") await ctx.approve("review", { exact });
      if (name === "home.control")
        expect(
          await (ctx as unknown as { permissionMode(): Promise<string> }).permissionMode(),
        ).toBe("ask");
      return { action: name };
    });
    await callAssistantService(
      target.deps as never,
      { threadId: "room", family: "conversation", action, input, requestId: "auto-1" },
      {
        environmentId: "host",
        deviceHash: "a".repeat(64),
        authorized: async () => true,
        unattended: { ownerText },
      },
      async () => true,
    );
    return target.approve.mock.calls.length;
  };
  it("asks the owner for every write, also with full access", async () => {
    expect(await run("mail.draft", letter, "", false)).toBe(1);
    await run("home.control", { action: "turn_on" }, "", false);
  });
  it("reads without asking, but only the addresses in the instruction", async () => {
    const url = "https://example.org/report";
    expect(await run("mail.list", {}, "", false)).toBe(0);
    expect(await run("web.read", { url }, `Read ${url} daily`, false)).toBe(0);
    expect(await run("web.read", { url: `${url}?d=1` }, `Read ${url} daily`, false)).toBe(1);
  });
});

describe.each([undefined, "project"])("cancelling a call in Room %s", (projectId) => {
  it("ends a waiting approval and makes a late answer ineffective", async () => {
    const target = fixture(projectId);
    let answer!: () => void;
    let dialog: AbortSignal | undefined;
    target.approve.mockImplementationOnce(async (...args: unknown[]) => {
      const payload = args[1] as { operation: { operationHash: string } };
      dialog = projectId ? (args[6] as AbortSignal) : (args[4] as { signal: AbortSignal }).signal;
      await new Promise<void>((resolve) => (answer = resolve));
      return { approved: true, operationHash: payload.operation.operationHash };
    });
    let approved: unknown = "unasked";
    target.service.mockImplementationOnce(async (action, _input, ctx) => {
      approved = await ctx.approve("review", { exact: true });
      return { action };
    });
    const call = target.voice("mail.send", letter, `cancel-${projectId}`).catch(() => "ended");
    await vi.waitFor(() => expect(dialog).toBeDefined());
    expect(await target.cancel("mail.send", `cancel-${projectId}`)).toEqual({
      result: { matched: true },
    });
    expect(dialog!.aborted).toBe(true);
    answer();
    await call;
    expect(approved).not.toBe(true);
  });

  it("never starts a call that was cancelled first", async () => {
    const target = fixture(projectId);
    await target.cancel("mail.send", `early-${projectId}`);
    await expect(target.voice("mail.send", letter, `early-${projectId}`)).rejects.toMatchObject({
      code: "REQUEST_CANCELLED",
      preEffect: true,
    });
    expect(target.service).not.toHaveBeenCalled();
  });
});

it("lists every device of a home change, the sensitive ones first", async () => {
  const device = (name: string, extra: object = {}) => ({
    entityId: `light.${name}`,
    friendlyName: name,
    beforeState: "on",
    service: "light.turn_off",
    ...extra,
  });
  const target = fixture();
  target.service.mockImplementationOnce(async (action, _input, ctx) => {
    const { approve } = ctx as unknown as {
      approve(summary: unknown): Promise<{ approved: boolean; operationHash: string }>;
    };
    expect(
      await approve({
        operationHash: "set-hash",
        summary: "one line",
        operation: {
          kind: "smart-home-set",
          requestedAction: "turn_off",
          parameters: {},
          deviceCount: 22,
          devices: [
            device("pump", { sensitive: "a switch" }),
            ...Array.from({ length: 21 }, (_, i) => device(`lamp-${i}`)),
          ],
        },
      }),
    ).toEqual({ approved: true, operationHash: "set-hash" });
    return { action };
  });
  await target.voice("home.control", { action: "turn_off", all: true });
  const { input } = asked(target);
  expect(Object.keys(input)).toEqual(["action", "sensitiveDevices", "devices", "requestId"]);
  expect(input.sensitiveDevices).toContain("light.pump");
  expect(String(input.devices).split("\n")).toHaveLength(21);
});
