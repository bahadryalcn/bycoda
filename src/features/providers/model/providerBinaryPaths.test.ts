import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hostCommand: vi.fn(),
}));

vi.mock("../../../platform/tauri/hostCommand", () => ({ hostCommand: mocks.hostCommand }));

import { loadProviderBinaryPath, saveProviderBinaryPath } from "./providerBinaryPaths";

beforeEach(() => {
  mocks.hostCommand.mockReset();
  mocks.hostCommand.mockResolvedValue(undefined);
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("provider binary paths", () => {
  it("repairs malformed storage when saving a path and forwards it to the Host", async () => {
    let stored = "not json";
    vi.mocked(localStorage.getItem).mockImplementation(() => stored);
    vi.mocked(localStorage.setItem).mockImplementation((_key, value) => {
      stored = value;
    });
    await saveProviderBinaryPath("codex", "/opt/codex");
    expect(loadProviderBinaryPath("codex")).toBe("/opt/codex");
    expect(mocks.hostCommand).toHaveBeenCalledWith("binary.paths.save", {
      provider: "codex",
      path: "/opt/codex",
    });
  });

  it("takes the saved and active paths from the Host before runtime initialization", async () => {
    mocks.hostCommand.mockResolvedValue({
      saved: { codex: "/opt/codex" },
      active: { codex: "/opt/codex" },
    });

    vi.resetModules();
    const providerPaths = await import("./providerBinaryPaths");
    await providerPaths.initializeProviderBinaryPaths();

    expect(mocks.hostCommand).toHaveBeenCalledWith("binary.paths.read", {});
    expect(localStorage.setItem).toHaveBeenCalledWith(
      "bycoda.providerBinaryPaths.v1",
      JSON.stringify({ codex: "/opt/codex" }),
    );
    expect(providerPaths.runtimeProviderBinaryPath("cursor")).toBeNull();
    expect(providerPaths.runtimeProviderBinaryPath("codex")).toBe("/opt/codex");
  });

  it("keeps the active path unchanged until the Host reports the new one after restart", async () => {
    let stored = JSON.stringify({ cursor: "/opt/cursor/old" });
    vi.mocked(localStorage.getItem).mockImplementation(() => stored);
    vi.mocked(localStorage.setItem).mockImplementation((_key, value) => {
      stored = value;
    });
    mocks.hostCommand.mockResolvedValue({
      saved: { cursor: "/opt/cursor/old" },
      active: { cursor: "/opt/cursor/old" },
    });

    vi.resetModules();
    const firstWindow = await import("./providerBinaryPaths");
    await firstWindow.initializeProviderBinaryPaths();
    expect(firstWindow.runtimeProviderBinaryPath("cursor")).toBe("/opt/cursor/old");

    await firstWindow.saveProviderBinaryPath("cursor", "/opt/cursor/new");
    expect(firstWindow.runtimeProviderBinaryPath("cursor")).toBe("/opt/cursor/old");
    expect(firstWindow.providerBinaryPathChangePending("cursor")).toBe(true);

    mocks.hostCommand.mockResolvedValue({
      saved: { cursor: "/opt/cursor/new" },
      active: { cursor: "/opt/cursor/old" },
    });
    vi.resetModules();
    const secondWindow = await import("./providerBinaryPaths");
    await secondWindow.initializeProviderBinaryPaths();
    expect(secondWindow.runtimeProviderBinaryPath("cursor")).toBe("/opt/cursor/old");
    expect(secondWindow.providerBinaryPathChangePending("cursor")).toBe(true);

    mocks.hostCommand.mockResolvedValue({
      saved: { cursor: "/opt/cursor/new" },
      active: { cursor: "/opt/cursor/new" },
    });
    vi.resetModules();
    const restartedWindow = await import("./providerBinaryPaths");
    await restartedWindow.initializeProviderBinaryPaths();
    expect(restartedWindow.runtimeProviderBinaryPath("cursor")).toBe("/opt/cursor/new");
    expect(restartedWindow.providerBinaryPathChangePending("cursor")).toBe(false);
  });

  it("keeps the old path and reports the failure when the Host refuses the new one", async () => {
    mocks.hostCommand.mockRejectedValue(new Error("Host is restarting"));
    await expect(saveProviderBinaryPath("codex", "/opt/codex")).rejects.toThrow(
      "Host is restarting",
    );
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it("reports storage failures without claiming the path was saved", async () => {
    vi.mocked(localStorage.setItem).mockImplementation(() => {
      throw new Error("storage full");
    });
    await expect(saveProviderBinaryPath("opencode", "/opt/opencode")).rejects.toThrow(
      "storage full",
    );
  });
});
