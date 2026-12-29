import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const remoteRequest = vi.fn();
const cachedRemoteSessionSummary = vi.fn();
const machineCapabilities = vi.fn();
const machineProjects = vi.fn();
const hostProjectFor = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  Channel: class {
    onmessage?: (message: unknown) => void;
  },
}));
vi.mock("./connections", () => ({
  remoteRequest: (...args: unknown[]) => remoteRequest(...args),
  cachedRemoteSessionSummary: (...args: unknown[]) => cachedRemoteSessionSummary(...args),
}));
vi.mock("./remoteHealth", () => ({ subscribeRemoteRecovered: () => () => undefined }));
vi.mock("../../automations/model/machineSnapshot", () => ({
  machineCapabilities: (...args: unknown[]) => machineCapabilities(...args),
  machineProjects: (...args: unknown[]) => machineProjects(...args),
}));
vi.mock("../../automations/model/hostAutomationClient", () => ({
  backgroundMachineFor: (machines: { environmentId: string }[], cwd: string) =>
    machines.find((machine) => cwd.startsWith(`remote://${machine.environmentId}/`)),
  hostProjectFor: (...args: unknown[]) => hostProjectFor(...args),
}));
const acquireRemoteHostRuntime = vi.fn();
const bindMachineEnvironment = vi.fn();
vi.mock("./remoteMachineChannel", () => ({
  acquireRemoteHostRuntime: (...args: unknown[]) => acquireRemoteHostRuntime(...args),
}));
vi.mock("./remoteLifecycle", () => ({
  bindMachineEnvironment: (...args: unknown[]) => bindMachineEnvironment(...args),
}));

import {
  hostFeatureRequest,
  hostSupports,
  hostToolRequest,
  invalidateFeatureHosts,
  listHostToolMachines,
  captureVoiceToolHost,
  openBrowserFrameStream,
  openDeviceMedia,
  subscribeDeviceVideo,
} from "./hostFeatureClient";
import {
  clearLocalHostMachine,
  localHostChanged,
  replaceLocalHostProjects,
  setLocalHostMachine,
  setLocalHostProjectSessions,
} from "./localHostState";
import type { RemoteMachine } from "./protocol";

