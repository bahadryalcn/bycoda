import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
import type { AgentModel } from "../../sessions/public/models";
import { machineDraftConfiguration } from "./machineDraftDefaults";

const model = (id: string, harness: "claude" | "codex"): AgentModel =>
  ({
    id,
    harness,
    name: id,
    nativeId: id.replace(/^[a-z]+:/, ""),
    settings: [
      {
        id: "effort",
        kind: "select",
        label: "Effort",
        value: "medium",
        options: [
          { value: "low", label: "Low" },
          { value: "medium", label: "Medium" },
          { value: "high", label: "High" },
        ],
      },
    ],
  }) as AgentModel;

const catalog: Record<"claude" | "codex", AgentModel[]> = {
  claude: [model("claude:opus-5", "claude"), model("claude:sonnet-5", "claude")],
  codex: [model("codex:gpt-6", "codex")],
};

const doc = (patch: Partial<MachineProviderDefaults>): MachineProviderDefaults => ({
  ...structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS),
  ...patch,
});

describe("machineDraftConfiguration", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const input = (document: MachineProviderDefaults, hostPath = "/Users/me/repo") => ({
    document,
    hostPath,
    projectKey: "remote://env-mac/Users/me/repo",
    providers: ["claude", "codex"] as const,
    models: (harness: string) =>
      harness === "claude" || harness === "codex" ? catalog[harness] : [],
    sticky: { harness: "claude" as const, model: "claude:opus-5" },
  });

  it("takes the machine's project provider, model, effort and mode over this device's last choice", () => {
    const seeded = machineDraftConfiguration({
      ...input(
        doc({
          projects: {
            "/Users/me/repo": {
              defaultHarness: "codex",
              defaultModel: "codex:gpt-6",
              defaults: { codex: { effort: "high", runtimeMode: "full-access" } },
            },
          },
        }),
      ),
      providers: ["claude", "codex"],
    });
    expect(seeded).toMatchObject({
      harness: "codex",
      model: "codex:gpt-6",
      mode: "full-access",
      settings: { effort: "high" },
    });
  });

  it("keeps this device's provider and uses the machine's default model for it", () => {
    const seeded = machineDraftConfiguration({
      ...input(doc({ defaultModels: { claude: "claude:sonnet-5" } })),
      providers: ["claude", "codex"],
    });
    expect(seeded).toMatchObject({ harness: "claude", model: "claude:sonnet-5" });
  });

  it("uses the folder setting this desktop saved before the machine kept one", () => {
    storage.set(
      "bycoda.projectProviderSettings.v1",
      JSON.stringify({ "remote://env-mac/Users/me/repo": { defaultHarness: "codex" } }),
    );
    const seeded = machineDraftConfiguration({ ...input(doc({})), providers: ["claude", "codex"] });
    expect(seeded?.harness).toBe("codex");
  });

  it("skips an account the machine does not list", () => {
    const seeded = machineDraftConfiguration({
      ...input(
        doc({
          projects: {
            "/Users/me/repo": { defaultHarness: "claude", defaultAccount: "work" },
          },
        }),
      ),
      providers: ["claude", "codex"],
      accounts: { claude: [{ id: "default" }] },
    });
    expect(seeded?.providerAccountId).toBeUndefined();
  });
});
