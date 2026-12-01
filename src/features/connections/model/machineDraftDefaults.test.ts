import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
import type { AgentModel } from "../../sessions/public/models";
import { remoteRequest } from "./connections";
import {
  machineDraftAccount,
  machineDraftConfiguration,
  readMachineProviderDefaults,
} from "./machineDraftDefaults";

vi.mock("./connections", async (original) => ({
  ...(await original<typeof import("./connections")>()),
  remoteRequest: vi.fn(),
}));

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

  it("finds the account of a provider the project hides, if the machine lists it", () => {
    const account = (listed: string) =>
      machineDraftAccount({
        document: doc({
          projects: { "/Users/me/repo": { hidden: ["codex"], accounts: { codex: "work" } } },
        }),
        hostPath: "/Users/me/repo",
        harness: "codex",
        accounts: { codex: [{ id: listed }] },
      });
    expect(account("work")).toBe("work");
    expect(account("other")).toBeUndefined();
  });
});

it("reports a failed read instead of taking it for no defaults, and reads again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(remoteRequest)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ state: { document: EMPTY_MACHINE_PROVIDER_DEFAULTS, version: 1 } });
  await expect(readMachineProviderDefaults("m", "read-again")).rejects.toThrow("offline");
  await readMachineProviderDefaults("m", "read-again").catch(() => {});
  expect(remoteRequest).toHaveBeenCalledTimes(2);
});
