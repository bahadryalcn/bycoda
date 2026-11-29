import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  HOST_PROVIDER_DEFAULTS,
  PROVIDER_DEFAULTS_CONFLICT_CODE,
  type ProviderDefaultsState,
} from "../../../shared/model/host-contracts/provider-defaults";

const host = vi.hoisted(() => ({
  state: undefined as unknown as ProviderDefaultsState,
  conflicts: 0,
  saves: 0,
}));

vi.mock("./connections", () => ({
  remoteMachineFor: async () => ({ id: "mac", environmentId: "env-mac" }),
  loadRemoteCapabilities: async () => [HOST_PROVIDER_DEFAULTS],
  remoteRequest: async (_machine: string, method: string, params: Record<string, unknown>) => {
    if (method === "providerDefaults.get") return { state: structuredClone(host.state) };
    if (host.conflicts > 0) {
      host.conflicts -= 1;
      // Another device saved a different project in between.
      host.state = {
        version: host.state.version + 1,
        document: {
          ...host.state.document,
          projects: {
            ...host.state.document.projects,
            "/Users/me/other": { defaultHarness: "codex" },
          },
        },
      };
      throw Object.assign(new Error("stale"), { code: PROVIDER_DEFAULTS_CONFLICT_CODE });
    }
    host.saves += 1;
    host.state = {
      version: host.state.version + 1,
      document: params.document as ProviderDefaultsState["document"],
    };
    return { state: host.state };
  },
}));

import { mirrorRemoteProjectDefaults, publishRemoteProjectDefaults } from "./remoteProjectDefaults";

const KEY = "bycoda.projectProviderSettings.v1";
const PROJECT = "remote://env-mac/Users/me/repo";

describe("remote project defaults", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });
    vi.stubGlobal("window", new EventTarget());
    host.state = { version: 3, document: structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS) };
    host.conflicts = 0;
    host.saves = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("publishes the project to its machine and keeps a change saved there in between", async () => {
    storage.set(KEY, JSON.stringify({ [PROJECT]: { defaultHarness: "claude" } }));
    host.conflicts = 1;
    await publishRemoteProjectDefaults(PROJECT);
    expect(host.saves).toBe(1);
    expect(host.state.document.projects).toEqual({
      "/Users/me/repo": { defaultHarness: "claude" },
      "/Users/me/other": { defaultHarness: "codex" },
    });
  });

  it("removes the project from its machine when its overrides were cleared", async () => {
    host.state.document.projects["/Users/me/repo"] = { defaultHarness: "claude" };
    await publishRemoteProjectDefaults(PROJECT);
    expect(host.state.document.projects).toEqual({});
  });

  it("reads the machine's values into this desktop's copy", async () => {
    storage.set(KEY, JSON.stringify({ [PROJECT]: { defaultHarness: "claude" } }));
    host.state.document.projects["/Users/me/repo"] = { defaultHarness: "codex" };
    await mirrorRemoteProjectDefaults([PROJECT]);
    expect(JSON.parse(storage.get(KEY) ?? "{}")[PROJECT]).toEqual({ defaultHarness: "codex" });
  });
});
