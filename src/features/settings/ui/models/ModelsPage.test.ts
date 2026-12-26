// @vitest-environment happy-dom
import { chooseSelect, openSelect, selectTrigger } from "../../../../shared/ui/Select.test-support";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setHarnessModels, resetHarnessModelOverlays } from "../../../sessions/model/models";
import {
  providerSessionDefaults,
  accountSessionDefaults,
} from "../../../sessions/public/providerSessionDefaults";
import { expectedProductExtras as productExtras } from "../settingsDefaultsFixture";
import { ModelsPage, resetRetainedModelsPage, type ModelsView } from "./ModelsPage";
import { toast } from "../../../../shared/ui/ToastRegion";
import {
  defaultProviderAccountId,
  saveProviderAccount,
} from "../../../providers/model/providerAccounts";
import {
  loadLastModelChoice,
  saveLastModelChoice,
  savePickerProviderVisible,
} from "../../../sessions/public/models";
import { saveAccountSessionDefaults } from "../../../sessions/model/accountSessionDefaults";
import {
  loadOwnProjectProviderSettings,
  loadProjectProviderSettings,
  setProjectSessionDefaults,
} from "../../../sessions/model/projectProviders";
import { machineCapabilities } from "../../../automations/model/machineSnapshot";
import { remoteRequest } from "../../../connections/public/connections";
import { applyRemoteConnection, resetRemoteHealth } from "../../../connections/model/remoteHealth";
import {
  EMPTY_MODEL_ROUTING,
  type ModelRoutingState,
} from "../../../../shared/model/host-contracts/model-routing";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
  convertFileSrc: (path: string) => path,
  isTauri: () => false,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));
vi.mock("../../../automations/model/machineSnapshot", () => ({ machineCapabilities: vi.fn() }));
vi.mock("../../../connections/public/connections", () => ({
  remoteRequest: vi.fn(),
  useRemoteMachines: () => ({ machines: [] }),
}));
vi.mock("../../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => id === "claude" || id === "cursor" || id === "codex",
  hasProbedHarnessAvailability: () => true,
  getHarnessAvailabilitySnapshot: () => 0,
  subscribeHarnessAvailability: () => () => {},
  probeHarnessAvailability: async () => {},
  harnessUnavailableHint: () => "",
}));

let lastModelOrderProps: Record<string, unknown> | undefined;
vi.mock("../../../model-routing/public/settings", async (original) => ({
  ...(await original<typeof import("../../../model-routing/public/settings")>()),
  ModelOrderSettings: (props: Record<string, unknown>) => {
    lastModelOrderProps = props;
    return createElement("div", { "data-testid": "model-order" });
  },
}));

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetRetainedModelsPage();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(invoke).mockReset().mockResolvedValue(undefined);
  vi.mocked(remoteRequest).mockReset();
  vi.mocked(machineCapabilities).mockReset();
  lastModelOrderProps = undefined;
  resetRemoteHealth();
});

afterEach(async () => {
  await act(async () => root.unmount());
  resetRemoteHealth();
  queryClient.clear();
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function render(view: ModelsView = "defaults") {
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ModelsPage, { cwd: "/repo", view }),
      ),
    ),
  );
}

const withEnvironment = (machine: Record<string, unknown>) => ({
  environmentId: `env-${String(machine.id)}`,
  ...machine,
});
const mockLocalHost = (input: Record<string, unknown>, others: Record<string, unknown>[] = []) => {
  const machine = withEnvironment(input);
  return vi
    .mocked(invoke)
    .mockImplementation(async (command) =>
      command === "local_host_connect"
        ? machine
        : command === "remote_machines"
          ? [machine, ...others.map(withEnvironment)]
          : undefined,
    );
};

