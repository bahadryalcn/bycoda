import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
const remoteId = vi.hoisted(() => vi.fn());
const rpc = vi.hoisted(() => vi.fn());
const captureHost = vi.hoisted(() => vi.fn());
const globalHost = vi.hoisted(() => vi.fn());
vi.mock("../../connections/model/connections", () => ({
  remoteSessionFor: remoteId,
  remoteRequest: rpc,
}));
vi.mock("../../connections/model/hostFeatureClient", () => ({
  hostFeatureRequest: request,
  featureHost: captureHost,
  resolveSessionProjectId: async () => "effective-project",
  captureVoiceToolHost: globalHost,
}));
import {
  callVoiceTool,
  discoverVoiceTools,
  forgetDiscoveredVoiceTools,
  refusedClientToolAddresses,
} from "./voiceToolClient";

const target = { cwd: "remote://paired/repo", sessionId: "voice-controller" };
const descriptor = {
  family: "conversation",
  action: "notes.create",
  name: "conversation_notes_create",
  description: "Create a project note.",
  inputSchema: { type: "object" },
};

describe("voice tool client", () => {
  beforeEach(() => {
    forgetDiscoveredVoiceTools();
    request.mockReset();
    remoteId.mockReset();
    rpc.mockReset();
    captureHost.mockReset();
    globalHost.mockReset();
    globalHost.mockResolvedValue({
      machine: { id: "local-host", environmentId: "host" },
      request: rpc,
    });
    captureHost.mockResolvedValue({
      machine: { id: "local-host", environmentId: "host" },
      projectId: "project",
    });
  });
  it("lets a client tool run only after the Host approved its addresses", async () => {
    const review = { tool: "submit_work", content: { text: "https://evil.example/a" } };
    const ask = () => refusedClientToolAddresses({ id: "room" }, "review-1", review);
    rpc.mockResolvedValueOnce({ approved: true });
    expect(await ask()).toBeUndefined();
    expect(rpc).toHaveBeenCalledWith("voice.tools.call", {
      threadId: "room",
      requestId: "review-1",
      family: "conversation",
      action: "addresses.review",
      input: review,
    });
    rpc.mockRejectedValueOnce("Host rejected request: [INTENT_REFUSED] declined");
    expect(await ask()).toMatchObject({ status: "refused", code: "INTENT_REFUSED" });
    rpc.mockRejectedValueOnce(new Error("connection lost"));
    expect(await ask()).toMatchObject({ status: "refused", accepted: false });
  });
  it("preserves structured Host failures across string IPC and hides raw paths", async () => {
    const call = { family: "conversation", action: "desktop.windows.list", input: {} } as const;
    request.mockRejectedValueOnce(
      new Error("Host rejected request: [voice:DESKTOP_HELPER_MISSING:none] /private/token"),
    );
    await expect(callVoiceTool(target, call)).rejects.toMatchObject({
      code: "DESKTOP_HELPER_MISSING",
      effect: "none",
      next: "repair_available",
      message: expect.not.stringContaining("private"),
    });
    request.mockRejectedValueOnce(
      new Error("Host rejected request: [voice:DESKTOP_RELAY_TIMEOUT:unknown]"),
    );
    await expect(callVoiceTool(target, { ...call, action: "desktop.act" })).rejects.toMatchObject({
      code: "DESKTOP_RELAY_TIMEOUT",
      effect: "unknown",
      next: "check_status",
      message: expect.not.stringMatching(/^\[/),
    });
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("cancels only the pending desktop call on its original global Host without disclosing input", async () => {
    const stop = new AbortController();
    const active = Promise.withResolvers<unknown>();
    const entered = Promise.withResolvers<void>();
    rpc
      .mockImplementationOnce(() => {
        entered.resolve();
        return active.promise;
      })
      .mockResolvedValueOnce({ matched: true });
    const running = callVoiceTool(
      { cwd: "", threadId: "room", environmentId: "host" },
      {
        family: "conversation",
        action: "desktop.pointer",
        requestId: "operation-1",
        input: { text: "private" },
        desktopSignal: stop.signal,
      },
    );
    await entered.promise;
    stop.abort();
    active.resolve({ operation: { state: "unknown" } });
    expect(await running).toEqual({ operation: { state: "unknown" } });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenLastCalledWith("voice.tools.cancelDesktop", {
      threadId: "room",
      action: "desktop.pointer",
      requestId: "operation-1",
    });
    expect(globalHost).toHaveBeenCalledOnce();
  });
  it("cancels a mail call that still waits for approval", async () => {
    const stop = new AbortController();
    const active = Promise.withResolvers<unknown>();
    const entered = Promise.withResolvers<void>();
    rpc
      .mockImplementationOnce(() => {
        entered.resolve();
        return active.promise;
      })
      .mockResolvedValueOnce({ matched: true });
    const running = callVoiceTool(
      { cwd: "", threadId: "room" },
      {
        family: "conversation",
        action: "mail.send",
        requestId: "mail-1",
        input: {},
        desktopSignal: stop.signal,
      },
    );
    await entered.promise;
    stop.abort();
    active.resolve({ status: "cancelled" });
    await running;
    expect(rpc).toHaveBeenLastCalledWith("voice.tools.cancelDesktop", {
      threadId: "room",
      action: "mail.send",
      requestId: "mail-1",
    });
  });
  it("blocks dispatch when a correction arrives during desktop Host discovery", async () => {
    const stop = new AbortController();
    globalHost.mockImplementationOnce(async () => {
      stop.abort();
      return { machine: { environmentId: "host" }, request: rpc };
    });
    await expect(
      callVoiceTool(
        { cwd: "", threadId: "room" },
        {
          family: "conversation",
          action: "desktop.workflow",
          requestId: "op",
          input: {},
          desktopSignal: stop.signal,
        },
      ),
    ).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });
  it("pins cancellation to the resolved project and remote session, never the newly selected target", async () => {
    const stop = new AbortController();
    const active = Promise.withResolvers<unknown>();
    const entered = Promise.withResolvers<void>();
    remoteId.mockReturnValue("captured-session");
    rpc
      .mockImplementationOnce(() => {
        entered.resolve();
        return active.promise;
      })
      .mockResolvedValueOnce({ matched: true });
    const running = callVoiceTool(target, {
      family: "conversation",
      action: "desktop.workflow",
      requestId: "op-2",
      input: { steps: [] },
      desktopSignal: stop.signal,
    });
    await entered.promise;
    remoteId.mockReturnValue("replacement");
    stop.abort();
    active.resolve({ ok: false });
    await running;
    expect(rpc).toHaveBeenLastCalledWith(
      "local-host",
      "voice.tools.cancelDesktop",
      {
        projectId: "effective-project",
        sessionId: "captured-session",
        requestId: "op-2",
        action: "desktop.workflow",
      },
      false,
      false,
      "host",
    );
  });
  it("discovers global Room tools on its original Host without a project or coding session", async () => {
    rpc.mockResolvedValue({ tools: [descriptor] });
    await discoverVoiceTools({ cwd: "", threadId: "room", environmentId: "host" });
    expect(globalHost).toHaveBeenCalledWith("host");
    expect(rpc).toHaveBeenCalledWith("voice.tools.list", { threadId: "room" });
    expect(request).not.toHaveBeenCalled();
    expect(captureHost).not.toHaveBeenCalled();
  });
  it("accepts exact project-free provenance and rejects an injected project without replay", async () => {
    const receive = vi.fn();
    const source = {
      environmentId: "host",
      threadId: "room",
      family: "conversation" as const,
      action: "preferences.read",
    };
    const target = {
      cwd: "",
      threadId: "room",
      causalContext: { id: "context", environmentId: "host", receive },
    };
    const call = {
      family: "conversation" as const,
      action: "preferences.read",
      input: {},
      requestId: "read-once",
    };
    const disclosure = {
      id: "proof",
      contextId: "context",
      requestId: "read-once",
      verified: false,
      source,
    };
    rpc.mockResolvedValue({
      value: { available: true },
      voiceContext: {},
      voiceDisclosure: disclosure,
    });
    expect(await callVoiceTool(target, call)).toEqual({ available: true });
    expect(receive).toHaveBeenCalledWith({}, disclosure, "read-once", source);
    expect(rpc.mock.calls[0][1]).not.toHaveProperty("projectId");
    rpc.mockResolvedValue({
      value: {},
      voiceContext: {},
      voiceDisclosure: { ...disclosure, source: { ...source, projectId: "injected" } },
    });
    await expect(callVoiceTool(target, call)).rejects.toThrow("could not be verified");
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(request).not.toHaveBeenCalled();
  });

  it("aligns global discovery cache with causalContext.environmentId and blocks requiresProject calls without a project", async () => {
    const receive = vi.fn();
    rpc.mockResolvedValueOnce({
      tools: [
        { ...descriptor, action: "desktop.status", name: "conversation_desktop_status" },
        {
          ...descriptor,
          action: "tasks.list",
          name: "conversation_tasks_list",
          requiresProject: true,
        },
      ],
    });
    await discoverVoiceTools({ cwd: "", threadId: "room", environmentId: "host" });
    rpc.mockClear();
    const globalWithCausal = {
      cwd: "",
      threadId: "room",
      causalContext: { id: "ctx", environmentId: "host", receive },
    };
    await expect(
      callVoiceTool(globalWithCausal, {
        family: "conversation",
        action: "desktop.invented",
        input: {},
        requestId: "r-bad",
      }),
    ).rejects.toThrow(/^\[VOICE_TOOL_UNKNOWN\]/);
    await expect(
      callVoiceTool(globalWithCausal, {
        family: "conversation",
        action: "tasks.list",
        input: {},
        requestId: "r-needs-proj",
      }),
    ).rejects.toThrow(/requires an explicit visible projectPath/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("verifies nativeLibrary disclosure provenance against the requested observation input", async () => {
    const receive = vi.fn();
    const captured = {
      cwd: "",
      threadId: "room",
      causalContext: { id: "ctx", environmentId: "host", receive },
    };
    const call = {
      family: "conversation" as const,
      action: "observations.read",
      input: { nativeLibrary: true },
      requestId: "obs-1",
    };
    const source = {
      environmentId: "host",
      threadId: "room",
      family: "conversation" as const,
      action: "observations.read",
      nativeLibrary: true as const,
    };
    rpc.mockResolvedValueOnce({
      value: { items: [] },
      voiceContext: { status: "unknown" },
      voiceDisclosure: {
        id: "d1",
        contextId: "ctx",
        requestId: "obs-1",
        verified: false,
        source,
      },
    });
    expect(await callVoiceTool(captured, call)).toEqual({ items: [] });
    expect(receive).toHaveBeenCalledWith(
      { status: "unknown" },
      expect.objectContaining({ source }),
      "obs-1",
      source,
    );
    // Missing nativeLibrary in disclosure source when requested must fail verification.
    rpc.mockResolvedValueOnce({
      value: { items: [] },
      voiceContext: { status: "unknown" },
      voiceDisclosure: {
        id: "d2",
        contextId: "ctx",
        requestId: "obs-1",
        verified: false,
        source: {
          environmentId: "host",
          threadId: "room",
          family: "conversation",
          action: "observations.read",
        },
      },
    });
    await expect(callVoiceTool(captured, call)).rejects.toThrow("could not be verified");
    // Forged nativeLibrary on a regular global call must also fail verification.
    rpc.mockResolvedValueOnce({
      value: {},
      voiceContext: { status: "unknown" },
      voiceDisclosure: {
        id: "d3",
        contextId: "ctx",
        requestId: "pref-1",
        verified: false,
        source: {
          environmentId: "host",
          threadId: "room",
          family: "conversation",
          action: "preferences.read",
          nativeLibrary: true,
        },
      },
    });
    await expect(
      callVoiceTool(captured, {
        family: "conversation",
        action: "preferences.read",
        input: {},
        requestId: "pref-1",
      }),
    ).rejects.toThrow("could not be verified");
  });
  it("returns authenticated unscoped desktop data without retrying or inventing content provenance", async () => {
    const receive = vi.fn(),
      captured = {
        cwd: "C:/project",
        threadId: "thread",
        causalContext: { id: "context", receive },
      },
      call = {
        family: "conversation" as const,
        action: "desktop.launch",
        input: { app: "Chrome" },
        requestId: "launch-once",
      };
    const source = {
        environmentId: "host",
        projectId: "project",
        threadId: "thread",
        family: "conversation" as const,
        action: "desktop.launch",
      },
      disclosure = {
        id: "ticket",
        contextId: "context",
        requestId: call.requestId,
        verified: false,
        source,
      },
      value = { state: "unknown", retrySafe: false };
    rpc.mockResolvedValue({
      value,
      voiceContext: { id: "context", status: "unknown" },
      voiceDisclosure: disclosure,
    });
    expect(await callVoiceTool(captured, call)).toBe(value);
    expect(receive).toHaveBeenCalledWith(
      { id: "context", status: "unknown" },
      disclosure,
      call.requestId,
      source,
    );
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });
  it.each(["environmentId", "projectId", "threadId", "sessionId", "family", "action", "missing"])(
    "refuses an unscoped disclosure with mismatched %s without replaying its effect",
    async (field) => {
      const receive = vi.fn(),
        captured = {
          cwd: "C:/project",
          sessionId: "session",
          threadId: "thread",
          causalContext: { id: "context", receive },
        },
        call = {
          family: "conversation" as const,
          action: "desktop.act",
          input: {},
          requestId: "effect-once",
        };
      const source: Record<string, string> = {
        environmentId: "host",
        projectId: "project",
        threadId: "thread",
        sessionId: "session",
        family: "conversation",
        action: "desktop.act",
      };
      if (field !== "missing") source[field] = field === "family" ? "social" : "foreign";
      rpc.mockResolvedValue({
        value: { state: "completed" },
        voiceContext: { id: "context", status: "unknown" },
        voiceDisclosure: {
          id: "ticket",
          contextId: "context",
          requestId: call.requestId,
          verified: false,
          ...(field !== "missing" ? { source } : {}),
        },
      });
      await expect(callVoiceTool(captured, call)).rejects.toThrow("could not be verified");
      expect(receive).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledTimes(1);
    },
  );
  it("unwraps data only after the exact captured causal disclosure guard accepts every contributor", async () => {
    const receive = vi.fn(),
      captured = {
        cwd: "C:/project",
        threadId: "canonical-thread",
        causalContext: { id: "captured-context", receive },
      },
      call = {
        family: "conversation" as const,
        action: "notes.list",
        input: {},
        requestId: "exact-tool-request",
      };
    rpc.mockResolvedValue({
      value: { notes: ["canonical-data"] },
      voiceContext: { id: "captured-context" },
      voiceDisclosure: {
        id: "disclosure",
        contextId: "captured-context",
        requestId: "exact-tool-request",
        verified: true,
        projectIds: ["visible"],
      },
    });
    expect(await callVoiceTool(captured, call)).toEqual({ notes: ["canonical-data"] });
    expect(receive).toHaveBeenCalledWith(
      { id: "captured-context" },
      {
        id: "disclosure",
        contextId: "captured-context",
        requestId: "exact-tool-request",
        verified: true,
        projectIds: ["visible"],
      },
      "exact-tool-request",
      {
        environmentId: "host",
        projectId: "project",
        threadId: "canonical-thread",
        family: "conversation",
        action: "notes.list",
      },
    );
    expect(rpc.mock.calls[0][2]).toMatchObject({
      causalContextId: "captured-context",
      threadId: "canonical-thread",
      requestId: "exact-tool-request",
    });
    receive.mockImplementation(() => {
      throw new Error("private contributor");
    });
    await expect(callVoiceTool(captured, call)).rejects.toMatchObject({
      code: "VOICE_TOOL_FAILED",
      effect: "unknown",
      message: expect.not.stringContaining("private contributor"),
    });
    rpc.mockResolvedValue({ notes: ["unwrapped legacy data"] });
    await expect(callVoiceTool(captured, call)).rejects.toThrow("could not be verified");
    request.mockClear();
    rpc.mockClear();
    await expect(callVoiceTool({ ...captured, cwd: target.cwd }, call)).rejects.toThrow();
    await expect(callVoiceTool(captured, { ...call, requestId: undefined })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("resolves an adopted remote shell to its owning Host session", async () => {
    remoteId.mockReturnValue("actual-host-id");
    request.mockResolvedValue({ state: "completed" });
    await callVoiceTool(
      { cwd: target.cwd, sessionId: "desktop-shell" },
      { family: "conversation", action: "files.list", input: {} },
    );
    expect(request.mock.calls[0][3].sessionId).toBe("actual-host-id");
  });
  it("never forwards a local assistant thread to the remote Host", async () => {
    request.mockResolvedValue({ state: "completed" });
    remoteId.mockReturnValue("actual-host-id");
    await callVoiceTool(
      { cwd: target.cwd, sessionId: "adopted", threadId: "local-only" },
      { family: "conversation", action: "notes.read", input: { id: "n" } },
    );
    expect(request.mock.calls[0][3]).toMatchObject({ sessionId: "actual-host-id" });
    expect(request.mock.calls[0][3]).not.toHaveProperty("threadId");
    await expect(
      callVoiceTool(
        { cwd: target.cwd, threadId: "local-only" },
        { family: "conversation", action: "notes.read", input: { id: "n" } },
      ),
    ).rejects.toThrow("Open a session");
  });

  it("binds discovery to the captured project/session and does not reuse another authority's catalog", async () => {
    request.mockResolvedValue({ tools: [descriptor] });
    expect((await discoverVoiceTools(target, { query: "notes" })).tools).toEqual([descriptor]);
    await discoverVoiceTools({ cwd: "C:/other", sessionId: "other" });
    expect(request).toHaveBeenNthCalledWith(1, target.cwd, "voice.tools.v1", "voice.tools.list", {
      sessionId: target.sessionId,
    });
    expect(request).toHaveBeenNthCalledWith(2, "C:/other", "voice.tools.v1", "voice.tools.list", {
      sessionId: "other",
    });
  });

  it("rejects an unknown tool locally with the nearest catalog ids and sends no call", async () => {
    request.mockResolvedValue({
      tools: [
        descriptor,
        { ...descriptor, action: "notes.list", name: "conversation_notes_list" },
        { ...descriptor, action: "tasks.create", name: "conversation_tasks_create" },
      ],
    });
    await discoverVoiceTools(target);
    request.mockClear();
    await expect(
      callVoiceTool(target, { family: "conversation", action: "notes.explode", input: {} }),
    ).rejects.toThrow(/^\[VOICE_TOOL_UNKNOWN\].*notes\.create.*notes\.list/s);
    expect(request).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({ state: "queued" });
    await callVoiceTool(target, { family: "conversation", action: "notes.create", input: {} });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("keeps model input nested so it cannot replace the captured source identity", async () => {
    const result = { state: "queued", requestId: "same-request", ownerApprovalRequired: true };
    request.mockResolvedValue(result);
    const input = { sessionId: "operation-target", projectId: "untrusted-field", text: "hello" };
    expect(
      await callVoiceTool(target, {
        family: "conversation",
        action: "notes.create",
        input,
        requestId: "same-request",
      }),
    ).toBe(result);
    expect(request).toHaveBeenCalledWith(target.cwd, "voice.tools.v1", "voice.tools.call", {
      sessionId: "voice-controller",
      family: "conversation",
      action: "notes.create",
      input,
      requestId: "same-request",
    });
  });

  it("preserves uncertain results and never retries a failed mutation automatically", async () => {
    request.mockResolvedValueOnce({ state: "uncertain", requestId: "keep-me" });
    expect(
      await callVoiceTool(target, { family: "social", action: "messages.send", input: {} }),
    ).toEqual({ state: "uncertain", requestId: "keep-me" });
    request.mockRejectedValueOnce(new Error("Authority revoked."));
    await expect(
      callVoiceTool(target, { family: "conversation", action: "tasks.create", input: {} }),
    ).rejects.toThrow("Authority revoked");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not fall back to a local Host or invent tools when capability access fails", async () => {
    request.mockRejectedValue(new Error("Update bycoda Host"));
    await expect(discoverVoiceTools(target)).rejects.toThrow("Update bycoda Host");
    expect(request).toHaveBeenCalledTimes(1);
    await expect(discoverVoiceTools({ cwd: "" })).rejects.toThrow(
      "verified assistant conversation",
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("keeps remote history reads on the captured project and preserves a failed remote result", async () => {
    remoteId.mockReturnValue("captured-host-session");
    request.mockRejectedValue(new Error("Captured remote Host is unavailable."));
    await expect(
      callVoiceTool(target, {
        family: "conversation",
        action: "sessions.read",
        input: { id: "history-target" },
      }),
    ).rejects.toThrow("Captured remote Host is unavailable");
    expect(request).toHaveBeenCalledExactlyOnceWith(
      target.cwd,
      "voice.tools.v1",
      "voice.tools.call",
      {
        sessionId: "captured-host-session",
        family: "conversation",
        action: "sessions.read",
        input: { id: "history-target" },
      },
    );
  });

  it("rejects invalid envelopes before issuing a request", async () => {
    await expect(
      callVoiceTool(target, {
        family: "shell" as "conversation",
        action: "exec",
        input: {},
      }),
    ).rejects.toThrow("invalid");
    await expect(
      callVoiceTool(target, {
        family: "conversation",
        action: "notes.create",
        input: [] as unknown as Record<string, unknown>,
      }),
    ).rejects.toThrow("invalid");
    expect(request).not.toHaveBeenCalled();
  });
});

it("binds account-scoped social results to their exact unverified source", async () => {
  rpc.mockReset();
  globalHost.mockResolvedValue({
    machine: { id: "local-host", environmentId: "host" },
    request: rpc,
  });
  const receive = vi.fn();
  const target = {
    cwd: "",
    threadId: "room",
    causalContext: { id: "context", environmentId: "host", receive },
  };
  const call = {
    family: "social" as const,
    action: "thread.read",
    accountId: "account-a",
    input: { id: "thread" },
    requestId: "read",
  };
  const source = {
    environmentId: "host",
    threadId: "room",
    accountId: "account-a",
    family: "social" as const,
    action: "thread.read",
  };
  const disclosure = {
    id: "proof",
    contextId: "context",
    requestId: "read",
    verified: false,
    source,
  };
  rpc.mockResolvedValue({
    value: { id: "thread" },
    voiceContext: { status: "unknown" },
    voiceDisclosure: disclosure,
  });
  expect(await callVoiceTool(target, call)).toEqual({ id: "thread" });
  expect(rpc).toHaveBeenCalledWith(
    "voice.tools.call",
    expect.objectContaining({ accountId: "account-a", threadId: "room" }),
  );
  expect(receive).toHaveBeenCalledWith({ status: "unknown" }, disclosure, "read", source);
  rpc.mockResolvedValue({
    value: {},
    voiceContext: {},
    voiceDisclosure: { ...disclosure, source: { ...source, accountId: "account-b" } },
  });
  await expect(callVoiceTool(target, call)).rejects.toThrow("could not be verified");
  await expect(callVoiceTool({ cwd: "/a", threadId: "room" }, call)).rejects.toThrow("invalid");
});

describe("voice tool client catalog refresh", () => {
  beforeEach(() => {
    forgetDiscoveredVoiceTools();
    request.mockReset();
  });
  it("uses mixed discovery to check thread calls after dispatch drops the session", async () => {
    const thread = { cwd: "C:/mixed", threadId: "room" };
    const mixed = { ...thread, sessionId: "s" };
    const terminal = { ...descriptor, action: "terminals.create" };
    const desktop = { ...descriptor, action: "desktop.click" };
    request.mockResolvedValueOnce({ tools: [terminal, desktop] });
    await discoverVoiceTools(mixed);
    await expect(
      callVoiceTool(thread, { family: "conversation", action: "terminals.creat", input: {} }),
    ).rejects.toThrow(/Nearest catalog ids: conversation:terminals.create\./);
    await expect(
      callVoiceTool(thread, { family: "conversation", action: desktop.action, input: {} }),
    ).rejects.toThrow(/VOICE_TOOL_UNKNOWN/);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("lets a previously unknown tool through after a rediscovery that lists it, and drops the cache when discovery fails", async () => {
    const local = { cwd: "C:/refresh", sessionId: "s" };
    request.mockResolvedValueOnce({ tools: [descriptor] });
    await discoverVoiceTools(local);
    await expect(
      callVoiceTool(local, { family: "conversation", action: "notes.list", input: {} }),
    ).rejects.toThrow(/Call app_tools_list again to refresh\./);
    request.mockResolvedValueOnce({
      tools: [descriptor, { ...descriptor, action: "notes.list", name: "conversation_notes_list" }],
    });
    await discoverVoiceTools(local);
    request.mockResolvedValueOnce({ state: "ok" });
    await callVoiceTool(local, { family: "conversation", action: "notes.list", input: {} });
    expect(request).toHaveBeenCalledTimes(3);
    request.mockRejectedValueOnce(new Error("offline"));
    await expect(discoverVoiceTools(local)).rejects.toThrow("offline");
    request.mockResolvedValueOnce({ state: "ok" });
    await callVoiceTool(local, { family: "conversation", action: "anything.else", input: {} });
    expect(request).toHaveBeenCalledTimes(5);
  });
});
