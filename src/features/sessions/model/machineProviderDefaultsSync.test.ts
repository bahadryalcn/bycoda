import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  PROVIDER_DEFAULTS_CONFLICT_CODE,
  type MachineProviderDefaults,
  type ProviderDefaultsState,
} from "../../../shared/model/host-contracts/provider-defaults";
import {
  localMachineDefaults,
  mergeMachineDefaults,
  syncMachineDefaultsOnce,
} from "./machineProviderDefaultsSync";

const doc = (patch: Partial<MachineProviderDefaults>): MachineProviderDefaults => ({
  ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
  ...patch,
});

describe("mergeMachineDefaults", () => {
  it("keeps this desktop's changed entries and takes every other entry from the Host", () => {
    const base = doc({ defaultModels: { claude: "claude:a", codex: "codex:a" } });
    const local = doc({ defaultModels: { claude: "claude:b", codex: "codex:a" } });
    const remote = doc({ defaultModels: { claude: "claude:a", codex: "codex:c" } });
    expect(mergeMachineDefaults(base, local, remote).defaultModels).toEqual({
      claude: "claude:b",
      codex: "codex:c",
    });
  });

  it("removes an entry deleted on either side when the other did not change it", () => {
    const base = doc({ global: { claude: { effort: "high" }, codex: { effort: "low" } } });
    const local = doc({ global: { codex: { effort: "low" } } });
    const remote = doc({ global: { claude: { effort: "high" } } });
    expect(mergeMachineDefaults(base, local, remote).global).toEqual({});
  });

  it("keeps entries from both sides without an agreed copy, the desktop winning ties", () => {
    const local = doc({ projects: { "/repo/a": { defaultHarness: "claude" } } });
    const remote = doc({
      projects: { "/repo/a": { defaultHarness: "codex" }, "/repo/b": { defaultHarness: "codex" } },
    });
    expect(mergeMachineDefaults(EMPTY_MACHINE_PROVIDER_DEFAULTS, local, remote).projects).toEqual({
      "/repo/a": { defaultHarness: "claude" },
      "/repo/b": { defaultHarness: "codex" },
    });
  });
});

describe("syncMachineDefaultsOnce", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    });
    vi.stubGlobal("window", new EventTarget());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const host = (initial: ProviderDefaultsState, conflicts = 0) => {
    let state = initial;
    let refuse = conflicts;
    const saves: MachineProviderDefaults[] = [];
    return {
      saves,
      state: () => state,
      transport: {
        machineId: "m1",
        get: async () => structuredClone(state),
        save: async (expectedVersion: number, document: MachineProviderDefaults) => {
          if (refuse > 0 || expectedVersion !== state.version) {
            refuse -= 1;
            state = {
              version: state.version + 1,
              document: doc({ ...state.document, defaultModels: { codex: "codex:phone" } }),
            };
            throw Object.assign(new Error("stale"), { code: PROVIDER_DEFAULTS_CONFLICT_CODE });
          }
          saves.push(document);
          state = { version: state.version + 1, document };
          return structuredClone(state);
        },
      },
    };
  };

  it("publishes the desktop's defaults to a Host that has none", async () => {
    storage.set("bycoda.defaultModels", JSON.stringify({ claude: "claude:opus" }));
    const fake = host({ version: 0, document: EMPTY_MACHINE_PROVIDER_DEFAULTS });
    await syncMachineDefaultsOnce(fake.transport);
    expect(fake.state().version).toBe(1);
    expect(fake.state().document.defaultModels).toEqual({ claude: "claude:opus" });
  });

  it("applies another device's change locally without writing it back", async () => {
    storage.set("bycoda.defaultModels", JSON.stringify({ claude: "claude:opus" }));
    const fake = host({ version: 0, document: EMPTY_MACHINE_PROVIDER_DEFAULTS });
    await syncMachineDefaultsOnce(fake.transport);
    const phone = doc({ defaultModels: { claude: "claude:sonnet" } });
    // Another device saved version 2.
    await fake.transport.save(1, phone);
    const before = fake.saves.length;
    await syncMachineDefaultsOnce(fake.transport);
    expect(localMachineDefaults().defaultModels).toEqual({ claude: "claude:sonnet" });
    expect(fake.saves.length).toBe(before);
  });

  it("merges again after a conflicting save", async () => {
    storage.set("bycoda.defaultModels", JSON.stringify({ claude: "claude:opus" }));
    const fake = host({ version: 0, document: EMPTY_MACHINE_PROVIDER_DEFAULTS }, 1);
    await syncMachineDefaultsOnce(fake.transport);
    expect(fake.state().document.defaultModels).toEqual({
      claude: "claude:opus",
      codex: "codex:phone",
    });
  });
});
