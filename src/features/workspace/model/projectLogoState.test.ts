// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const SHRUNK_PNG = "data:image/png;base64,iVBORw0KGgoAAA==";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  remoteMachineFor: vi.fn(),
  remoteRequest: vi.fn(),
  readMachineAvailability: vi.fn(),
  subscribeAvailability: vi.fn(),
  subscribeRemoteRecovered: vi.fn(),
  isProjectLocked: vi.fn(),
  subscribeGroupLock: vi.fn(),
  rasterizeSquareLogo: vi.fn(),
  knownProjectPaths: vi.fn(),
  onRecovered: undefined as ((env?: string) => void) | undefined,
  onAvailability: undefined as (() => void) | undefined,
  onLockChange: undefined as (() => void) | undefined,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../../shared/lib/rasterizeSquareLogo", () => ({
  rasterizeSquareLogo: mocks.rasterizeSquareLogo,
}));
vi.mock("../../connections/public/connections", () => ({
  remoteMachineFor: mocks.remoteMachineFor,
  remoteRequest: mocks.remoteRequest,
}));
vi.mock("../../connections/public/machineAvailability", () => ({
  readMachineAvailability: mocks.readMachineAvailability,
  subscribeAvailability: mocks.subscribeAvailability,
}));
vi.mock("../../connections/public/remoteHealth", () => ({
  subscribeRemoteRecovered: mocks.subscribeRemoteRecovered,
}));
vi.mock("../../group-lock/public/projectLock", () => ({
  isProjectLocked: mocks.isProjectLocked,
  subscribeGroupLock: mocks.subscribeGroupLock,
}));
vi.mock("../../projects/model/recents", async (original) => ({
  ...(await original<typeof import("../../projects/model/recents")>()),
  knownProjectPaths: mocks.knownProjectPaths,
}));

async function load() {
  vi.resetModules();
  const state = await import("./projectLogoState");
  const groups = await import("./tabGroups");
  return { ...state, ...groups };
}

