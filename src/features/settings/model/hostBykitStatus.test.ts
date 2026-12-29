import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { remoteRequest } from "../../connections/public/connections";
import {
  HostBykitInstallError,
  checkHostBykitUpdate,
  getHostBykitSnapshot,
  installHostBykitUpdate,
  loadHostBykitStatus,
  parseHostBykitStatus,
  saveHostBykitAutoUpdate,
} from "./hostBykitStatus";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("../../connections/public/connections", () => ({
  remoteRequest: vi.fn(),
}));

afterEach(() => {
  vi.resetAllMocks();
});

describe("parseHostBykitStatus", () => {
  it("parses a complete bundled status payload", () => {
    expect(
      parseHostBykitStatus({
        bykitStatus: {
          available: true,
          enabled: true,
          source: "bundled",
          version: "0.2.5",
          platform: "windows",
          missingTools: ["rg", "jq"],
        },
      }),
    ).toEqual({
      available: true,
      enabled: true,
      source: "bundled",
      version: "0.2.5",
      platform: "windows",
      missingTools: ["rg", "jq"],
    });
  });

  it("parses an unavailable status with null version and empty missingTools", () => {
    expect(
      parseHostBykitStatus({
        bykitStatus: {
          available: false,
          enabled: false,
          source: "none",
          version: null,
          platform: "macos",
          missingTools: [],
        },
      }),
    ).toEqual({
      available: false,
      enabled: false,
      source: "none",
      version: null,
      platform: "macos",
      missingTools: [],
    });
  });

  it("returns null for an older Host payload without bykitStatus", () => {
    expect(parseHostBykitStatus({})).toBeNull();
    expect(parseHostBykitStatus({ agentDevices: true })).toBeNull();
    expect(parseHostBykitStatus(null)).toBeNull();
    expect(parseHostBykitStatus(undefined)).toBeNull();
  });

  it("returns null for malformed bykitStatus payloads", () => {
    const valid = {
      available: true,
      enabled: true,
      source: "path",
      version: "0.2.4",
      platform: "linux",
      missingTools: ["sqlite3"],
    };

    expect(parseHostBykitStatus({ bykitStatus: null })).toBeNull();
    expect(parseHostBykitStatus({ bykitStatus: "ready" })).toBeNull();
    expect(parseHostBykitStatus({ bykitStatus: [] })).toBeNull();
    expect(parseHostBykitStatus({ bykitStatus: { ...valid, available: "yes" } })).toBeNull();
    expect(parseHostBykitStatus({ bykitStatus: { ...valid, enabled: 1 } })).toBeNull();
    expect(parseHostBykitStatus({ bykitStatus: { ...valid, source: "custom" } })).toBeNull();
    expect(parseHostBykitStatus({ bykitStatus: { ...valid, version: 24 } })).toBeNull();
    expect(parseHostBykitStatus({ bykitStatus: { ...valid, platform: "freebsd" } })).toBeNull();
    expect(parseHostBykitStatus({ bykitStatus: { ...valid, missingTools: "rg" } })).toBeNull();
    expect(
      parseHostBykitStatus({ bykitStatus: { ...valid, missingTools: ["rg", "fd"] } }),
    ).toBeNull();
  });
});

describe("loadHostBykitStatus", () => {
  it("queries the local Host with includeUsage false and returns parsed status", async () => {
    vi.mocked(invoke).mockResolvedValue({ id: "local-host" });
    vi.mocked(remoteRequest).mockResolvedValue({
      bykitStatus: {
        available: true,
        enabled: true,
        source: "managed",
        version: "0.2.6",
        platform: "linux",
        missingTools: ["jq"],
      },
    });

    await expect(loadHostBykitStatus()).resolves.toEqual({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.2.6",
      platform: "linux",
      missingTools: ["jq"],
    });
    expect(invoke).toHaveBeenCalledWith("local_host_connect");
    expect(remoteRequest).toHaveBeenCalledWith("local-host", "host.settings.get", {
      includeUsage: false,
    });
  });

  it("returns null when an older Host omits bykitStatus", async () => {
    vi.mocked(invoke).mockResolvedValue({ id: "local-host" });
    vi.mocked(remoteRequest).mockResolvedValue({ agentDevices: false });

    await expect(loadHostBykitStatus()).resolves.toBeNull();
  });

  it("rejects when the local Host is not running", async () => {
    vi.mocked(invoke).mockResolvedValue(null);

    await expect(loadHostBykitStatus()).rejects.toThrow(
      "bycoda Host on this computer is not running.",
    );
    expect(remoteRequest).not.toHaveBeenCalled();
  });

  it("rejects when the Host request fails", async () => {
    vi.mocked(invoke).mockResolvedValue({ id: "local-host" });
    vi.mocked(remoteRequest).mockRejectedValue(new Error("connection refused"));

    await expect(loadHostBykitStatus()).rejects.toThrow("connection refused");
  });
});

