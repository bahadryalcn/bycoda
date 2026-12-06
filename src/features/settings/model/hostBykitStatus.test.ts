import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { remoteRequest } from "../../connections/public/connections";
import { loadHostBykitStatus, parseHostBykitStatus } from "./hostBykitStatus";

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
