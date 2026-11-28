import { describe, expect, it } from "vitest";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  MachineProviderDefaultsSchema,
  type MachineProviderDefaults,
} from "./host-contracts/provider-defaults";
import type { HarnessId } from "./harnessIdentity";
import { pathKey } from "../lib/paths";
import {
  machinePathKey,
  machineProjectSettings,
  resolveMachineSessionChoice,
  type MachineModel,
} from "./machineProviderDefaults";

const catalog: Record<string, MachineModel[]> = {
  claude: [
    { id: "claude:opus", harness: "claude", nativeId: "opus" },
    { id: "claude:sonnet", harness: "claude", nativeId: "sonnet" },
  ],
  codex: [
    { id: "codex:gpt-6.1-sol", harness: "codex" },
    { id: "codex:gpt-6.1-mini", harness: "codex" },
  ],
};
const models = (harness: HarnessId) => catalog[harness] ?? [];

describe("machinePathKey", () => {
  it("keys absolute folders as the desktop's pathKey does", () => {
    for (const path of [
      "/Users/me/Repo/",
      "/",
      "C:\\Projects\\App\\",
      "G:/Projects/My App",
      "c:",
      "//server/Share/Dir",
      "\\\\server\\Share",
    ])
      expect(machinePathKey(path), path).toBe(pathKey(path));
  });
});
const doc = (patch: Partial<MachineProviderDefaults>): MachineProviderDefaults => ({
  ...EMPTY_MACHINE_PROVIDER_DEFAULTS,
  ...patch,
});
const resolve = (
  document: MachineProviderDefaults,
  options: {
    hostPath?: string;
    available?: HarnessId[];
    sticky?: { harness: HarnessId; model?: string } | null;
  } = {},
) =>
  resolveMachineSessionChoice({
    document,
    hostPath: options.hostPath,
    available: options.available ?? ["claude", "codex"],
    models,
    sticky: options.sticky,
  });

describe("resolveMachineSessionChoice", () => {
  it("starts with the folder's project provider and model on that machine", () => {
    const document = doc({
      projects: {
        "g:/projects/app": { defaultHarness: "codex", defaultModel: "codex:gpt-6.1-mini" },
      },
    });
    // The device's last choice does not override what the machine's project chose.
    expect(
      resolve(document, { hostPath: "G:\\Projects\\app", sticky: { harness: "claude" } }),
    ).toMatchObject({ harness: "codex", model: "codex:gpt-6.1-mini" });
  });

  it("follows the device's last choice where the project has none, with the machine's model", () => {
    const document = doc({ defaultModels: { claude: "claude:sonnet" } });
    expect(
      resolve(document, { sticky: { harness: "claude", model: "claude:opus" } }),
    ).toMatchObject({ harness: "claude", model: "claude:sonnet" });
    expect(resolve(doc({}), { sticky: { harness: "claude", model: "opus" } })).toMatchObject({
      harness: "claude",
      model: "claude:opus",
    });
  });

  it("never picks a provider the machine lacks or the project hides", () => {
    const document = doc({
      projects: { "/srv/app": { defaultHarness: "claude", hidden: ["claude"] } },
    });
    expect(resolve(document, { hostPath: "/srv/app" })?.harness).toBe("codex");
    expect(resolve(doc({}), { available: ["codex"], sticky: { harness: "claude" } })?.harness).toBe(
      "codex",
    );
    expect(resolve(doc({}), { available: [] })).toBeUndefined();
  });

  it("drops a saved model the machine's catalog does not have", () => {
    const document = doc({ defaultModels: { codex: "codex:retired" } });
    expect(resolve(document, { available: ["codex"] })?.model).toBe("codex:gpt-6.1-sol");
  });

  it("layers groups under the project, with the project's provider winning", () => {
    const document = doc({
      projects: {
        "group:outer": {
          defaultHarness: "claude",
          hidden: ["fx"],
          defaults: { codex: { effort: "low" } },
        },
        "group:inner": { defaults: { codex: { effort: "high", extras: { fast: "on" } } } },
        "/srv/app": { defaultHarness: "codex" },
      },
      groupChains: { "/srv/app": ["inner", "outer"] },
    });
    expect(machineProjectSettings(document, "/srv/app")).toMatchObject({
      defaultHarness: "codex",
      hidden: ["fx"],
      defaults: { codex: { effort: "high", extras: { fast: "on" } } },
    });
    expect(resolve(document, { hostPath: "/srv/app" })).toMatchObject({
      harness: "codex",
      defaults: { effort: "high", extras: { fast: "on" } },
    });
  });

  it("uses the project's account and that account's model and extras", () => {
    const document = doc({
      projects: { "/srv/app": { accounts: { claude: "work" } } },
      accounts: { claude: { work: { model: "claude:sonnet", extras: { advisor: "off" } } } },
      global: { claude: { effort: "medium", runtimeMode: "auto" } },
    });
    const choice = resolve(document, { hostPath: "/srv/app", available: ["claude"] });
    expect(choice).toMatchObject({
      harness: "claude",
      model: "claude:sonnet",
      accountId: "work",
      defaults: { effort: "medium", runtimeMode: "auto" },
    });
    expect(choice?.defaults.extras?.advisor).toBe("off");
  });
});

describe("MachineProviderDefaultsSchema", () => {
  it("accepts the empty document and rejects unknown fields", () => {
    expect(MachineProviderDefaultsSchema.safeParse(EMPTY_MACHINE_PROVIDER_DEFAULTS).success).toBe(
      true,
    );
    expect(
      MachineProviderDefaultsSchema.safeParse({ ...EMPTY_MACHINE_PROVIDER_DEFAULTS, extra: 1 })
        .success,
    ).toBe(false);
  });
});