describe("hostFeatureRequest", () => {
  it("pins global voice management to the actual Host without resolving any project", async () => {
    const machine = {
      id: "local",
      environmentId: "room-host",
      endpoint: "http://127.0.0.1:3774",
      name: "Local",
    };
    invoke.mockResolvedValue(machine);
    machineCapabilities.mockResolvedValue(["voice.tools.v1"]);
    const host = await captureVoiceToolHost("room-host");
    await host.request("voice.tools.list", { threadId: "room" });
    expect(hostProjectFor).not.toHaveBeenCalled();
    expect(remoteRequest).toHaveBeenCalledWith(
      "local",
      "voice.tools.list",
      { threadId: "room" },
      false,
      false,
      "room-host",
    );
    invoke.mockResolvedValue({ ...machine, environmentId: "replacement" });
    await expect(host.request("voice.tools.call", { threadId: "room" })).rejects.toThrow(
      "captured computer",
    );
    expect(remoteRequest).toHaveBeenCalledTimes(1);
  });
  it("evicts a hung discovery without dispatching a mutation or retaining its late result", async () => {
    vi.useFakeTimers();
    try {
      let late!: (value: unknown) => void;
      invoke.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            late = resolve;
          }),
      );
      const pending = hostFeatureRequest("/hung", "dev.servers", "devServers.list");
      const rejected = expect(pending).rejects.toThrow("Host discovery timed out");
      await vi.advanceTimersByTimeAsync(20_001);
      await rejected;
      expect(remoteRequest).not.toHaveBeenCalled();
      await hostFeatureRequest("/hung", "dev.servers", "devServers.list");
      late({ id: "obsolete", endpoint: "http://old", name: "old" });
      await Promise.resolve();
      await hostFeatureRequest("/hung", "dev.servers", "devServers.list");
      expect(remoteRequest.mock.calls.every(([id]) => id === "local")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  beforeEach(() => {
    invalidateFeatureHosts();
    clearLocalHostMachine();
    replaceLocalHostProjects([]);
    invoke.mockReset();
    remoteRequest.mockReset();
    cachedRemoteSessionSummary.mockReset();
    machineCapabilities.mockReset().mockResolvedValue(["dev.servers"]);
    machineProjects.mockReset().mockResolvedValue([]);
    hostProjectFor.mockReset().mockResolvedValue({ id: "project-1" });
    invoke.mockImplementation(async (command: string) =>
      command === "remote_machines"
        ? []
        : { id: "local", endpoint: "http://127.0.0.1:1", name: "local" },
    );
    remoteRequest.mockResolvedValue([]);
  });

  it("starts the local host launcher once per project", async () => {
    await Promise.all([
      hostFeatureRequest("/repo", "dev.servers", "devServers.list"),
      hostFeatureRequest("/repo", "dev.servers", "devServers.list"),
    ]);
    await hostFeatureRequest("/repo", "dev.servers", "devServers.list");
    expect(invoke.mock.calls.filter(([command]) => command === "local_host_connect")).toHaveLength(
      1,
    );
    expect(remoteRequest).toHaveBeenCalledWith("local", "devServers.list", {
      projectId: "project-1",
    });
  });

  it("resolves again after a failed request", async () => {
    remoteRequest.mockRejectedValueOnce(new Error("gone"));
    await expect(hostFeatureRequest("/repo", "dev.servers", "devServers.list")).rejects.toThrow(
      "gone",
    );
    await hostFeatureRequest("/repo", "dev.servers", "devServers.list");
    expect(invoke.mock.calls.filter(([command]) => command === "local_host_connect")).toHaveLength(
      2,
    );
  });

  it("keeps cached project host discovery on a session-level refusal", async () => {
    remoteRequest.mockRejectedValueOnce(
      new Error("Host rejected request: Session not found on this machine"),
    );
    await expect(
      hostFeatureRequest("/repo", "dev.servers", "pullRequests.links", { sessionId: "draft-1" }),
    ).rejects.toThrow("Session not found on this machine");
    await hostFeatureRequest("/repo", "dev.servers", "pullRequests.links", { sessionId: "s-1" });
    expect(invoke.mock.calls.filter(([command]) => command === "local_host_connect")).toHaveLength(
      1,
    );
  });

  it("uses a same-folder local alias projectId for a session while preserving cross-project boundaries", async () => {
    const localMachine = {
      id: "local",
      environmentId: "local-env",
      endpoint: "http://127.0.0.1:1",
      name: "local",
    } as RemoteMachine;
    invoke.mockImplementation(async (command: string) =>
      command === "remote_machines" ? [] : localMachine,
    );
    const primary = { id: "project-1", cwd: "G:\\work\\App", name: "App" };
    const alias = { id: "project-alias", cwd: "G:/work/App", name: "App" };
    const other = { id: "project-other", cwd: "G:/work/Other", name: "Other" };
    setLocalHostMachine(localMachine);
    replaceLocalHostProjects([primary, alias, other]);
    setLocalHostProjectSessions(alias, [{ id: "alias-session", projectId: alias.id } as never]);
    setLocalHostProjectSessions(other, [{ id: "other-session", projectId: other.id } as never]);

    await hostFeatureRequest("G:/work/App", "dev.servers", "pullRequests.links", {
      sessionId: "alias-session",
    });
    expect(remoteRequest).toHaveBeenLastCalledWith("local", "pullRequests.links", {
      sessionId: "alias-session",
      projectId: "project-alias",
    });

    // Cross-project session must never silently cross into another project's projectId.
    await hostFeatureRequest("G:/work/App", "dev.servers", "pullRequests.links", {
      sessionId: "other-session",
    });
    expect(remoteRequest).toHaveBeenLastCalledWith("local", "pullRequests.links", {
      sessionId: "other-session",
      projectId: "project-1",
    });
  });

  it("uses a same-folder remote alias projectId only when the machine proves the same folder", async () => {
    const mac = {
      id: "mac",
      environmentId: "mac-env",
      endpoint: "https://mac.example",
      name: "Mac",
    } as RemoteMachine;
    invoke.mockImplementation(async (command: string) =>
      command === "remote_machines" ? [mac] : null,
    );
    hostProjectFor.mockResolvedValue({ id: "remote-primary" });
    machineProjects.mockResolvedValue([
      { id: "remote-primary", cwd: "/Users/me/repo", name: "repo" },
      { id: "remote-alias", cwd: "/Users/me/repo/", name: "repo" },
      { id: "remote-other", cwd: "/Users/me/other", name: "other" },
    ]);

    cachedRemoteSessionSummary.mockReturnValueOnce({ id: "s-alias", projectId: "remote-alias" });
    await hostFeatureRequest(
      "remote://mac-env/Users/me/repo",
      "dev.servers",
      "pullRequests.links",
      {
        sessionId: "s-alias",
      },
    );
    expect(remoteRequest).toHaveBeenLastCalledWith("mac", "pullRequests.links", {
      sessionId: "s-alias",
      projectId: "remote-alias",
    });

    cachedRemoteSessionSummary.mockReturnValueOnce({ id: "s-other", projectId: "remote-other" });
    await hostFeatureRequest(
      "remote://mac-env/Users/me/repo",
      "dev.servers",
      "pullRequests.links",
      {
        sessionId: "s-other",
      },
    );
    expect(remoteRequest).toHaveBeenLastCalledWith("mac", "pullRequests.links", {
      sessionId: "s-other",
      projectId: "remote-primary",
    });
  });

  it("re-resolves cached local host discovery when local project identity changes", async () => {
    const localMachine = {
      id: "local",
      environmentId: "local-env",
      endpoint: "http://127.0.0.1:1",
      name: "local",
    } as RemoteMachine;
    invoke.mockImplementation(async (command: string) =>
      command === "remote_machines" ? [] : localMachine,
    );
    setLocalHostMachine(localMachine);
    replaceLocalHostProjects([{ id: "project-1", cwd: "/repo", name: "repo" }]);
    await hostFeatureRequest("/repo", "dev.servers", "devServers.list");
    expect(invoke.mock.calls.filter(([command]) => command === "local_host_connect")).toHaveLength(
      1,
    );
    replaceLocalHostProjects([{ id: "project-rebased", cwd: "/repo", name: "repo" }]);
    localHostChanged();
    hostProjectFor.mockResolvedValueOnce({ id: "project-rebased" });
    await hostFeatureRequest("/repo", "dev.servers", "devServers.list");
    expect(invoke.mock.calls.filter(([command]) => command === "local_host_connect")).toHaveLength(
      2,
    );
    expect(remoteRequest).toHaveBeenLastCalledWith("local", "devServers.list", {
      projectId: "project-rebased",
    });
  });

  it("uses the host now running on this computer before an older saved local link", async () => {
    invoke.mockImplementation(async (command: string) =>
      command === "remote_machines"
        ? [{ id: "legacy", endpoint: "http://127.0.0.1:3774", name: "local" }]
        : { id: "current", endpoint: "http://127.0.0.1:3776", name: "local" },
    );
    await hostFeatureRequest("/repo", "dev.servers", "devServers.list");
    expect(remoteRequest).toHaveBeenCalledWith("current", "devServers.list", {
      projectId: "project-1",
    });
  });

  it("rejects tools the host does not offer", async () => {
    await expect(hostFeatureRequest("/repo", "device.host", "devices.status")).rejects.toThrow(
      "Update",
    );
  });

  it("answers whether the project's Host offers a capability and fails only without a Host", async () => {
    expect(await hostSupports("/repo", "dev.servers")).toBe(true);
    expect(await hostSupports("/repo", "device.host")).toBe(false);
    invalidateFeatureHosts();
    invoke.mockImplementation(async (command: string) =>
      command === "remote_machines" ? [] : null,
    );
    await expect(hostSupports("/repo", "dev.servers")).rejects.toThrow("not connected");
  });
});

describe("explicit host tool targets", () => {
  const local: RemoteMachine = {
    id: "local",
    name: "Desktop",
    environmentId: "local-env",
    endpoint: "http://127.0.0.1:3776",
    localHost: true,
  };
  const mac: RemoteMachine = {
    id: "mac",
    name: "MacBook",
    environmentId: "mac-env",
    endpoint: "https://mac.example",
  };
  it("opens browser media on the same Host and scope as the panel", async () => {
    machineCapabilities.mockResolvedValue(["browser.frames.binary.v1"]);
    const scope = { sessionId: "session-1", ownerPresentationScope: "presentation-1" };
    await openBrowserFrameStream("/repo", { kind: "project" }, scope);
    const older = await openBrowserFrameStream(
      "/repo",
      { kind: "machine", machineId: mac.id },
      scope,
    );
    // A Host without streamed input keeps the browser.input request.
    expect(older.send).toBeUndefined();
    machineCapabilities.mockResolvedValue(["browser.frames.binary.v1", "browser.input.stream.v1"]);
    const events = vi.fn();
    const streamed = await openBrowserFrameStream("/repo", { kind: "project" }, scope, events);
    await streamed.send!('{"type":"input"}');
    expect(invoke).toHaveBeenLastCalledWith("remote_browser_frames_send", {
      viewerId: expect.anything(),
      message: '{"type":"input"}',
    });
    expect(invoke).toHaveBeenCalledWith("remote_browser_frames_open", {
      machineId: local.id,
      environmentId: local.environmentId,
      scope: { projectId: "owning-project", sessionId: "session-1" },
      events: expect.objectContaining({ onmessage: events }),
    });
    expect(invoke).toHaveBeenCalledWith("remote_browser_frames_open", {
      machineId: mac.id,
      environmentId: mac.environmentId,
      scope: { ownerPresentationScope: "presentation-1" },
      events: expect.anything(),
    });
    expect(remoteRequest).not.toHaveBeenCalled();
    // A click's release must not overtake its press.
    let accept!: () => void;
    const messages: unknown[] = [];
    invoke.mockImplementation((_command: string, args?: Record<string, unknown>) => {
      messages.push(args?.message);
      return messages.length === 1
        ? new Promise<void>((resolve) => {
            accept = resolve;
          })
        : Promise.resolve();
    });
    const sent = [streamed.send!("down"), streamed.send!("up")];
    await vi.waitFor(() => expect(messages).toEqual(["down"]));
    accept();
    await Promise.all(sent);
    expect(messages).toEqual(["down", "up"]);
  });
  beforeEach(() => {
    invalidateFeatureHosts();
    invoke
      .mockReset()
      .mockImplementation(async (command: string) =>
        command === "local_host_connect" ? local : [local, mac],
      );
    remoteRequest.mockReset().mockResolvedValue({ ok: true });
    machineCapabilities
      .mockReset()
      .mockResolvedValue([
        "dev.servers",
        "device.host",
        "browser.shared",
        "browser.shared.setup",
        "browser.annotation",
        "resources.diagnostics",
        "host.tools.machine-targets",
      ]);
    hostProjectFor.mockReset().mockResolvedValue({ id: "owning-project" });
  });

  it("keeps default requests on the conversation's owning project", async () => {
    await hostToolRequest("remote://mac-env/Users/user/repo", "device.host", "devices.status", {
      sessionId: "mac-session",
    });
    expect(hostProjectFor).toHaveBeenCalledWith(mac, "remote://mac-env/Users/user/repo");
    expect(remoteRequest).toHaveBeenCalledWith("mac", "devices.status", {
      projectId: "owning-project",
      sessionId: "mac-session",
    });
    expect(invoke).not.toHaveBeenCalledWith("local_host_connect");
  });
  it("routes only the exact assistant and desktop owner methods with their advertised capability", async () => {
    machineCapabilities.mockResolvedValue([
      "assistant.v1",
      "desktop.control.v1",
      "personal.accounts.v1",
      "smartHome.v1",
      "webResearch.v1",
    ]);
    for (const [capability, method, params] of [
      ["assistant.v1", "assistant.request", { op: "threads.open", projectId: "canonical-remote" }],
      ["desktop.control.v1", "desktop.request", { op: "status" }],
      ["desktop.control.v1", "desktop.helper.request", { op: "status" }],
      ["personal.accounts.v1", "personal.accounts", { op: "list" }],
      ["smartHome.v1", "smartHome.status", {}],
      ["smartHome.v1", "smartHome.save", { baseUrl: "https://home.example.com" }],
      ["smartHome.v1", "smartHome.test", {}],
      ["smartHome.v1", "smartHome.remove", {}],
      ["smartHome.v1", "smartHome.everyday", { op: "list" }],
      ["webResearch.v1", "webResearch.status", {}],
    ] as const) {
      await hostToolRequest("", capability, method, params, { kind: "local" });
      expect(remoteRequest).toHaveBeenLastCalledWith(
        "local",
        method,
        params,
        false,
        false,
        "local-env",
      );
    }
    expect(hostProjectFor).not.toHaveBeenCalled();
    await expect(
      hostToolRequest(
        "",
        "browser.shared",
        "assistant.request",
        { op: "snapshot" },
        { kind: "local" },
      ),
    ).rejects.toThrow("explicit computer and capability");
    await expect(
      hostToolRequest("", "assistant.v1", "assistant.request", {}, { kind: "project" }),
    ).rejects.toThrow("explicit computer and capability");
    await expect(
      hostToolRequest("", "assistant.v1", "assistant.request.unsafe", {}, { kind: "local" }),
    ).rejects.toThrow("cannot use another computer");
  });
  it("pins remote assistant IDs to the captured environment and refuses changed routes before disclosure", async () => {
    machineCapabilities.mockResolvedValue(["assistant.v1"]);
    const request = {
      op: "threads.append",
      threadId: "remote-thread",
      sessionId: "actual-remote",
      idempotencyKey: "original-id",
      text: "accepted speech",
    };
    await hostToolRequest(
      "",
      "assistant.v1",
      "assistant.request",
      request,
      { kind: "machine", machineId: "mac" },
      "mac-env",
    );
    expect(remoteRequest).toHaveBeenCalledWith(
      "mac",
      "assistant.request",
      request,
      false,
      false,
      "mac-env",
    );
    await expect(
      hostToolRequest(
        "",
        "assistant.v1",
        "assistant.request",
        request,
        { kind: "machine", machineId: "mac" },
        "other-env",
      ),
    ).rejects.toThrow("captured computer");
    remoteRequest.mockImplementationOnce(async () => {
      invoke.mockResolvedValue([local, { ...mac, environmentId: "replaced" }]);
      return { ok: true };
    });
    await expect(
      hostToolRequest(
        "",
        "assistant.v1",
        "assistant.request",
        request,
        { kind: "machine", machineId: "mac" },
        "mac-env",
      ),
    ).rejects.toThrow("captured computer");
    expect(hostProjectFor).not.toHaveBeenCalled();
  });
  it("checks owner capability and captured machine again before any delayed dispatch", async () => {
    let release!: (value: string[]) => void;
    machineCapabilities.mockImplementationOnce(() => new Promise((done) => (release = done)));
    const pending = hostToolRequest(
      "",
      "assistant.v1",
      "assistant.request",
      { op: "threads.open", projectId: "original" },
      { kind: "machine", machineId: "mac" },
      "mac-env",
    );
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    invoke.mockResolvedValue([local, { ...mac, environmentId: "new-environment" }]);
    release(["assistant.v1"]);
    await expect(pending).rejects.toThrow("captured computer");
    expect(remoteRequest).not.toHaveBeenCalled();
    invalidateFeatureHosts();
    invoke.mockResolvedValue([local, mac]);
    machineCapabilities.mockResolvedValue([]);
    for (const [capability, method] of [
      ["assistant.v1", "assistant.request"],
      ["desktop.control.v1", "desktop.request"],
      ["desktop.control.v1", "desktop.helper.request"],
    ])
      await expect(
        hostToolRequest("", capability, method, {}, { kind: "machine", machineId: "mac" }),
      ).rejects.toThrow("Update");
    expect(remoteRequest).not.toHaveBeenCalled();
  });

  it("uses this computer for a remote conversation without registering its directory", async () => {
    await Promise.all([
      hostToolRequest(
        "remote://mac-env/Users/user/repo",
        "device.host",
        "devices.status",
        {
          projectId: "mac-project",
          sessionId: "mac-session",
        },
        { kind: "local" },
      ),
      hostToolRequest(
        "remote://mac-env/Users/user/repo",
        "resources.diagnostics",
        "resources.read",
        {},
        { kind: "local" },
      ),
    ]);
    expect(invoke.mock.calls.filter(([method]) => method === "local_host_connect")).toHaveLength(1);
    expect(hostProjectFor).not.toHaveBeenCalled();
    expect(remoteRequest).toHaveBeenCalledWith("local", "devices.status", {});
    expect(remoteRequest).toHaveBeenCalledWith("local", "resources.read", {});
  });

  it("runs realtime and cloud voice requests on this computer", async () => {
    machineCapabilities.mockResolvedValue([
      "voice.realtime.v2",
      "voice.cloud.v1",
      "voice.call.default.v1",
      "voice.local.setup.v1",
    ]);
    await hostToolRequest(
      "G:/repo",
      "voice.realtime.v2",
      "voice.realtime.secret",
      { provider: "openai" },
      { kind: "local" },
    );
    await hostToolRequest("G:/repo", "voice.cloud.v1", "voice.cloud.status", {}, { kind: "local" });
    await hostToolRequest(
      "",
      "voice.call.default.v1",
      "voice.call.desktopDefault",
      { mode: "openai" },
      { kind: "local" },
    );
    expect(remoteRequest).toHaveBeenCalledWith("local", "voice.call.desktopDefault", {
      mode: "openai",
    });
    expect(remoteRequest).toHaveBeenCalledWith("local", "voice.realtime.secret", {
      provider: "openai",
    });
    expect(remoteRequest).toHaveBeenCalledWith("local", "voice.cloud.status", {});
    for (const method of [
      "voice.local.models",
      "voice.local.modelAction",
      "voice.local.modelStatus",
      "voice.local.modelCancel",
    ]) {
      await hostToolRequest("G:/repo", "voice.local.setup.v1", method, {}, { kind: "local" });
      expect(remoteRequest).toHaveBeenCalledWith("local", method, {});
    }
    await hostToolRequest("G:/repo", "voice.cloud.v1", "voice.cloud.models", {}, { kind: "local" });
    expect(remoteRequest).toHaveBeenCalledWith("local", "voice.cloud.models", {});
  });

  it("uses the selected MacBook for a local conversation and omits foreign project/session IDs", async () => {
    await hostToolRequest(
      "G:/repo",
      "device.host",
      "devices.boot",
      {
        projectId: "windows-project",
        sessionId: "windows-session",
        deviceId: "ios-simulator",
      },
      { kind: "machine", machineId: "mac" },
    );
    expect(remoteRequest).toHaveBeenCalledWith("mac", "devices.boot", {
      deviceId: "ios-simulator",
    });
    expect(hostProjectFor).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith("local_host_connect");
  });

  it("never falls back when the selected computer was removed or the local host fails", async () => {
    await expect(
      hostToolRequest(
        "G:/repo",
        "device.host",
        "devices.status",
        {},
        {
          kind: "machine",
          machineId: "removed",
        },
      ),
    ).rejects.toThrow("no longer connected");
    expect(invoke).not.toHaveBeenCalledWith("local_host_connect");
    invoke.mockImplementation(async () => {
      throw new Error("local launcher failed");
    });
    await expect(
      hostToolRequest(
        "remote://mac-env/repo",
        "device.host",
        "devices.status",
        {},
        {
          kind: "local",
        },
      ),
    ).rejects.toThrow("local launcher failed");
    expect(remoteRequest).not.toHaveBeenCalled();
    expect(hostProjectFor).not.toHaveBeenCalled();
  });

  it("re-resolves a failed explicit host without choosing this computer", async () => {
    const target = { kind: "machine", machineId: "mac" } as const;
    remoteRequest.mockRejectedValueOnce(new Error("Mac offline"));
    await expect(
      hostToolRequest("G:/repo", "browser.shared", "browser.status", {}, target),
    ).rejects.toThrow("Mac offline");
    await hostToolRequest("G:/repo", "browser.shared", "browser.status", {}, target);
    expect(invoke.mock.calls.filter(([method]) => method === "remote_machines")).toHaveLength(2);
    expect(invoke).not.toHaveBeenCalledWith("local_host_connect");
    expect(remoteRequest.mock.calls.map(([id]) => id)).toEqual(["mac", "mac"]);
  });

  it("requires machine-target support for projectless device and browser setup operations", async () => {
    machineCapabilities.mockResolvedValue([
      "device.host",
      "browser.shared",
      "browser.shared.setup",
      "resources.diagnostics",
    ]);
    for (const [capability, method] of [
      ["device.host", "devices.status"],
      ["browser.shared.setup", "browser.setup"],
    ]) {
      await expect(
        hostToolRequest(
          "G:/repo",
          capability,
          method,
          {},
          {
            kind: "machine",
            machineId: "mac",
          },
        ),
      ).rejects.toThrow("Update");
    }
    expect(remoteRequest).not.toHaveBeenCalled();
    await hostToolRequest(
      "G:/repo",
      "browser.shared",
      "browser.status",
      {},
      { kind: "machine", machineId: "mac" },
    );
    await hostToolRequest(
      "G:/repo",
      "resources.diagnostics",
      "resources.read",
      {},
      { kind: "machine", machineId: "mac" },
    );
    expect(remoteRequest).toHaveBeenCalledWith("mac", "browser.status", {});
    expect(remoteRequest).toHaveBeenCalledWith("mac", "resources.read", {});
  });

  it("does not retarget project tools or authorize unknown host methods", async () => {
    for (const method of ["devServers.list", "browser.execute", "devices.exec"]) {
      await expect(
        hostToolRequest(
          "G:/repo",
          "dev.servers",
          method,
          {},
          {
            kind: "machine",
            machineId: "mac",
          },
        ),
      ).rejects.toThrow("follows the conversation's project");
    }
    expect(invoke).not.toHaveBeenCalled();
    expect(remoteRequest).not.toHaveBeenCalled();
  });

  describe("SSH device sources", () => {
    const sourceId = "ssh:0123456789abcdef";
    const target = { kind: "deviceSource", sourceId } as const;
    beforeEach(() => {
      machineCapabilities
        .mockReset()
        .mockResolvedValue(["device.host", "host.tools.machine-targets", "devices.sources.ssh.v1"]);
    });

    it("sends device-less methods to this computer's Host with the source ID", async () => {
      for (const method of [
        "devices.status",
        "devices.setup",
        "devices.start",
        "devices.stop",
        "devices.list",
        "devices.preflight",
      ]) {
        remoteRequest.mockClear();
        await hostToolRequest("G:/repo", "device.host", method, { agentAccess: true }, target);
        expect(remoteRequest).toHaveBeenCalledWith(local.id, method, {
          agentAccess: true,
          sourceId,
        });
      }
    });

    it("leaves device-scoped methods untouched so composite device IDs travel as plain strings", async () => {
      const deviceId = `${sourceId}:ios:ABCD`;
      await hostToolRequest("G:/repo", "device.host", "devices.capture", { deviceId }, target);
      expect(remoteRequest).toHaveBeenCalledWith(local.id, "devices.capture", { deviceId });
    });

    it("never routes a source to a remote machine and refuses non-device tools", async () => {
      await expect(
        hostToolRequest("G:/repo", "browser.shared", "browser.status", {}, target),
      ).rejects.toThrow("only serves device tools");
      await expect(
        hostToolRequest("G:/repo", "device.host", "devices.list", {}, target, "env"),
      ).rejects.toThrow("only serves device tools");
      expect(remoteRequest).not.toHaveBeenCalled();
    });

    it("refuses a Host without the capability before dispatch", async () => {
      machineCapabilities.mockResolvedValue(["device.host", "host.tools.machine-targets"]);
      await expect(
        hostToolRequest("G:/repo", "device.host", "devices.list", {}, target),
      ).rejects.toThrow("Update bycoda Host");
      expect(remoteRequest).not.toHaveBeenCalled();
    });

    it("sends the owner source methods only to this computer's Host", async () => {
      machineCapabilities.mockResolvedValue(["devices.sources.ssh.v1"]);
      await hostToolRequest(
        "",
        "devices.sources.ssh.v1",
        "devices.sources.connect",
        { id: sourceId, endpoint: { host: "mac.test" } },
        { kind: "local" },
      );
      expect(remoteRequest).toHaveBeenCalledWith(
        local.id,
        "devices.sources.connect",
        { id: sourceId, endpoint: { host: "mac.test" } },
        false,
        false,
        local.environmentId,
      );
      await expect(
        hostToolRequest(
          "",
          "devices.sources.ssh.v1",
          "devices.sources.list",
          {},
          { kind: "project" },
        ),
      ).rejects.toThrow("explicit computer");
    });

    it("opens the device video subscription on this computer's Host", async () => {
      acquireRemoteHostRuntime.mockReturnValue(undefined);
      machineCapabilities.mockResolvedValue([
        "device.host",
        "transport.ws.devices.video.v1",
        "devices.sources.ssh.v1",
      ]);
      await expect(
        subscribeDeviceVideo("G:/repo", target, `${sourceId}:ios:ABCD`, vi.fn(), vi.fn()),
      ).rejects.toThrow("RPC_WS_UNSUPPORTED");
      expect(bindMachineEnvironment).toHaveBeenCalledWith(local.id, local.environmentId);
    });
  });

  it("routes log reads to the selected machine without foreign conversation identity", async () => {
    machineCapabilities.mockResolvedValue(["runtime.logs"]);
    invoke.mockResolvedValue([
      { id: "mac", name: "Mac", environmentId: "mac-env", endpoint: "ssh://mac" },
    ]);
    await hostToolRequest(
      "G:/repo",
      "runtime.logs",
      "runtimeLogs.read",
      {
        projectId: "windows-project",
        sessionId: "windows-session",
        after: 12,
        limit: 100,
      },
      { kind: "machine", machineId: "mac" },
    );
    expect(remoteRequest).toHaveBeenCalledWith("mac", "runtimeLogs.read", {
      after: 12,
      limit: 100,
    });
    expect(hostProjectFor).not.toHaveBeenCalled();
  });

  it("keeps browser annotations bound to the owning project", async () => {
    await expect(
      hostToolRequest(
        "G:/repo",
        "browser.annotation",
        "browser.annotation.start",
        {
          sessionId: "windows-session",
        },
        { kind: "machine", machineId: "mac" },
      ),
    ).rejects.toThrow("only on this project's computer");
    expect(hostProjectFor).not.toHaveBeenCalled();
    expect(remoteRequest).not.toHaveBeenCalled();
    await hostToolRequest(
      "remote://mac-env/Users/user/repo",
      "browser.annotation",
      "browser.annotation.start",
      {
        sessionId: "mac-session",
      },
      { kind: "machine", machineId: "mac" },
    );
    expect(remoteRequest).toHaveBeenCalledWith("mac", "browser.annotation.start", {
      projectId: "owning-project",
      sessionId: "mac-session",
    });
  });

  it("discovers this computer and remote machines without opening conversation projects", async () => {
    invoke.mockImplementation(async (command: string) =>
      command === "local_host_connect"
        ? local
        : [
            { ...local, id: "old-local", endpoint: "http://127.0.0.1:3774" },
            local,
            mac,
            { ...mac, id: "mac-alternate" },
          ],
    );
    expect(await listHostToolMachines()).toEqual([local, mac]);
    expect(hostProjectFor).not.toHaveBeenCalled();
    expect(remoteRequest).not.toHaveBeenCalled();
  });
});

describe("subscribeDeviceVideo", () => {
  const local: RemoteMachine = {
    id: "local",
    name: "Desktop",
    environmentId: "local-env",
    endpoint: "http://127.0.0.1:3776",
    localHost: true,
  };
  const mac: RemoteMachine = {
    id: "mac",
    name: "MacBook",
    environmentId: "mac-env",
    endpoint: "https://mac.example",
  };
  const videoCapabilities = ["device.host", "transport.ws.devices.video.v1"];
  const chunk = { cursor: 1, reset: true, base64: "AAAA", width: 390, height: 844 };
  let retainOptions: {
    parse: (value: unknown) => { success: boolean; data?: unknown };
    commit: (value: unknown, input: { isCurrent: () => boolean }) => void;
    closed: () => void;
    onError: (error: unknown) => void;
  };
  let retainRelease: ReturnType<typeof vi.fn>;
  let routeRelease: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invalidateFeatureHosts();
    invoke
      .mockReset()
      .mockImplementation(async (command: string) =>
        command === "local_host_connect" ? local : [local, mac],
      );
    remoteRequest.mockReset().mockResolvedValue({ ok: true });
    machineCapabilities.mockReset().mockResolvedValue(videoCapabilities);
    hostProjectFor.mockReset().mockResolvedValue({ id: "owning-project" });
    bindMachineEnvironment.mockReset();
    retainRelease = vi.fn();
    routeRelease = vi.fn();
    retainOptions = undefined as unknown as typeof retainOptions;
    acquireRemoteHostRuntime.mockReset().mockImplementation(() => ({
      runtime: {
        retain: vi.fn((_key: unknown, options: typeof retainOptions) => {
          retainOptions = options;
          return retainRelease;
        }),
      },
      release: routeRelease,
    }));
  });

  it("refuses an old Host that lacks the video transport without acquiring a connection", async () => {
    machineCapabilities.mockResolvedValue(["device.host"]);
    await expect(
      subscribeDeviceVideo(
        "G:/repo",
        { kind: "machine", machineId: "mac" },
        "ios-simulator",
        vi.fn(),
        vi.fn(),
      ),
    ).rejects.toThrow("RPC_WS_UNSUPPORTED");
    expect(acquireRemoteHostRuntime).not.toHaveBeenCalled();
    expect(bindMachineEnvironment).not.toHaveBeenCalled();
    expect(remoteRequest).not.toHaveBeenCalled();
  });

  it("subscribes only to the exact targeted machine and never falls back to this computer", async () => {
    const pending = subscribeDeviceVideo(
      "G:/repo",
      { kind: "machine", machineId: "mac" },
      "ios-simulator",
      vi.fn(),
      vi.fn(),
    );
    await vi.waitFor(() => expect(retainOptions).toBeDefined());
    retainOptions.commit({ success: true, data: chunk }, { isCurrent: () => true });
    const close = await pending;
    expect(bindMachineEnvironment).toHaveBeenCalledWith("mac", "mac-env");
    expect(acquireRemoteHostRuntime).toHaveBeenCalledTimes(1);
    expect(acquireRemoteHostRuntime).toHaveBeenCalledWith("mac");
    expect(invoke).not.toHaveBeenCalledWith("local_host_connect");
    expect(hostProjectFor).not.toHaveBeenCalled();
    expect(remoteRequest).not.toHaveBeenCalled();
    close();
  });

  it("fails without any fallback when the targeted machine is no longer connected", async () => {
    await expect(
      subscribeDeviceVideo(
        "G:/repo",
        { kind: "machine", machineId: "removed" },
        "ios-simulator",
        vi.fn(),
        vi.fn(),
      ),
    ).rejects.toThrow("no longer connected");
    expect(invoke).not.toHaveBeenCalledWith("local_host_connect");
    expect(acquireRemoteHostRuntime).not.toHaveBeenCalled();
  });

  it("delivers committed chunks and reports later stream errors through onError", async () => {
    const onChunk = vi.fn();
    const onError = vi.fn();
    const pending = subscribeDeviceVideo(
      "G:/repo",
      { kind: "local" },
      "ios-simulator",
      onChunk,
      onError,
    );
    await vi.waitFor(() => expect(retainOptions).toBeDefined());
    expect(retainOptions.parse(chunk)).toMatchObject({ success: true });
    retainOptions.commit({ success: true, data: chunk }, { isCurrent: () => true });
    const close = await pending;
    expect(onChunk).toHaveBeenCalledWith(chunk);
    const failure = new Error("socket reset");
    retainOptions.onError(failure);
    expect(onError).toHaveBeenCalledWith(failure);
    expect(routeRelease).not.toHaveBeenCalled();
    close();
    expect(retainRelease).toHaveBeenCalledTimes(1);
    expect(routeRelease).toHaveBeenCalledTimes(1);
    close();
    expect(retainRelease).toHaveBeenCalledTimes(1);
    expect(routeRelease).toHaveBeenCalledTimes(1);
  });

  it("releases the retained route when the Host closes before the first chunk", async () => {
    const onError = vi.fn();
    const pending = subscribeDeviceVideo(
      "G:/repo",
      { kind: "machine", machineId: "mac" },
      "ios-simulator",
      vi.fn(),
      onError,
    );
    await vi.waitFor(() => expect(retainOptions).toBeDefined());
    retainOptions.closed();
    await expect(pending).rejects.toThrow("Device video connection closed.");
    expect(onError).not.toHaveBeenCalled();
    expect(retainRelease).toHaveBeenCalledTimes(1);
    expect(routeRelease).toHaveBeenCalledTimes(1);
  });

  it("times out a silent setup, releases everything, and ignores a late first chunk", async () => {
    vi.useFakeTimers();
    try {
      const onChunk = vi.fn();
      const pending = subscribeDeviceVideo(
        "G:/repo",
        { kind: "machine", machineId: "mac" },
        "ios-simulator",
        onChunk,
        vi.fn(),
      );
      const rejected = expect(pending).rejects.toThrow("Device video subscription timed out");
      await vi.advanceTimersByTimeAsync(6_001);
      await rejected;
      expect(retainRelease).toHaveBeenCalledTimes(1);
      expect(routeRelease).toHaveBeenCalledTimes(1);
      retainOptions.commit({ success: true, data: chunk }, { isCurrent: () => true });
      expect(onChunk).not.toHaveBeenCalled();
      expect(routeRelease).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("openDeviceMedia", () => {
  const local: RemoteMachine = {
    id: "local",
    name: "Desktop",
    environmentId: "local-env",
    endpoint: "http://127.0.0.1:3776",
    localHost: true,
  };
  const mac: RemoteMachine = {
    id: "mac",
    name: "MacBook",
    environmentId: "mac-env",
    endpoint: "https://mac.example",
  };

  beforeEach(() => {
    invalidateFeatureHosts();
    invoke.mockReset().mockImplementation(async (command: string) => {
      if (command === "local_host_connect") return local;
      if (command === "remote_machines") return [local, mac];
      if (command === "device_media_open") return "media-1";
      return undefined;
    });
    remoteRequest.mockReset();
    machineCapabilities.mockReset().mockResolvedValue(["device.host", "devices.media.binary.v1"]);
    hostProjectFor.mockReset().mockResolvedValue({ id: "owning-project" });
  });

  it("refuses SSH device sources and Hosts without devices.media.binary.v1", async () => {
    await expect(
      openDeviceMedia(
        "G:/repo",
        { kind: "deviceSource", sourceId: "ssh:0123456789abcdef" },
        "ssh:0123456789abcdef:ios:ABCD",
        vi.fn(),
        vi.fn(),
      ),
    ).rejects.toThrow("DEVICE_MEDIA_UNSUPPORTED");
    expect(invoke).not.toHaveBeenCalledWith("device_media_open", expect.anything());

    machineCapabilities.mockResolvedValue(["device.host", "transport.ws.devices.video.v1"]);
    await expect(
      openDeviceMedia("G:/repo", { kind: "local" }, "emulator-5554", vi.fn(), vi.fn()),
    ).rejects.toThrow("DEVICE_MEDIA_UNSUPPORTED");
    expect(invoke).not.toHaveBeenCalledWith("device_media_open", expect.anything());
  });

  it("opens native device media with project scope, forwards packets, sends messages and closes", async () => {
    let channel: { onmessage?: (payload: unknown) => void } | undefined;
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "local_host_connect") return local;
      if (command === "remote_machines") return [local, mac];
      if (command === "device_media_open") {
        channel = args?.packets as { onmessage?: (payload: unknown) => void };
        return "media-42";
      }
      return undefined;
    });
    const onPacket = vi.fn();
    const onClose = vi.fn();
    const connection = await openDeviceMedia(
      "G:/repo",
      { kind: "project" },
      "emulator-5554",
      onPacket,
      onClose,
    );
    expect(invoke).toHaveBeenCalledWith(
      "device_media_open",
      expect.objectContaining({
        machineId: local.id,
        environmentId: local.environmentId,
        scope: { projectId: "owning-project" },
        deviceId: "emulator-5554",
      }),
    );

    const payload = new Uint8Array([2, 123, 125]);
    channel?.onmessage?.(payload.buffer);
    expect(onPacket).toHaveBeenCalledTimes(1);
    expect([...onPacket.mock.calls[0]![0]]).toEqual([2, 123, 125]);

    await connection.send('{"type":"keyframe"}');
    expect(invoke).toHaveBeenCalledWith("device_media_send", {
      mediaId: "media-42",
      message: '{"type":"keyframe"}',
    });

    // Empty packet from native signals EOF.
    channel?.onmessage?.(new ArrayBuffer(0));
    expect(onClose).toHaveBeenCalledTimes(1);
    await expect(connection.send('{"type":"keyframe"}')).rejects.toThrow("ended");
  });

  it("hands a lease to native before the touch sent in the same tick", async () => {
    const connection = await openDeviceMedia(
      "G:/repo",
      { kind: "local" },
      "emulator-5554",
      vi.fn(),
      vi.fn(),
    );
    let accept!: () => void;
    const messages: unknown[] = [];
    invoke.mockImplementation((_command: string, args?: Record<string, unknown>) => {
      messages.push(args?.message);
      return messages.length === 1
        ? new Promise<void>((resolve) => {
            accept = resolve;
          })
        : Promise.resolve();
    });
    const lease = connection.send("lease");
    const touch = connection.send("touch");
    await vi.waitFor(() => expect(messages).toEqual(["lease"]));
    accept();
    await Promise.all([lease, touch]);
    expect(messages).toEqual(["lease", "touch"]);
  });

  it("opens explicit remote machine device media with empty scope and invokes close once", async () => {
    const connection = await openDeviceMedia(
      "G:/repo",
      { kind: "machine", machineId: mac.id },
      "ios-sim",
      vi.fn(),
      vi.fn(),
    );
    expect(invoke).toHaveBeenCalledWith(
      "device_media_open",
      expect.objectContaining({
        machineId: mac.id,
        environmentId: mac.environmentId,
        scope: {},
        deviceId: "ios-sim",
      }),
    );
    connection.close();
    connection.close();
    expect(invoke.mock.calls.filter(([command]) => command === "device_media_close")).toEqual([
      ["device_media_close", { mediaId: "media-1" }],
    ]);
  });
});