describe("bykit update status fields and RPC actions", () => {
  it("parses optional update fields when present while preserving backward compatibility", () => {
    expect(
      parseHostBykitStatus({
        bykitStatus: {
          available: true,
          enabled: true,
          source: "managed",
          version: "0.4.6",
          platform: "windows",
          missingTools: [],
          latestVersion: "0.4.9",
          updateAvailable: true,
          autoUpdate: false,
          checking: false,
          updating: false,
          updateError: null,
          checkedAt: 1_700_000_000_000,
        },
      }),
    ).toEqual({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.6",
      platform: "windows",
      missingTools: [],
      latestVersion: "0.4.9",
      updateAvailable: true,
      autoUpdate: false,
      checking: false,
      updating: false,
      updateError: null,
      checkedAt: 1_700_000_000_000,
    });
  });

  it("invokes bykit.update.check, bykit.update.install, and host.settings.save for bykitAutoUpdate", async () => {
    vi.mocked(invoke).mockResolvedValue({ id: "local-host" });
    const base = {
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.6",
      platform: "windows",
      missingTools: [],
    } as const;

    vi.mocked(remoteRequest).mockResolvedValueOnce({
      bykitStatus: { ...base, latestVersion: "0.4.9", updateAvailable: true, autoUpdate: false },
    });
    await expect(checkHostBykitUpdate()).resolves.toMatchObject({
      latestVersion: "0.4.9",
      updateAvailable: true,
      autoUpdate: false,
    });
    expect(remoteRequest).toHaveBeenLastCalledWith("local-host", "bykit.update.check", {});

    vi.mocked(remoteRequest).mockResolvedValueOnce({
      bykitStatus: { ...base, version: "0.4.9", latestVersion: "0.4.9", updateAvailable: false },
    });
    await expect(installHostBykitUpdate()).resolves.toMatchObject({
      version: "0.4.9",
      updateAvailable: false,
    });
    expect(remoteRequest).toHaveBeenLastCalledWith("local-host", "bykit.update.install", {});

    vi.mocked(remoteRequest).mockResolvedValueOnce({
      bykitStatus: { ...base, autoUpdate: false },
    });
    await expect(saveHostBykitAutoUpdate(false)).resolves.toMatchObject({ autoUpdate: false });
    expect(remoteRequest).toHaveBeenLastCalledWith(
      "local-host",
      "host.settings.save",
      { bykitAutoUpdate: false, includeUsage: false },
      false,
      true,
    );
  });

  it("ignores stale load, check, and install results that settle after a newer request", async () => {
    vi.mocked(invoke).mockResolvedValue({ id: "local-host" });
    const base = {
      available: true,
      enabled: true,
      source: "managed" as const,
      platform: "windows" as const,
      missingTools: [],
    };
    const deferred = <T>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };

    // 1. Stale load resolving after a newer retry load must not overwrite the store.
    const firstLoad = deferred<unknown>();
    const retryLoad = deferred<unknown>();
    vi.mocked(remoteRequest)
      .mockReturnValueOnce(firstLoad.promise)
      .mockReturnValueOnce(retryLoad.promise);
    const p1 = loadHostBykitStatus();
    const p2 = loadHostBykitStatus();
    retryLoad.resolve({ bykitStatus: { ...base, version: "0.5.0" } });
    await p2;
    expect(getHostBykitSnapshot().status?.version).toBe("0.5.0");
    firstLoad.resolve({ bykitStatus: { ...base, version: "0.4.0" } });
    await p1;
    expect(getHostBykitSnapshot().status?.version).toBe("0.5.0");

    // 2. Stale check resolving after a newer install must not overwrite the installed version.
    const slowCheck = deferred<unknown>();
    const fastInstall = deferred<unknown>();
    vi.mocked(remoteRequest)
      .mockReturnValueOnce(slowCheck.promise)
      .mockReturnValueOnce(fastInstall.promise);
    const pCheck = checkHostBykitUpdate();
    const pInstall = installHostBykitUpdate();
    fastInstall.resolve({
      bykitStatus: { ...base, version: "0.6.0", latestVersion: "0.6.0", updateAvailable: false },
    });
    await pInstall;
    expect(getHostBykitSnapshot().status?.version).toBe("0.6.0");
    slowCheck.resolve({
      bykitStatus: { ...base, version: "0.5.0", latestVersion: "0.6.0", updateAvailable: true },
    });
    await pCheck;
    expect(getHostBykitSnapshot().status?.version).toBe("0.6.0");
    expect(getHostBykitSnapshot().status?.updateAvailable).toBe(false);

    // 3. A load that starts and ends while an install runs must not make the install result stale.
    const slowInstall = deferred<unknown>();
    const lateLoad = deferred<unknown>();
    vi.mocked(remoteRequest)
      .mockReturnValueOnce(slowInstall.promise)
      .mockReturnValueOnce(lateLoad.promise)
      .mockResolvedValueOnce({ bykitStatus: { ...base, version: "0.6.0", updating: true } });
    const pSlowInstall = installHostBykitUpdate();
    const pLateLoad = loadHostBykitStatus();
    await loadHostBykitStatus();
    slowInstall.resolve({ bykitStatus: { ...base, version: "0.7.0" } });
    await pSlowInstall;
    expect(getHostBykitSnapshot().status?.version).toBe("0.7.0");
    lateLoad.resolve({ bykitStatus: { ...base, version: "0.6.0" } });
    await pLateLoad;
    expect(getHostBykitSnapshot().status?.version).toBe("0.7.0");
  });

  it("refreshes Host status after a rejected install RPC to carry structured rate_limit cause, and tolerates older Hosts", async () => {
    vi.mocked(invoke).mockResolvedValue({ id: "local-host" });
    const base = {
      available: true,
      enabled: true,
      source: "managed" as const,
      version: "0.4.6",
      platform: "windows" as const,
      missingTools: [],
    };

    // Real RPC rejection followed by host.settings.get returning structured rate_limit cause.
    vi.mocked(remoteRequest)
      .mockRejectedValueOnce(new Error("bykit latest release check failed: HTTP 403"))
      .mockResolvedValueOnce({
        bykitStatus: {
          ...base,
          updateError: "bykit latest release check failed: HTTP 403",
          updateErrorOperation: "install",
          updateErrorCause: "rate_limit",
        },
      });
    let thrown: unknown;
    try {
      await installHostBykitUpdate();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HostBykitInstallError);
    expect((thrown as HostBykitInstallError).causeCode).toBe("rate_limit");
    expect(getHostBykitSnapshot().status?.updateErrorCause).toBe("rate_limit");

    // Older Host omits bykitStatus on host.settings.get: rejection still surfaces original error with null causeCode.
    vi.mocked(remoteRequest)
      .mockRejectedValueOnce(new Error("bykit v0.4.9 checksum mismatch for bykit.zip"))
      .mockResolvedValueOnce({});
    let olderThrown: unknown;
    try {
      await installHostBykitUpdate();
    } catch (error) {
      olderThrown = error;
    }
    expect(olderThrown).toBeInstanceOf(HostBykitInstallError);
    expect((olderThrown as HostBykitInstallError).message).toContain("checksum mismatch");
    expect((olderThrown as HostBykitInstallError).causeCode).toBeNull();
  });
});