async function settled(spy = mocks.invoke) {
  await vi.waitFor(() => expect(spy).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("shipped project logos", () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.invoke.mockReset();
    mocks.remoteMachineFor.mockReset();
    mocks.remoteRequest.mockReset();
    mocks.readMachineAvailability.mockReset().mockReturnValue({ available: true });
    mocks.onAvailability = undefined;
    mocks.subscribeAvailability.mockReset().mockImplementation((listener) => {
      mocks.onAvailability = listener;
      return () => undefined;
    });
    mocks.onRecovered = undefined;
    mocks.subscribeRemoteRecovered.mockReset().mockImplementation((listener) => {
      mocks.onRecovered = listener;
      return () => undefined;
    });
    mocks.isProjectLocked.mockReset().mockReturnValue(false);
    mocks.onLockChange = undefined;
    mocks.subscribeGroupLock.mockReset().mockImplementation((listener) => {
      mocks.onLockChange = listener;
      return () => undefined;
    });
    mocks.rasterizeSquareLogo.mockReset().mockResolvedValue(SHRUNK_PNG);
    mocks.knownProjectPaths.mockReset().mockReturnValue([]);
  });

  it("ignores an answer that is not a path", async () => {
    mocks.invoke.mockResolvedValue({ unexpected: true });
    const { resolveTabGroupLogo } = await load();
    expect(resolveTabGroupLogo("c:/work/p", {})).toBeNull();
    await settled();
    expect(resolveTabGroupLogo("c:/work/p", {})).toBeNull();
  });

  it("detects once, then shows the shipped logo and announces it", async () => {
    mocks.invoke.mockResolvedValue("/data/project-logos/auto-p.svg");
    const { detectedProjectLogo, resolveTabGroupLogo, TAB_GROUP_LOGOS_CHANGED } = await load();
    const changed = vi.fn();
    window.addEventListener(TAB_GROUP_LOGOS_CHANGED, changed);

    expect(resolveTabGroupLogo("c:/work/p", {})).toBeNull();
    await settled();
    expect(mocks.invoke).toHaveBeenCalledWith("detect_project_logo", { project: "c:/work/p" });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(resolveTabGroupLogo("c:/work/p", {})).toBe("/data/project-logos/auto-p.svg");
    detectedProjectLogo("c:/work/p");
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    window.removeEventListener(TAB_GROUP_LOGOS_CHANGED, changed);
  });

  it("remembers the last answer across launches", async () => {
    mocks.invoke.mockResolvedValue("/data/auto-p.png");
    await load().then(({ detectedProjectLogo }) => detectedProjectLogo("c:/work/p"));
    await settled();
    mocks.invoke.mockReturnValue(new Promise(() => undefined));
    const { detectedProjectLogo } = await load();
    expect(detectedProjectLogo("c:/work/p")).toBe("/data/auto-p.png");
  });

  it("lets a chosen logo or mascot win", async () => {
    mocks.invoke.mockResolvedValue("/data/auto-p.svg");
    const { detectedProjectLogo, resolveTabGroupLogo, saveTabGroupMascot } = await load();
    detectedProjectLogo("c:/work/p");
    await settled();
    expect(resolveTabGroupLogo("c:/work/p", { "c:/work/p": "/data/mine.png" })).toBe(
      "/data/mine.png",
    );
    saveTabGroupMascot("c:/work/p", "fox");
    expect(resolveTabGroupLogo("c:/work/p", {})).toBeNull();
    saveTabGroupMascot("c:/work/p", null);
    expect(resolveTabGroupLogo("c:/work/p", {})).toBe("/data/auto-p.svg");
  });

  it("stores remote logos as a small PNG, refreshes them at the next launch, and keeps hand-chosen logos per computer", async () => {
    const svgBase64 = btoa("<svg><rect/></svg>");
    mocks.remoteMachineFor.mockResolvedValue({ id: "machine-1" });
    mocks.remoteRequest.mockResolvedValue({
      ext: "svg",
      mimeType: "image/svg+xml",
      dataBase64: svgBase64,
    });
    const { detectedProjectLogo, resolveTabGroupLogo, TAB_GROUP_LOGOS_CHANGED } = await load();
    const changed = vi.fn();
    window.addEventListener(TAB_GROUP_LOGOS_CHANGED, changed);

    const remote = "remote://box/G:/work/app";
    expect(detectedProjectLogo(remote)).toBeNull();
    await settled(mocks.remoteRequest);

    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.remoteMachineFor).toHaveBeenCalledWith("box");
    expect(mocks.remoteRequest).toHaveBeenCalledWith("machine-1", "workspace.run", {
      command: "detect_project_logo",
      args: { cwd: "G:/work/app" },
    });
    expect(mocks.rasterizeSquareLogo).toHaveBeenCalledWith(
      `data:image/svg+xml;base64,${svgBase64}`,
      { size: 128, maxLength: 32 * 1024 },
    );
    expect(changed).toHaveBeenCalledTimes(1);
    expect(detectedProjectLogo(remote)).toBe(SHRUNK_PNG);
    expect(resolveTabGroupLogo(remote, {})).toBe(SHRUNK_PNG);
    expect(resolveTabGroupLogo(remote, { [remote]: "/local/chosen.png" })).toBe(
      "/local/chosen.png",
    );
    window.removeEventListener(TAB_GROUP_LOGOS_CHANGED, changed);

    // The next launch shows the stored PNG at once and asks again, so a new logo arrives.
    mocks.remoteRequest.mockClear();
    const NEW_PNG = `${SHRUNK_PNG}AAAA`;
    // Too large at the first size, so the smaller one is kept.
    mocks.rasterizeSquareLogo.mockResolvedValueOnce(undefined).mockResolvedValueOnce(NEW_PNG);
    const reloaded = await load();
    expect(reloaded.detectedProjectLogo(remote)).toBe(SHRUNK_PNG);
    await vi.waitFor(() => expect(reloaded.detectedProjectLogo(remote)).toBe(NEW_PNG));
    expect(mocks.remoteRequest).toHaveBeenCalledTimes(1);
  });

  it("shows fallback when a remote logo cannot be drawn and prunes removed projects from storage", async () => {
    const remote = "remote://box/G:/work/app";
    mocks.remoteMachineFor.mockResolvedValue({ id: "machine-1" });
    mocks.remoteRequest.mockResolvedValue({
      ext: "png",
      mimeType: "image/png",
      dataBase64: btoa("corrupt"),
    });
    mocks.rasterizeSquareLogo.mockResolvedValue(undefined);
    localStorage.setItem(
      "bycoda:tab-group:detected-logos",
      JSON.stringify({ "c:/work/removed": "/old.png", "c:/work/kept": "/kept.png" }),
    );
    mocks.knownProjectPaths.mockReturnValue(["c:/work/kept", remote]);

    const { detectedProjectLogo } = await load();
    expect(detectedProjectLogo(remote)).toBeNull();
    await settled(mocks.remoteRequest);
    expect(detectedProjectLogo(remote)).toBeNull();

    const stored = JSON.parse(localStorage.getItem("bycoda:tab-group:detected-logos") ?? "{}");
    expect(stored["c:/work/removed"]).toBeUndefined();
    expect(stored["c:/work/kept"]).toBe("/kept.png");
    expect(stored[remote]).toBe("");
  });

  it("runs local detection independently of stalled remote reads and announces each settled logo immediately", async () => {
    const pendingA = Promise.withResolvers<unknown>();
    const pendingB = Promise.withResolvers<unknown>();
    mocks.remoteMachineFor.mockResolvedValue({ id: "machine-1" });
    mocks.remoteRequest.mockImplementation((_id, _method, params: { args: { cwd: string } }) =>
      params.args.cwd.endsWith("/a") ? pendingA.promise : pendingB.promise,
    );
    mocks.invoke.mockResolvedValue("/data/local.svg");

    const { detectedProjectLogo, TAB_GROUP_LOGOS_CHANGED } = await load();
    const changed = vi.fn();
    window.addEventListener(TAB_GROUP_LOGOS_CHANGED, changed);

    // Fill all remote concurrency slots with stalled requests, then request a local project.
    detectedProjectLogo("remote://box/work/a");
    detectedProjectLogo("remote://box/work/b");
    detectedProjectLogo("c:/work/local");

    await settled(mocks.invoke);
    // Local project finishes and announces immediately without waiting on remote reads.
    expect(detectedProjectLogo("c:/work/local")).toBe("/data/local.svg");
    expect(changed).toHaveBeenCalledTimes(1);

    pendingA.resolve(null);
    pendingB.resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener(TAB_GROUP_LOGOS_CHANGED, changed);
  });

  it("retries Unsupported workspace command and outside-this-machine errors only on remote recovery", async () => {
    const remote = "remote://box/G:/work/app";
    mocks.remoteMachineFor.mockResolvedValue({ id: "machine-1" });
    mocks.remoteRequest
      .mockRejectedValueOnce(new Error("Unsupported workspace command"))
      .mockResolvedValueOnce({
        ext: "svg",
        mimeType: "image/svg+xml",
        dataBase64: btoa("<svg/>"),
      });

    const { detectedProjectLogo } = await load();
    detectedProjectLogo(remote);
    await settled(mocks.remoteRequest);
    expect(mocks.remoteRequest).toHaveBeenCalledTimes(1);

    // Plain availability change must not retry an unsupported Host.
    mocks.onAvailability?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.remoteRequest).toHaveBeenCalledTimes(1);

    // Host reconnect/recovery retries and picks up the logo after a Host update.
    mocks.onRecovered?.("box");
    await vi.waitFor(() => expect(mocks.remoteRequest).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(detectedProjectLogo(remote)).toBe(SHRUNK_PNG);
  });

  it("detects both local and remote lock-skipped projects automatically upon unlock while mounted", async () => {
    const local = "c:/work/private";
    const remote = "remote://box/G:/work/private";
    const locked = new Set([local, remote]);
    mocks.isProjectLocked.mockImplementation((path) => locked.has(path));
    mocks.invoke.mockResolvedValue("/data/local-private.svg");
    mocks.remoteMachineFor.mockResolvedValue({ id: "machine-1" });
    mocks.remoteRequest.mockResolvedValue({
      ext: "svg",
      mimeType: "image/svg+xml",
      dataBase64: btoa("<svg/>"),
    });

    const { detectedProjectLogo } = await load();
    expect(detectedProjectLogo(local)).toBeNull();
    expect(detectedProjectLogo(remote)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.remoteRequest).not.toHaveBeenCalled();

    // Unlock without re-calling detectedProjectLogo (simulating a still-mounted view).
    locked.clear();
    mocks.onLockChange?.();
    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("detect_project_logo", { project: local });
      expect(mocks.remoteRequest).toHaveBeenCalledTimes(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(detectedProjectLogo(local)).toBe("/data/local-private.svg");
    expect(detectedProjectLogo(remote)).toBe(SHRUNK_PNG);
  });

  it("catches remoteMachineFor rejections and retries when the machine recovers", async () => {
    const remote = "remote://box/G:/work/app";
    mocks.remoteMachineFor
      .mockRejectedValueOnce(new Error("machine lookup failed"))
      .mockResolvedValueOnce({ id: "machine-1" });
    mocks.remoteRequest.mockResolvedValue({
      ext: "svg",
      mimeType: "image/svg+xml",
      dataBase64: btoa("<svg/>"),
    });

    const { detectedProjectLogo } = await load();
    detectedProjectLogo(remote);
    await vi.waitFor(() => expect(mocks.remoteMachineFor).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.remoteRequest).not.toHaveBeenCalled();

    mocks.onRecovered?.("box");
    await vi.waitFor(() => expect(mocks.remoteRequest).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(detectedProjectLogo(remote)).toBe(SHRUNK_PNG);
  });
});