describe("model defaults scope inheritance", () => {
  it("keeps chat defaults editable while this computer's Host is rejected", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "local_host_connect")
        throw new Error("Host rejected request [RPC_AUTHORIZATION] (environment.describe)");
      return [];
    });
    await render();
    expect(container.querySelector("[data-settings-save-bar]")).toBeNull();
    expect(container.textContent).not.toContain("RPC_AUTHORIZATION");
    await openDefaults("Claude Code");
    await pick("Claude Code default permissions", "Full access");
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain(
      "1 unsaved change",
    );
    await clickButton("Discard");
  });

  it("shows one error with Retry, and no 'not available' message, when the Host cannot be read", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "local_host_connect")
        throw new Error("Host rejected request [RPC_AUTHORIZATION] (environment.describe)");
      return [];
    });
    await render("work");
    await vi.waitFor(() => expect(container.textContent).toContain("RPC_AUTHORIZATION"));
    expect(container.textContent).not.toContain(
      "Automatic models are not available on this computer.",
    );
    expect(container.textContent?.match(/RPC_AUTHORIZATION/g)).toHaveLength(1);
    expect(
      [...container.querySelectorAll("button")].filter((node) => node.textContent === "Retry"),
    ).toHaveLength(1);
  });

  it("shows one error when the capability probe fails", async () => {
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" });
    vi.mocked(machineCapabilities).mockRejectedValue(new Error("synthetic probe failure"));
    await render("work");
    await vi.waitFor(() => expect(container.textContent).toContain("synthetic probe failure"));
    expect(container.textContent).not.toContain(
      "Automatic models are not available on this computer.",
    );
    expect(container.querySelector('[data-testid="model-order"]')).toBeNull();
  });

  it("offers Reconnect when this computer's Host revoked its link, and reloads after it", async () => {
    const local = withEnvironment({
      id: "local",
      localHost: true,
      endpoint: "http://127.0.0.1:7777",
    });
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "local_host_connect" || command === "local_host_reconnect"
        ? local
        : command === "remote_machines"
          ? [local]
          : undefined,
    );
    let revoked = true;
    vi.mocked(machineCapabilities).mockImplementation(async () => {
      if (revoked)
        throw new Error("Host rejected request [RPC_AUTHORIZATION] (environment.describe)");
      return ["models.routing.v1"];
    });
    await render("work");
    await vi.waitFor(() =>
      expect(container.textContent).toContain("This computer’s access to bycoda was revoked."),
    );
    expect(container.textContent).not.toContain("RPC_AUTHORIZATION");
    expect(invoke).not.toHaveBeenCalledWith("local_host_reconnect", expect.anything());
    expect(container.querySelector('[data-testid="model-order"]')).toBeNull();
    const reconnect = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Reconnect",
    )!;
    revoked = false;
    await act(async () => reconnect.click());
    expect(invoke).toHaveBeenCalledWith("local_host_reconnect", { machineId: "local" });
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="model-order"]')).not.toBeNull(),
    );
    expect(container.textContent).not.toContain("was revoked");
  });

  it("keeps work routing and chat defaults in their respective views", async () => {
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" });
    vi.mocked(machineCapabilities).mockResolvedValue(["models.routing.v1"]);
    const visible = (id: string) =>
      container.querySelector(`[data-testid="${id}"]`)?.closest("[hidden]") === null;
    await render("work");
    await vi.waitFor(() => expect(visible("model-order")).toBe(true));
    expect(container.querySelector("[data-settings-save-bar]")).toBeNull();
    await render("defaults");
    expect(visible("model-order")).not.toBe(true);
    expect(container.querySelector('[data-setting-id="default-provider"]')).not.toBeNull();
    expect(container.querySelector("[data-settings-save-bar]")).toBeNull();
  });

  it("saves default effort and permissions through the provider controls", async () => {
    setHarnessModels("codex", [
      {
        id: "codex:test",
        harness: "codex",
        name: "Test",
        settings: [
          {
            id: "effort",
            label: "Effort",
            kind: "select",
            value: "medium",
            options: [
              { value: "medium", label: "Medium" },
              { value: "high", label: "High" },
            ],
          },
        ],
      },
    ]);
    try {
      await render();
      await openDefaults("Codex");
      await pick("Codex default effort", "High");
      await pick("Codex default permissions", "Full access");
      // Nothing is written until Save; the bar counts what is pending.
      expect(providerSessionDefaults("codex").effort).toBeUndefined();
      expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain(
        "2 unsaved changes",
      );
      await clickButton("Save");
      expect(providerSessionDefaults("codex")).toEqual({
        effort: "high",
        runtimeMode: "full-access",
        extras: productExtras,
      });
      const savedButton = container.querySelector<HTMLButtonElement>(
        '[data-settings-save-bar] button[aria-label^="Saved"]',
      )!;
      expect(savedButton.textContent).toBe("Saved to All projects");
      expect(savedButton.getAttribute("aria-disabled")).toBe("true");
      expect(container.querySelector(".provider-save-bar-status")).toBeNull();
      await selectScope("repo");
      await pick("Codex default permissions", "Supervised");
      await clickButton("Save");
      expect(providerSessionDefaults("codex", "/repo")).toMatchObject({
        runtimeMode: "supervised",
      });
      await pick("Codex default permissions", "Bycoda defaults (Full access)");
      await clickButton("Save");
      expect(providerSessionDefaults("codex", "/repo").runtimeMode).toBe("full-access");
    } finally {
      await act(async () => resetHarnessModelOverlays());
    }
  });
  async function pick(label: string, optionLabel: string) {
    await vi.waitFor(() =>
      expect(container.querySelector(`[aria-label^="${label}"]`)).toBeTruthy(),
    );
    const trigger = container.querySelector<HTMLButtonElement>(`[aria-label^="${label}"]`)!;
    expect(trigger).toBeTruthy();
    const radio =
      trigger.querySelector<HTMLButtonElement>(`[role="radio"][aria-label="${optionLabel}"]`) ??
      [...trigger.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((node) =>
        node.textContent?.endsWith(optionLabel),
      );
    if (radio) {
      await act(async () => radio.click());
      return;
    }
    await act(async () => trigger.click());
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (node) => node.textContent?.trim().endsWith(optionLabel),
    )!;
    expect(option).toBeTruthy();
    await act(async () => option.click());
  }
  const clickButton = async (text: string) =>
    act(async () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => button.textContent?.trim() === text)!
        .click(),
    );
  async function openDefaults(provider: string) {
    await pick("Provider defaults", provider);
  }
  /** The Host's helper layers load after the page renders; helper rows then show them. */
  async function hostLayersLoaded() {
    await vi.waitFor(() =>
      expect(
        vi.mocked(remoteRequest).mock.calls.some((call) => call[1] === "modelRouting.get"),
      ).toBe(true),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
  async function chooseApplyTo(label: string) {
    const bar = container.querySelector<HTMLElement>("[data-settings-save-bar]")!;
    await chooseSelect(selectTrigger(bar, "Apply to"), label);
  }
  const scopeTrigger = () => selectTrigger(container, "Where these settings apply");
  const checkedScope = () => scopeTrigger().textContent;
  async function selectScope(label: string, decision?: "Keep editing" | "Discard and leave") {
    // Reopen the target chooser when the scoped view is already selected.
    if (checkedScope() === "Groups and projects") {
      await act(async () =>
        scopeTrigger()
          .parentElement?.parentElement?.querySelector<HTMLButtonElement>(
            'button[aria-haspopup="dialog"]',
          )!
          .click(),
      );
    } else {
      await chooseSelect(scopeTrigger(), "Groups and projects");
    }
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (node) => node.textContent?.includes(label),
    );
    expect(option, document.body.textContent ?? "").toBeTruthy();
    await act(async () => option!.click());
    if (decision) {
      expect(document.body.textContent).toContain("Save changes before leaving?");
      await act(async () =>
        [...document.querySelectorAll<HTMLButtonElement>("button")]
          .find((node) => node.textContent === decision)!
          .click(),
      );
    }
    // The list stays open for more picks; Done closes it.
    const done = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="dialog"][aria-label="Choose groups or projects"] button',
      ),
    ].find((node) => node.textContent === "Done");
    if (done) await act(async () => done.click());
  }

  it("lets a project pick the account a provider starts on and inherit its defaults", async () => {
    saveProviderAccount({ id: "account-home", provider: "claude", label: "Home" });
    saveProviderAccount({ id: "account-work", provider: "claude", label: "Work" });
    saveAccountSessionDefaults("claude", "account-work", { runtimeMode: "supervised" });
    await render();
    await openDefaults("Claude Code");
    // Global keeps its scope switch; a project saves which account its chats start on.
    expect(
      container.querySelector('[aria-label="Claude Code account for this project"]'),
    ).toBeNull();
    await selectScope("repo");
    const permissions = () =>
      container.querySelector('[aria-label^="Claude Code default permissions"]')?.textContent;
    // Nothing is inherited yet: the row names the mode that applies, not an inherited default.
    expect(permissions()).toBe("Supervised");
    await pick("Claude Code account for this project", "Work");
    expect(permissions()).toContain("Bycoda defaults (Supervised)");
    await clickButton("Save");
    expect(loadProjectProviderSettings("/repo").accounts).toEqual({ claude: "account-work" });
  });

  it("puts projects with their own helpers back on the shown ones, with undo", async () => {
    const old = '[{"harness":"claude","model":"claude:sonnet"}]';
    const own = (path: string) => loadOwnProjectProviderSettings(path).defaults?.claude;
    for (const path of ["C:/one", "C:/two"])
      setProjectSessionDefaults(path, "claude", {
        effort: "high",
        extras: { crossSubagents: old },
      });
    const shown = vi.spyOn(toast, "show");
    await render();
    expect(container.textContent).toContain("Projects with their own helpers: 2");

    await clickButton("Reset");
    const dialog = document.querySelector('[role="alertdialog"],[role="dialog"]')!;
    expect(dialog.textContent).toContain("one, two");
    expect(own("C:/one")?.extras).toBeDefined();
    const confirm = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset",
    )!;
    await act(async () => confirm.click());

    expect(own("C:/one")).toEqual({ effort: "high" });
    expect(own("C:/two")).toEqual({ effort: "high" });
    expect(container.textContent).not.toContain("Projects with their own helpers");

    const { action } = shown.mock.calls.at(-1)![0];
    await act(async () => void (action as { onClick: () => void }).onClick());
    expect(own("C:/one")?.extras?.crossSubagents).toBe(old);
    shown.mockRestore();
  });

  it("asks before changing destination and keeps the draft when editing continues", async () => {
    await render();
    await openDefaults("Claude Code");
    await pick("Claude Code default permissions", "Full access");
    await selectScope("repo", "Keep editing");
    expect(checkedScope()).toBe("All projects");
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain(
      "1 unsaved change",
    );
    await selectScope("repo", "Discard and leave");
    expect(checkedScope()).toBe("Groups and projects");
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).not.toContain(
      "unsaved change",
    );
  });

  it("keeps pending defaults across tabs until Save or Discard", async () => {
    await render();
    await openDefaults("Claude Code");
    await pick("Claude Code default permissions", "Full access");
    await render("work");
    await render();
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain(
      "1 unsaved change",
    );
    await clickButton("Discard");
    expect(container.querySelector("[data-settings-save-bar]")).toBeNull();
    expect(providerSessionDefaults("claude").runtimeMode).not.toBe("full-access");
  });

  it("inherits the global default provider and picker visibility in project scope", async () => {
    localStorage.setItem(
      "bycoda.lastModel",
      JSON.stringify({ harness: "claude", model: "claude:opus-5" }),
    );
    await render();
    await openDefaults("Claude Code");
    await selectScope("repo");

    // A project with no overrides shows the inherited global default provider.
    expect(
      container.querySelector('[data-setting-id="agent-clis"] [aria-label^="Provider defaults"]'),
    ).not.toBeNull();
    const card = container.querySelector('[data-setting-id="default-provider"]')!;
    expect(card.querySelector('[aria-label^="Default provider"]')!.textContent).toBe("Claude Code");
    expect(card.textContent).toContain("Inherited from All projects");
    const projectToggle = (name: string) =>
      container.querySelector<HTMLButtonElement>(
        `[aria-label="Show ${name} in the project model picker"]`,
      )!;
    // Picker visibility also inherits the global setting.
    expect(projectToggle("Claude Code").getAttribute("aria-checked")).toBe("true");
  });
  it("puts the default choice first and edits it without choosing a provider below", async () => {
    saveProviderAccount({ id: "account-work", provider: "claude", label: "Work" });
    saveLastModelChoice("claude", "claude:opus-5-5");
    await render();
    expect(container.querySelector("[data-setting-id='models-chat'] [data-setting-id]")).toBe(
      container.querySelector('[data-setting-id="default-provider"]'),
    );
    const select = (label: string) =>
      container.querySelector(`[data-setting-id="default-provider"] [aria-label^="${label}"]`);
    expect(select("Default provider")!.textContent).toBe("Claude Code");
    // The account in use is shown although nobody picked one.
    expect(select("Default account")!.textContent).toBe("Default account");
    expect(select("Default model")!.textContent).toContain("Opus 5.5");
    // Account, model and effort of the default provider are not said again below.
    expect(container.querySelector('[aria-label^="Claude Code model"]')).toBeNull();
    await pick("Default account", "Work");
    expect(defaultProviderAccountId("claude")).toBe("default");
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain(
      "1 unsaved change",
    );
    await clickButton("Save");
    expect(defaultProviderAccountId("claude")).toBe("account-work");
    await pick("Default provider", "Codex");
    await clickButton("Discard");
    expect(select("Default provider")!.textContent).toBe("Claude Code");
    await openDefaults("Codex");
    expect(select("Default provider")!.textContent).toBe("Claude Code");
    expect(container.textContent).not.toContain("Make default");
    await pick("Default provider", "Codex");
    await clickButton("Save");
    expect(loadLastModelChoice()?.harness).toBe("codex");
  });
  it("keeps the default effort's Automatic as a switch, not a list value", async () => {
    saveLastModelChoice("codex", "codex:test");
    setHarnessModels("codex", [
      {
        id: "codex:test",
        harness: "codex",
        name: "Test",
        settings: [
          {
            id: "effort",
            label: "Effort",
            kind: "select",
            value: "medium",
            options: [
              { value: "medium", label: "Medium" },
              { value: "high", label: "High" },
            ],
          },
        ],
      },
    ]);
    try {
      await render();
      await openDefaults("Codex");
      const scale = () =>
        container.querySelector('[aria-label="Default effort"]')!.closest(".provider-effort")!;
      const automatic = () => scale().querySelector<HTMLInputElement>('[role="switch"]')!;
      expect(automatic()).toBeTruthy();
      expect(
        container.querySelector('[aria-label^="Codex default permissions"]')?.textContent,
      ).toBe("Supervised");
      await pick("Default effort", "High");
      await clickButton("Save");
      expect(providerSessionDefaults("codex").effort).toBe("high");
      await act(async () => automatic().click());
      await clickButton("Save");
      expect(providerSessionDefaults("codex").effort).toBeUndefined();
    } finally {
      setHarnessModels("codex", []);
    }
  });

  it("offers only providers that are turned on, and shows the default when one is turned off", async () => {
    saveLastModelChoice("codex", "codex:gpt-6.1-sol");
    savePickerProviderVisible("cursor", false);
    await render();
    const provider = selectTrigger(container, "Provider defaults");
    const offered = await openSelect(provider);
    // The default provider leads; Cursor is off and the rest is not installed.
    expect(offered.map((node) => node.textContent)).toEqual(["Codex", "Claude Code"]);
    await act(async () => offered[1].click());
    const permissions = (name: string) =>
      container.querySelector(`[aria-label^="${name} default permissions"]`);
    expect(permissions("Claude Code")).not.toBeNull();
    await act(async () => savePickerProviderVisible("claude", false));
    expect(permissions("Claude Code")).toBeNull();
    expect(permissions("Codex")).not.toBeNull();
  });
  it("shows chat and subagent rows together in Defaults and saves one draft", async () => {
    await render();
    await openDefaults("Claude Code");
    expect(
      container.querySelector('[aria-label^="Claude Code default permissions"]'),
    ).not.toBeNull();
    expect(container.querySelector('[role="radiogroup"][aria-label="Subagents"]')).not.toBeNull();
    await pick("Claude Code default permissions", "Full access");
    const subagents = container.querySelector('[role="radiogroup"][aria-label="Subagents"]')!;
    const off = [...subagents.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (button) => button.textContent === "Off",
    )!;
    await act(async () => off.click());
    expect(providerSessionDefaults("claude").runtimeMode).not.toBe("full-access");
    await clickButton("Save");
    expect(providerSessionDefaults("claude")).toMatchObject({
      runtimeMode: "full-access",
      extras: { crossSubagents: "[]" },
    });
  });

  it("keeps the account selection while chat and subagent rows share one draft", async () => {
    localStorage.setItem(
      "bycoda.providerAccounts.v1",
      JSON.stringify({ claude: [{ id: "account-work", label: "Work" }] }),
    );
    await render();
    await openDefaults("Claude Code");
    await pick("Account", "Work");
    await pick("Claude Code default permissions", "Full access");
    expect(container.querySelector('[aria-label^="Account"]')?.textContent).toContain("Work");
    const subagents = container.querySelector('[role="radiogroup"][aria-label="Subagents"]')!;
    const off = [...subagents.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (button) => button.textContent === "Off",
    )!;
    await act(async () => off.click());
    await clickButton("Save");
    expect(accountSessionDefaults("claude", "account-work")).toMatchObject({
      runtimeMode: "full-access",
      extras: { crossSubagents: "[]" },
    });
    expect(providerSessionDefaults("claude").runtimeMode).not.toBe("full-access");
  });

  it("writes Subagents to the capable Host, preserves routing and keeps rejected drafts", async () => {
    let hostState: ModelRoutingState = {
      ...structuredClone(EMPTY_MODEL_ROUTING),
      version: 5,
      updatedAt: 1,
      defaultMaxRunMinutes: 75,
    };
    hostState.delegation.global = { crossSubagentMaxEffort: "high" };
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" });
    vi.mocked(machineCapabilities).mockResolvedValue(["models.routing.v1"]);
    let rejectSave = true;
    vi.mocked(remoteRequest).mockImplementation(async (_id, method, params) => {
      if (method === "modelRouting.save") {
        if (rejectSave) throw new Error("Version conflict");
        const input = params as {
          expectedVersion: number;
          draft: typeof EMPTY_MODEL_ROUTING;
        };
        expect(input.expectedVersion).toBe(5);
        expect(input.draft.defaultMaxRunMinutes).toBe(75);
        hostState = { ...input.draft, version: 6, updatedAt: 2 };
      }
      return { state: hostState };
    });
    await render();
    await openDefaults("Claude Code");
    await hostLayersLoaded();
    // One scope control on the page: the save bar's Apply to; helpers have no picker of their own.
    expect(container.textContent).not.toContain("Applies to");
    expect(container.textContent).not.toContain("Global settings apply to chats");
    expect(container.querySelector('[role="img"][aria-label="Help"]')).not.toBeNull();
    const subagents = container.querySelector('[role="radiogroup"][aria-label="Subagents"]')!;
    const off = [...subagents.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (node) => node.textContent === "Off",
    )!;
    await act(async () => off.click());
    await chooseApplyTo("All providers");
    await clickButton("Save");
    expect(container.textContent).toContain("Version conflict");
    expect(hostState.delegation.providers.claude).toBeUndefined();
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain("Retry");
    rejectSave = false;
    await clickButton("Retry");
    // Apply to All providers: the edit joins the shared layer, no provider copy.
    expect(hostState.delegation.providers.claude).toBeUndefined();
    expect(hostState.delegation.global).toEqual({
      crossSubagentMaxEffort: "high",
      crossSubagents: "[]",
    });
    expect(providerSessionDefaults("claude").extras).toMatchObject({
      crossSubagents: "[]",
      crossSubagentMaxEffort: "high",
    });
  });
  it("saves a helper edit to the shown provider unless Apply to says All providers", async () => {
    let hostState: ModelRoutingState = {
      ...structuredClone(EMPTY_MODEL_ROUTING),
      version: 5,
      updatedAt: 1,
    };
    hostState.delegation.global = { crossSubagents: "auto" };
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" });
    vi.mocked(machineCapabilities).mockResolvedValue(["models.routing.v1"]);
    vi.mocked(remoteRequest).mockImplementation(async (_id, method, params) => {
      if (method === "modelRouting.save") {
        const input = params as { draft: typeof EMPTY_MODEL_ROUTING };
        hostState = { ...input.draft, version: 6, updatedAt: 2 };
      }
      return { state: hostState };
    });
    await render();
    await openDefaults("Claude Code");
    await hostLayersLoaded();
    const subagents = container.querySelector('[role="radiogroup"][aria-label="Subagents"]')!;
    await act(async () =>
      [...subagents.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
        .find((node) => node.textContent === "Off")!
        .click(),
    );
    const bar = container.querySelector<HTMLElement>("[data-settings-save-bar]")!;
    expect(selectTrigger(bar, "Apply to").textContent).toBe("Claude Code");
    await clickButton("Save");
    expect(hostState.delegation.providers.claude).toEqual({ crossSubagents: "[]" });
    expect(hostState.delegation.global).toEqual({ crossSubagents: "auto" });
  });
  it("shows a provider's own helpers and resets them to the All providers value", async () => {
    let hostState: ModelRoutingState = {
      ...structuredClone(EMPTY_MODEL_ROUTING),
      version: 5,
      updatedAt: 1,
    };
    hostState.delegation.global = { crossSubagents: "auto" };
    hostState.delegation.providers.claude = { crossSubagents: "[]" };
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" });
    vi.mocked(machineCapabilities).mockResolvedValue(["models.routing.v1"]);
    vi.mocked(remoteRequest).mockImplementation(async (_id, method, params) => {
      if (method === "modelRouting.save") {
        const input = params as { draft: typeof EMPTY_MODEL_ROUTING };
        hostState = { ...input.draft, version: 6, updatedAt: 2 };
      }
      return { state: hostState };
    });
    await render();
    await openDefaults("Claude Code");
    // The Host's helper layer arrives after the page renders; the provider's own value offers
    // a way back to the All providers value.
    await vi.waitFor(() =>
      expect(
        container.querySelector('button[aria-label^="Use the All providers value"]'),
      ).not.toBeNull(),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="Use the All providers value"]')!
        .click(),
    );
    await clickButton("Save");
    expect(hostState.delegation.providers.claude).toBeUndefined();
    expect(hostState.delegation.global).toEqual({ crossSubagents: "auto" });
  });
  it("retains a delayed defaults save across remount and blocks duplicate submission", async () => {
    let hostState: ModelRoutingState = {
      ...structuredClone(EMPTY_MODEL_ROUTING),
      version: 5,
      updatedAt: 1,
    };
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" });
    vi.mocked(machineCapabilities).mockResolvedValue(["models.routing.v1"]);
    let finish!: (value: unknown) => void;
    vi.mocked(remoteRequest).mockImplementation(async (_id, method) =>
      method === "modelRouting.save"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : { state: hostState },
    );
    await render();
    await openDefaults("Claude Code");
    const group = container.querySelector('[role="radiogroup"][aria-label="Subagents"]')!;
    await act(async () =>
      [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
        .find((node) => node.textContent === "Off")!
        .click(),
    );
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Save")!
        .click();
    });
    await vi.waitFor(() => expect(finish).toBeDefined());
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client: queryClient }, null)),
    );
    await render();
    expect(
      vi.mocked(remoteRequest).mock.calls.filter((call) => call[1] === "modelRouting.save"),
    ).toHaveLength(1);
    hostState = {
      ...hostState,
      version: 6,
      delegation: { ...hostState.delegation, providers: { claude: { crossSubagents: "[]" } } },
    };
    await act(async () => finish({ state: hostState }));
    await vi.waitFor(() =>
      expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain("Saved"),
    );
  });

  async function pendingDefaults(hostId: string, account = false) {
    if (account)
      localStorage.setItem(
        "bycoda.providerAccounts.v1",
        JSON.stringify({ claude: [{ id: "account-work", label: "Work" }] }),
      );
    let hostState: ModelRoutingState = {
      ...structuredClone(EMPTY_MODEL_ROUTING),
      version: 5,
      updatedAt: 1,
    };
    mockLocalHost({ id: hostId, localHost: true, endpoint: "http://127.0.0.1:7777" });
    vi.mocked(machineCapabilities).mockResolvedValue(["models.routing.v1"]);
    let reject!: (error: Error) => void;
    let resolve!: (value: unknown) => void;
    vi.mocked(remoteRequest).mockImplementation(async (_id, method) =>
      method === "modelRouting.save"
        ? new Promise((done, fail) => {
            resolve = done;
            reject = fail;
          })
        : { state: hostState },
    );
    await render();
    await openDefaults("Claude Code");
    if (account) await pick("Account", "Work");
    else await hostLayersLoaded();
    const group = container.querySelector('[role="radiogroup"][aria-label="Subagents"]')!;
    await act(async () =>
      [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
        .find((node) => node.textContent === "Off")!
        .click(),
    );
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Save")!
        .click();
    });
    await vi.waitFor(() => expect(reject).toBeDefined());
    return {
      reject: (error: Error) => reject(error),
      resolve: () => {
        hostState = { ...hostState, version: 6 };
        resolve({ state: hostState });
      },
    };
  }
  it("retains a failed delayed save after remount and retries once", async () => {
    const pending = await pendingDefaults("fail-host");
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client: queryClient }, null)),
    );
    await render();
    await act(async () => pending.reject(new Error("deferred failure")));
    await vi.waitFor(() =>
      expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain("Retry"),
    );
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain("Retry");
    vi.mocked(remoteRequest).mockImplementation(async (_id, method) => ({
      state: {
        ...structuredClone(EMPTY_MODEL_ROUTING),
        version: method === "modelRouting.save" ? 6 : 5,
        updatedAt: 1,
      },
    }));
    await clickButton("Retry");
    expect(
      vi.mocked(remoteRequest).mock.calls.filter((call) => call[1] === "modelRouting.save"),
    ).toHaveLength(2);
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain("Saved");
  });
  it("keeps the destination fixed until its pending save finishes", async () => {
    const pending = await pendingDefaults("target-host");
    const request = vi
      .mocked(remoteRequest)
      .mock.calls.find((call) => call[1] === "modelRouting.save")!;
    expect(request[0]).toBe("target-host");
    expect(request[2]).toMatchObject({
      expectedVersion: 5,
      // Apply to starts on the shown provider, so the edit lands in its own layer.
      draft: { delegation: { providers: { claude: { crossSubagents: "[]" } } } },
    });
    await selectScope("repo", "Keep editing");
    expect(document.body.textContent).not.toContain("Discard and leave");
    expect(checkedScope()).toBe("All projects");
    await act(async () => pending.resolve());
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain("Saved");
    await selectScope("repo");
    expect(checkedScope()).toBe("Groups and projects");
  });
  it("keeps one draft across providers and accounts in one project", async () => {
    localStorage.setItem(
      "bycoda.providerAccounts.v1",
      JSON.stringify({ claude: [{ id: "account-work", label: "Work" }] }),
    );
    await render();
    await openDefaults("Claude Code");
    await pick("Claude Code default permissions", "Full access");
    await pick("Account", "Work");
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain(
      "unsaved change",
    );
    // One draft spans every provider, so switching never hides the edit.
    await pick("Provider defaults", "Codex");
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain(
      "unsaved change",
    );
  });

  it("shows loading while Host capabilities are pending", async () => {
    let finish!: (value: string[]) => void;
    mockLocalHost({ id: "pending", localHost: true, endpoint: "http://127.0.0.1:7777" });
    vi.mocked(machineCapabilities).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render("work");
    await vi.waitFor(() => expect(finish).toBeDefined());
    await vi.waitFor(() => {
      const status = container.querySelector('[data-setting-id="models-order"] [role="status"]');
      expect(status?.getAttribute("aria-label") ?? status?.textContent).toContain("Loading");
    });
    expect(container.textContent).not.toContain("unavailable on this computer");
    await act(async () => finish(["models.routing.v1"]));
  });

  const office = { id: "office", name: "Office", endpoint: "https://office.invalid" };
  const optionLabels = async () => {
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label^="Applying settings to"]')!.click(),
    );
    return [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((node) =>
      node.textContent?.trim(),
    );
  };

  it("lists every saved machine at once, before any of them answers", async () => {
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" }, [office]);
    vi.mocked(machineCapabilities).mockImplementation(() => new Promise(() => {}));
    await render("work");
    await vi.waitFor(() =>
      expect(container.querySelector('[aria-label^="Applying settings to"]')).not.toBeNull(),
    );
    expect(await optionLabels()).toEqual(["This computer · Checking…", "Office · Checking…"]);
    expect(container.querySelector('[data-testid="model-order"]')).toBeNull();
  });

  it("selects an offline machine without editing it or switching to another one", async () => {
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" }, [office]);
    applyRemoteConnection("env-office", {
      type: "failure",
      error: "Machine is unreachable",
      at: Date.now(),
    });
    vi.mocked(machineCapabilities).mockImplementation(async (machine) => {
      if (machine.id === "office") throw new Error("Machine is unreachable");
      return ["models.routing.v1"];
    });
    await render("work");
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="model-order"]')).not.toBeNull(),
    );
    expect(await optionLabels()).toEqual(["This computer", "Office · Offline"]);
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((node) => node.textContent?.includes("Office"))!
        .click(),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Office is offline."));
    expect(container.querySelector('[data-testid="model-order"]')).toBeNull();
    expect(
      [...container.querySelectorAll("button")].filter((node) => node.textContent === "Retry"),
    ).toHaveLength(1);
  });

  it("says a removed machine is gone and returns to this computer only when asked", async () => {
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" }, [office]);
    vi.mocked(machineCapabilities).mockResolvedValue(["models.routing.v1"]);
    await render("work");
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="model-order"]')).not.toBeNull(),
    );
    await optionLabels();
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((node) => node.textContent?.includes("Office"))!
        .click(),
    );
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="model-order"]')).not.toBeNull(),
    );
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" });
    await act(async () => {
      window.dispatchEvent(new Event("bycoda:remote-machines"));
    });
    await vi.waitFor(() =>
      expect(container.textContent).toContain("This computer is no longer available."),
    );
    expect(container.querySelector('[data-testid="model-order"]')).toBeNull();
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((node) => node.textContent === "Use this computer")!
        .click(),
    );
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="model-order"]')).not.toBeNull(),
    );
  });

  it("keeps originating account payload and the saved state when the provider changes during save", async () => {
    const pending = await pendingDefaults("account-host", true);
    const request = vi
      .mocked(remoteRequest)
      .mock.calls.find((call) => call[1] === "modelRouting.save")!;
    expect(request[0]).toBe("account-host");
    expect(request[2]).toMatchObject({
      expectedVersion: 5,
      draft: { delegation: { accounts: { "claude\naccount-work": { crossSubagents: "[]" } } } },
    });
    await pick("Provider defaults", "Codex");
    await act(async () => pending.resolve());
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain("Saved");
    await pick("Provider defaults", "Claude Code");
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain("Saved");
  });

  it("renders Agent behavior at the bottom of Defaults and orders Subagents before Advisor", async () => {
    await render("defaults");
    const text = container.textContent ?? "";
    expect(text).toContain("Agent behavior");
    expect(container.querySelector('[data-setting-id="bykit-instructions"]')).not.toBeNull();
    const helpers = container.querySelector('[data-setting-id="models-delegation"]')!;
    const helpersText = helpers.textContent ?? "";
    expect(helpersText.indexOf("Subagents")).toBeGreaterThanOrEqual(0);
    expect(helpersText.indexOf("Advisor")).toBeGreaterThan(helpersText.indexOf("Subagents"));
    await render("work");
    expect(container.querySelector('[data-setting-id="bykit-instructions"]')).toBeNull();
  });

  it("wires onApplyDefaults to the Defaults draft for the local Host only", async () => {
    saveProviderAccount({ id: "account-work", provider: "claude", label: "Work" });
    mockLocalHost({ id: "local", localHost: true, endpoint: "http://127.0.0.1:7777" }, [office]);
    vi.mocked(machineCapabilities).mockResolvedValue(["models.routing.v1"]);
    await render("work");
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="model-order"]')).not.toBeNull(),
    );
    const apply = lastModelOrderProps?.onApplyDefaults as
      | ((defaults: {
          defaultProvider?: string;
          defaultAccounts?: Record<string, string>;
          providers?: Record<string, { model?: string; effort?: string }>;
        }) => void)
      | undefined;
    expect(apply).toBeTypeOf("function");
    await act(async () => {
      apply?.({
        defaultProvider: "claude",
        defaultAccounts: { claude: "account-work" },
        providers: { claude: { model: "claude:opus-5-5", effort: "high" } },
      });
    });
    await render("defaults");
    expect(container.querySelector("[data-settings-save-bar]")?.textContent).toContain(
      "unsaved change",
    );
    await clickButton("Save");
    expect(loadLastModelChoice()?.harness).toBe("claude");
    expect(defaultProviderAccountId("claude")).toBe("account-work");
    expect(providerSessionDefaults("claude").effort).toBe("high");

    await render("work");
    await optionLabels();
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((node) => node.textContent?.includes("Office"))!
        .click(),
    );
    await vi.waitFor(() => expect(lastModelOrderProps?.machineId).toBe("office"));
    expect(lastModelOrderProps?.onApplyDefaults).toBeUndefined();
  });
});
