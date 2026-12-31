// @vitest-environment happy-dom
import { chooseSelect, selectTrigger } from "../../../shared/ui/Select.test-support";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import * as clipboard from "../../../platform/tauri/clipboard";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { SettingsView } from "./SettingsView";
import { settingDomId } from "../../../shared/ui/settings/settingsContexts";
import { DEFAULT_AGENT_DEFAULTS } from "../../tasks/public/agentDefaults";
import { acceptAgentDefaults } from "../model/agentDefaultsStore";
import { applyThemePreference } from "../model/appearance";
import { loadKeepAwakeEnabled, loadKeepAwakeHoldAfter } from "../model/settings";
import { resetRetainedProvidersPage } from "./ProviderSettings";
import { navigationGroups } from "./SettingsAccountRow";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { rememberNotificationProjects } from "../../notifications/model/notificationProjects";
import { openErrorDetails } from "../../sessions/ui/errorDetails.fixture";
import {
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  currentKeybindings,
  keybindingSettingId,
  searchSettings,
  settingsSectionsByGroup,
  settingsSectionForAnchor,
  type SettingsSectionId,
} from "../model/settings";
import {
  providerAccounts,
  saveProviderAccount,
  defaultProviderAccountId,
} from "../../providers/model/providerAccounts";
import { clearCachedRateLimits, setCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { HARNESSES, HARNESS_TITLE } from "../../sessions/model/session";

const platform = vi.hoisted(() => ({ isWindows: false }));
vi.mock("../../workspaces/model/workspaceClient", async (original) => ({
  ...(await original<typeof import("../../workspaces/model/workspaceClient")>()),
  resolveWorkspaceContext: async (cwd: string) => ({
    cwd,
    projectId: "settings-fixture",
    environmentId: "fixture-env",
    machineId: "fixture-machine",
  }),
  getWorkspaceCapabilities: async () => [
    "workspaces.managed.v1",
    "workspaces.policy.v1",
    "workspaces.lifecycle.v1",
  ],
  workspaceRequest: async (method: string) => {
    if (method === "workspaces.list") return [];
    if (method === "projects.workspacePolicy.get")
      return {
        revision: 1,
        resolved: {
          appliedScopes: ["host"],
          policy: {
            defaultMode: "worktree",
            integrationBranchRef: "refs/heads/main",
            root: null,
            pinned: false,
            retention: Object.fromEntries(
              ["active", "idle", "finished", "merged", "abandoned"].map((key) => [key, "never"]),
            ),
            disk: {
              budgetBytes: 50 * 1_073_741_824,
              warningRatio: 0.8,
              minimumFreeBytes: 20 * 1_073_741_824,
            },
          },
        },
      };
    if (method === "workspaces.storage.status")
      return {
        root: "/worktrees",
        materializedBytes: null,
        sharedCacheBytes: null,
        recoveryBytes: null,
        freeBytes: null,
        budgetBytes: 50 * 1_073_741_824,
        warningRatio: 0.8,
        minimumFreeBytes: 20 * 1_073_741_824,
        materialization: "unknown",
        requiredFreeBytes: null,
        missingPaths: [],
      };
    throw new Error(`Unexpected settings workspace method: ${method}`);
  },
}));
vi.mock("../../host-tools/desktopControlClient", () => ({
  desktopControlRequest: async () => ({
    configuration: {
      enabled: true,
      binaryPath: "",
      binarySha256: "",
      allowedApps: [],
      allowPhysicalInput: false,
      permissionMode: "ask",
      allowAllApps: false,
      driver: "cua-driver",
      version: 1,
    },
    status: {
      installed: true,
      verified: true,
      enabled: true,
      stopped: false,
      active: false,
      upstreamRef: "pinned",
      protocol: "2.5",
      capabilities: {
        driver: "cua-driver",
        ready: true,
        providers: { "agent-desktop": true, "cua-driver": true },
      },
    },
  }),
  desktopHelperRequest: async () => ({ phase: "missing" }),
}));
vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/platform")>()),
  get IS_WIN() {
    return platform.isWindows;
  },
}));

/** Fake Host: a confirmed save is acknowledged by accepting the updated record. */
vi.mock("../model/agentDefaults", async (original) => {
  const actual = await original<object>();
  const store = await import("../model/agentDefaultsStore");
  return {
    ...actual,
    saveAgentDefaultConfirmed: async (key: string, value: unknown) => {
      const record = store.agentDefaultsSnapshot()!;
      store.acceptAgentDefaults({ agentDefaults: { ...record, [key]: value } });
      return true;
    },
  };
});

// Provider-side commands (binary probes, updates, credentials) run on the Host.
const host = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/tauri/hostCommand", () => ({
  hostCommand: (command: string, args?: unknown) => host(command, args),
  hasHostCommand: () => true,
  configureHostCommand: vi.fn(),
}));
vi.mock("../model/installedFonts", () => ({
  useInstalledFonts: () => ({ status: "ready", all: ["Verdana"], monospace: [] }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
  convertFileSrc: (path: string) => path,
  isTauri: vi.fn(() => false),
}));
vi.mock("@tauri-apps/api/app", () => ({
  getIdentifier: async () => "com.bycoda.desktop", // the official build enables the updater row
  getVersion: async () => "1.0.0",
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    isFullscreen: async () => false,
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => id === "claude" || id === "cursor",
  hasProbedHarnessAvailability: () => true,
  hasSettledHarnessAvailability: () => true,
  isHarnessAvailabilityProbing: () => false,
  harnessAvailabilityVerdict: (id: string) =>
    id === "claude" || id === "cursor" ? "present" : "missing",
  getHarnessAvailabilitySnapshot: () => 0,
  subscribeHarnessAvailability: () => () => {},
  probeHarnessAvailability: async () => {},
  harnessUnavailableHint: () => "",
}));

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let onSelectSection: ReturnType<typeof vi.fn<(section: SettingsSectionId) => void>>;

function mockLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  });
}

async function render(
  section: SettingsSectionId,
  options: Partial<ComponentProps<typeof SettingsView>> = {},
) {
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(SettingsView, {
          section,
          anchor: section === "providers" ? "provider-accounts" : undefined,
          cwd: "/repo",
          sessions: [],
          onClose: vi.fn(),
          onSelectSection,
          onOpenSession: vi.fn(),
          onArchiveSession: vi.fn(),
          onDeleteSession: vi.fn(),
          onOpenWhatsNew: vi.fn(),
          ...options,
        }),
      ),
    ),
  );
}

/** The providers page mounts one provider's panels; pick it from the rail first (#1021). */
async function selectProvider(title: string) {
  const item = container.querySelector<HTMLButtonElement>(`[aria-label^="${title},"]`);
  if (item) await act(async () => item.click());
}

/** Selects an Appearance tab; hidden tabs keep their DOM but defer updates. */
async function openAppearanceTab(label: string) {
  // The settings navigation also has a Chat entry, so only the Appearance tab list is searched.
  const tab = [
    ...container.querySelectorAll<HTMLElement>(
      '[role="tablist"][aria-label="Appearance"] [role="tab"]',
    ),
  ].find((item) => item.textContent === label);
  await act(async () => tab!.click());
}

/** The account dialog's name field, named by its visible "Account name" label. */
function accountNameInput() {
  const label = [...document.querySelectorAll("label")].find(
    (item) => item.textContent?.trim() === "Account name",
  );
  return (
    label?.htmlFor ? document.getElementById(label.htmlFor) : label?.querySelector("input")
  ) as HTMLInputElement;
}

/** Opens a provider account's overflow menu and picks one of its items. */
async function accountAction(account: string, item: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>(`[aria-label="Actions for ${account}"]`)!.click(),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>(`[role="menuitem"][aria-label="${item}"]`)!.click(),
  );
}

/** The General page's About link that shows `address` (its full address is only a tooltip). */
function productLink(address: string): HTMLButtonElement {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button.general-about-link"),
  ).find((button) => button.textContent?.trim() === address)!;
}

function renderedSettingIds(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-setting-id]"),
    (node) => node.dataset.settingId!,
  );
}

beforeEach(() => {
  platform.isWindows = false;
  vi.mocked(isTauri).mockReturnValue(false);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockLocalStorage();
  acceptAgentDefaults({ agentDefaults: { ...DEFAULT_AGENT_DEFAULTS, version: 1 } });
  resetRetainedProvidersPage();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  onSelectSection = vi.fn<(section: SettingsSectionId) => void>();
  vi.mocked(invoke).mockReset().mockResolvedValue(undefined);
  host.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  clearCachedRateLimits();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("settings pages", () => {
  it("mounts only the selected section and replaces its scroller on navigation", async () => {
    await render("general");
    const firstScroller = container.querySelector("[data-settings-scroller]")!;
    expect(container.querySelectorAll("[data-settings-section]")).toHaveLength(1);
    await render("groupLock");
    expect(firstScroller.isConnected).toBe(false);
    expect(container.querySelector('[data-settings-section="general"]')).toBeNull();
    expect(container.querySelectorAll("[data-settings-section]")).toHaveLength(1);
    expect(container.querySelector('[data-settings-section="groupLock"]')).not.toBeNull();
    await render("general");
    expect(container.querySelector('[data-settings-section="groupLock"]')).toBeNull();
    expect(container.querySelector("[data-settings-scroller]")).not.toBe(firstScroller);
  });

  it("offers searchable categories with the current selection and navigates without a settings write", async () => {
    await render("general");
    const picker = container.querySelector(
      ".bycoda-settings-category-picker button",
    ) as HTMLButtonElement;
    expect(picker.textContent).toContain("General");
    await act(async () => picker.click());
    const input = document.body.querySelector<HTMLInputElement>('[role="combobox"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Terminal");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent?.includes("Terminal"),
    )!;
    expect(option).toBeDefined();
    await act(async () => option.click());
    expect(onSelectSection).toHaveBeenCalledWith("terminal");
    expect(vi.mocked(invoke).mock.calls.some(([method]) => method === "save_settings")).toBe(false);
  });
  it.each([
    {
      section: "appearance",
      key: "bycoda.collapsedProjectRailMode",
      initial: "compact",
      next: "hidden",
      selector: '[data-setting-id="collapsed-project-rail"] [role="radio"]',
      index: 1,
    },
    {
      section: "appearance",
      key: "bycoda.crewSceneEnabled",
      initial: "1",
      next: "0",
      selector: '[role="switch"][aria-label="Agent crew"]',
      tab: "Motion",
    },
    {
      section: "appearance",
      key: "bycoda.crewGrowthEnabled",
      initial: "1",
      next: "0",
      selector: '[data-setting-id="crew-growth"] [role="switch"]',
      tab: "Motion",
    },
    {
      section: "appearance",
      tab: "Chat",
      key: "bycoda.transcriptLayout",
      initial: "chat",
      next: "full",
      selector: '[data-setting-id="transcript-layout"] [role="radio"]',
      index: 0,
    },
    {
      section: "chat",
      key: "bycoda.transcriptAnchor",
      initial: "1",
      next: "0",
      selector: '[aria-label="Anchor prompts to top"][role="switch"]',
    },
    {
      section: "chat",
      key: "bycoda.modelControls",
      initial: "menu",
      next: "beside",
      selector: '[data-setting-id="model-controls"] [role="switch"]',
      index: 0,
    },
    {
      section: "worktrees",
      key: "bycoda.diffViewer",
      initial: "editor",
      next: "unified",
      selector: '[data-setting-id="diff-view"] [role="radio"]',
      index: 1,
    },
    {
      section: "workspace",
      key: "bycoda.liveAgentsEnabled",
      initial: "1",
      next: "0",
      selector: '[aria-label="Working agents"][role="switch"]',
    },
    {
      section: "providers",
      key: "bycoda.hiddenPickerProviders",
      initial: "[]",
      next: '["claude"]',
      selector: '[aria-label="Show Claude Code in the model picker"][role="switch"]',
    },
    {
      section: "notifications",
      key: "bycoda.sounds",
      initial: "1",
      next: "0",
      selector: '[aria-label="Sounds"][role="switch"]',
    },
    {
      section: "notifications",
      key: "bycoda.notifications",
      initial: "1",
      next: "0",
      selector: '[aria-label="Desktop notifications"][role="switch"]',
    },
    {
      section: "notifications",
      key: "bycoda.notifications.events.v1",
      initial: "{}",
      next: '{"finished":false}',
      selector: '[aria-label="Agent finished"][role="switch"]',
    },
    {
      section: "notifications",
      key: "bycoda.notifications.dailySummary.enabled",
      initial: "1",
      next: "0",
      selector: '[aria-label="Daily summary"][role="switch"]',
    },
    {
      section: "general",
      key: "bycoda.minimizeToTray",
      initial: "1",
      next: "0",
      selector: '[data-setting-id="minimize-to-tray"] [role="switch"]',
    },
  ])(
    "refreshes mounted $section controls after sibling storage changes to $key",
    async ({ section, key, initial, next, selector, index = 0, tab }) => {
      platform.isWindows = true;
      localStorage.setItem(
        "bycoda.lastModel",
        JSON.stringify({ harness: "claude", model: "claude:opus-5" }),
      );
      localStorage.setItem(key, initial);
      await render(section as SettingsSectionId);
      // Hidden Appearance tabs pause their updates, so the control's tab is opened first.
      if (tab) await openAppearanceTab(tab);
      const control = () => container.querySelectorAll(selector)[index];
      expect(control(), key).toBeDefined();
      const before = control()!.getAttribute("aria-checked");
      expect(before, key).not.toBeNull();
      await act(async () => {
        localStorage.setItem(key, next);
        window.dispatchEvent(new StorageEvent("storage", { key }));
      });
      expect(control()!.getAttribute("aria-checked"), key).not.toBe(before);
      expect(localStorage.getItem(key)).toBe(next);
    },
  );

  it.each([
    {
      key: "resumeAtReset",
      selector: '[data-setting-id="resume-at-reset"] [role="switch"]',
    },
    {
      key: "autoContinueInterrupted",
      selector: '[data-setting-id="auto-continue-interrupted"] [role="switch"]',
    },
  ] as const)(
    "refreshes mounted chat controls after the Host snapshot changes $key",
    async ({ key, selector }) => {
      platform.isWindows = true;
      localStorage.setItem(
        "bycoda.lastModel",
        JSON.stringify({ harness: "claude", model: "claude:opus-5" }),
      );
      await render("chat");
      const control = () => container.querySelector(selector);
      const before = control()?.getAttribute("aria-checked");
      expect(before, key).toBe("true");
      await act(async () => {
        acceptAgentDefaults({
          agentDefaults: { ...DEFAULT_AGENT_DEFAULTS, version: 2, [key]: false },
        });
      });
      expect(control()!.getAttribute("aria-checked"), key).toBe("false");
    },
  );

  it("shows the Host's Claude hooks default and refreshes it after the Host snapshot changes", async () => {
    localStorage.setItem(
      "bycoda.lastModel",
      JSON.stringify({ harness: "claude", model: "claude:opus-5" }),
    );
    await render("providers");
    const control = () =>
      container.querySelector('[aria-label="Claude Code hooks"][role="switch"]');
    expect(control()?.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      acceptAgentDefaults({
        agentDefaults: { ...DEFAULT_AGENT_DEFAULTS, version: 2, claudeHooks: false },
      });
    });
    expect(control()?.getAttribute("aria-checked")).toBe("false");
  });

  it("refreshes the mounted daily summary time when another window saves it", async () => {
    await render("notifications");
    const control = () =>
      [...container.querySelectorAll(".settings-row")]
        .find((row) =>
          row.querySelector(".settings-row-label")?.textContent?.includes("Delivery time"),
        )
        ?.querySelector<HTMLButtonElement>(
          'button[aria-haspopup="dialog"]:not([aria-label="Help"])',
        );
    const mountedControl = control();
    expect(mountedControl).toBeInstanceOf(HTMLButtonElement);
    expect(mountedControl?.textContent).toBe("9:00 AM");
    await act(async () => {
      localStorage.setItem("bycoda.notifications.dailySummary.time", "10:00");
      window.dispatchEvent(
        new StorageEvent("storage", { key: "bycoda.notifications.dailySummary.time" }),
      );
    });
    expect(control()).toBe(mountedControl);
    expect(control()?.textContent).toBe("10:00 AM");
  });
  it("restores appearance without resetting conversation display or explorer settings", async () => {
    localStorage.setItem(
      "bycoda.appearancePreferences.v1",
      JSON.stringify({ chatWidth: "wide", wordWrap: true, interfaceFont: "Verdana" }),
    );
    localStorage.setItem("bycoda.showExcludedFiles", "true");
    await render("appearance");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Reset all appearance settings"]')!
        .click(),
    );
    // Page-level restore is confirmed first; the dialog's confirm button runs the reset.
    const confirmReset = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((node) => node.textContent?.trim() === "Restore defaults")!;
    await act(async () => confirmReset.click());
    const preferences = JSON.parse(localStorage.getItem("bycoda.appearancePreferences.v1")!);
    expect(preferences).toMatchObject({
      chatWidth: "wide",
      wordWrap: true,
      interfaceFont: "Inter",
    });
    expect(localStorage.getItem("bycoda.showExcludedFiles")).toBe("true");
    await openAppearanceTab("Chat");
    expect(container.querySelector('[aria-label="Word wrap"]')?.getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("groups settings by the workflow they configure and preserves old anchor routes", async () => {
    const ownership = {
      chat: ["helper-models"],
      worktrees: ["git-generation-default", "diff-view", "project-worktrees"],
      groupLock: ["mask-emails", "start-in-privacy-mode"],
      permissions: ["file-access"],
      mcp: ["external-mcp-access"],
    } as const;
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "git_worktrees" ? { worktrees: [], defaultRoot: "/worktrees" } : undefined,
    );
    for (const section of [
      "chat",
      "worktrees",
      "groupLock",
      "appearance",
      "workspace",
      "providers",
    ] as const) {
      await render(section);
      for (const [owner, ids] of Object.entries(ownership)) {
        for (const id of ids) {
          expect(renderedSettingIds().includes(id), `${section}: ${id}`).toBe(owner === section);
          expect(settingsSectionForAnchor("general", id)).toBe(owner);
          expect(
            searchSettings(SETTINGS_INDEX.find((entry) => entry.id === id)!.label, 100).some(
              (result) => result.settingId === id && result.section === owner,
            ),
          ).toBe(true);
        }
      }
    }
    expect(settingsSectionForAnchor("chat", "unknown-anchor")).toBe("chat");
    for (const id of [
      "chat-width",
      "code-word-wrap",
      "streaming-text-mode",
      "transcript-layout",
      "tool-visibility",
    ])
      expect(settingsSectionForAnchor("chat", id)).toBe("appearance");
    expect(settingsSectionForAnchor("appearance")).toBe("appearance");
    expect(SETTINGS_SECTIONS.find((entry) => entry.id === "groupLock")?.group).toBe("privacy");
  });

  it("opens the bundled application policies from the settings navigation", async () => {
    await render("policies", { anchor: "privacy-policy" });
    // The reader lives in its own dialog; the page keeps only compact Legal rows.
    expect(container.querySelector(".policy-document")).toBeNull();
    expect(container.querySelector('[data-setting-id="policy-language"]')).not.toBeNull();
    expect(container.querySelector('[data-setting-id="privacy-policy"]')).not.toBeNull();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Open: Privacy policy"]')!
        .click(),
    );
    expect(document.querySelectorAll('[role="dialog"] .policy-document')).toHaveLength(1);
    expect(document.body.textContent).toContain("What bycoda collects, and what it does not");
    expect(document.body.textContent).toContain("info@bycoda.codes");
    const contact = document.querySelector<HTMLAnchorElement>(
      'a[href="mailto:info@bycoda.codes"]',
    )!;
    vi.mocked(openUrl).mockResolvedValueOnce(undefined);
    await act(async () => contact.click());
    expect(openUrl).toHaveBeenCalledWith("mailto:info@bycoda.codes");
    vi.mocked(openUrl).mockRejectedValueOnce(new Error("No email app"));
    await act(async () => contact.click());
    // Help also hosts Diagnostics, which can raise its own alert, so look through all of them.
    expect(
      [...document.querySelectorAll('[role="alert"]')].some((alert) =>
        alert.textContent?.includes("Copy info@bycoda.codes"),
      ),
    ).toBe(true);
  });

  it("lists the legal documents as rows and opens the reader dialog on demand", async () => {
    await render("policies");
    expect(document.querySelector('[role="dialog"] .policy-document')).toBeNull();
    expect(container.querySelector(".policy-toolbar")).toBeNull();
    const open = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Open: Terms of use"]',
    )!;
    await act(async () => open.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector(".policy-document")?.getAttribute("aria-label")).toBe(
      "Terms of use",
    );
    expect(dialog.querySelector(".policy-toolbar")).not.toBeNull();
  });

  it("keeps application and developer contacts distinct in About", async () => {
    vi.mocked(openUrl).mockReset().mockResolvedValue(undefined);
    await render("policies");
    const website = productLink("bycoda.codes");
    const contact = productLink("info@bycoda.codes");
    const developerContact = productLink("info@bahadrhllyalcn.com");
    expect(contact.closest(".settings-row")?.textContent).toContain("Contact");
    expect(developerContact.closest(".settings-row")?.textContent).toContain("Developer contact");
    await act(async () => website.click());
    expect(openUrl).toHaveBeenLastCalledWith("https://bycoda.codes");
    await act(async () => contact.click());
    expect(openUrl).toHaveBeenLastCalledWith("mailto:info@bycoda.codes");
    await act(async () => developerContact.click());
    expect(openUrl).toHaveBeenLastCalledWith("mailto:info@bahadrhllyalcn.com");
  });

  it("keeps a General link pending and its recovery local while other links remain usable", async () => {
    let rejectOpen!: (reason: Error) => void;
    const opening = new Promise<void>((_resolve, reject) => {
      rejectOpen = reject;
    });
    vi.mocked(openUrl)
      .mockReset()
      .mockImplementationOnce(() => opening)
      .mockResolvedValue(undefined);
    await render("policies");
    const website = productLink(PRODUCT_IDENTITY.websiteUrl.replace("https://", ""));
    const contact = productLink(PRODUCT_IDENTITY.contactEmail);
    const websiteRow = website.closest(".settings-row")!;
    const contactRow = contact.closest(".settings-row")!;

    await act(async () => {
      website.click();
      website.click();
    });
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(website.getAttribute("aria-disabled")).toBe("true");
    expect(website.getAttribute("aria-busy")).toBe("true");
    expect(contact.disabled).toBe(false);
    await act(async () => contact.click());
    expect(openUrl).toHaveBeenLastCalledWith(`mailto:${PRODUCT_IDENTITY.contactEmail}`);

    await act(async () => rejectOpen(new Error("No browser available")));
    expect(websiteRow.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not open the link. Copy the address and open it manually.",
    );
    expect(contactRow.querySelector('[role="alert"]')).toBeNull();
    expect(website.disabled).toBe(false);

    const retry = Array.from(websiteRow.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "Retry",
    )!;
    retry.focus();
    await act(async () => retry.click());
    expect(openUrl).toHaveBeenLastCalledWith(PRODUCT_IDENTITY.websiteUrl);
    expect(websiteRow.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(website);
  });

  it("retains a failed General link address through clipboard failure and lets copying recover", async () => {
    vi.mocked(openUrl).mockReset().mockRejectedValueOnce(new Error("No email app"));
    const copy = vi
      .spyOn(clipboard, "copyText")
      .mockRejectedValueOnce(new Error("Clipboard unavailable"))
      .mockResolvedValue(undefined);
    await render("policies");
    const contact = productLink(PRODUCT_IDENTITY.contactEmail);
    const row = contact.closest(".settings-row")!;
    await act(async () => contact.click());
    const copyButton = () =>
      row.querySelector<HTMLButtonElement>(
        `[aria-label="Copy: ${PRODUCT_IDENTITY.contactEmail}"]`,
      )!;

    await act(async () => copyButton().click());
    expect(copy).toHaveBeenCalledWith(PRODUCT_IDENTITY.contactEmail);
    expect(row.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not copy. Select the details and copy them manually.",
    );
    expect(row.querySelector('[role="alert"]')?.textContent).toContain(
      PRODUCT_IDENTITY.contactEmail,
    );
    copyButton().focus();
    await act(async () => copyButton().click());
    expect(copy).toHaveBeenCalledTimes(2);
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(row.querySelector('[role="alert"]')).toBeNull();
    expect(row.querySelector('[role="status"]')?.textContent).toBe("Copied");
    expect(document.activeElement).toBe(contact);
  });
  it("opens the new section from the top when the tab changes", async () => {
    await render("appearance");
    const scroller = container.querySelector<HTMLElement>("[data-settings-scroller]")!;
    scroller.scrollTop = 600;
    await render("notifications");
    expect(container.querySelector<HTMLElement>("[data-settings-scroller]")!.scrollTop).toBe(0);
  });
  it("enables the daily digest controls when notifications are turned on", async () => {
    await render("notifications");
    const summary = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Daily summary"]',
    )!;
    expect(summary.disabled).toBe(true);
    const notifications = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Desktop notifications"]',
    )!;
    await act(async () => notifications.click());
    expect(summary.disabled).toBe(false);
    await act(async () => summary.click());
    expect(summary.getAttribute("aria-checked")).toBe("false");
  });
  it("applies visual theme cards and preserves custom palettes", async () => {
    // Depth is a dark-mode row; the default follows the system, which happy-dom reports as light.
    localStorage.setItem("bycoda.colorScheme", "dark");
    applyThemePreference("dark");
    localStorage.setItem("bycoda.themeHue", "123");
    localStorage.setItem("bycoda.themeSaturation", "31");
    await render("appearance");
    expect(container.querySelectorAll('.theme-palette-card[aria-checked="true"]')).toHaveLength(0);
    const ocean = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".theme-palette-card"),
    ).find((button) => button.getAttribute("aria-label") === "Tide")!;
    await act(async () => ocean.click());
    expect(localStorage.getItem("bycoda.themeHue")).toBe("205");
    expect(localStorage.getItem("bycoda.accentColor")).toBe("#65b4db");
    expect(ocean.getAttribute("aria-checked")).toBe("true");
    // The Transcript preview shows a sample step row; no setting itself is a collapsed section.
    expect(
      Array.from(container.querySelectorAll(".appearance-settings details")).filter(
        (node) => !node.closest("[data-transcript-preview]"),
      ),
    ).toHaveLength(0);
    // Tone fields are always visible; no setting sits behind a disclosure.
    expect(container.querySelector('[data-setting-id="hue"]')).not.toBeNull();
    await render("appearance", { anchor: "dark-lightness" });
    expect(container.querySelector('[data-setting-id="dark-lightness"]')).not.toBeNull();
  });

  it("persists typography and restores the appearance defaults", async () => {
    await render("appearance");
    const fontTrigger = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-setting-id="interface-font"] [aria-haspopup="dialog"]',
      )!;
    await act(async () => fontTrigger().click());
    const verdana = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).find((node) => node.textContent?.includes("Verdana"))!;
    await act(async () => verdana.click());
    expect(document.documentElement.style.getPropertyValue("--font-sans")).toBe(
      '"Verdana", sans-serif',
    );
    await render("chat");
    await render("appearance");
    expect(fontTrigger().textContent).toContain("Verdana");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Reset all appearance settings"]')!
        .click(),
    );
    // Page-level restore is confirmed first; the dialog's confirm button runs the reset.
    const confirmReset = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((node) => node.textContent?.trim() === "Restore defaults")!;
    await act(async () => confirmReset.click());
    expect(document.documentElement.style.getPropertyValue("--font-sans")).toBe(
      '"Inter", sans-serif',
    );
    expect(JSON.parse(localStorage.getItem("bycoda.appearancePreferences.v1")!).interfaceFont).toBe(
      "Inter",
    );
  });

  it("exposes every category in a horizontal tab navigation with a linked content panel", async () => {
    await render("general");
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(
      navigationGroups(settingsSectionsByGroup()).flatMap((group) =>
        group.sections.map((section) => section.label),
      ),
    );
    const selected = tabs.find((tab) => tab.getAttribute("aria-selected") === "true")!;
    expect(selected.textContent?.trim()).toBe("General");
    expect(selected.tabIndex).toBe(0);
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toHaveLength(1);
    const panel = container.querySelector('[role="tabpanel"]')!;
    expect(panel.id).toBe(selected.getAttribute("aria-controls"));
    expect(panel.getAttribute("aria-labelledby")).toBe(selected.id);
    expect(
      container.querySelector('.bycoda-settings-navigation [aria-label="Search settings"]'),
    ).not.toBeNull();
    const appearance = tabs.find((tab) => tab.textContent?.trim() === "Appearance")!;
    await act(async () => appearance.click());
    expect(onSelectSection).toHaveBeenCalledWith("appearance");
  });

  it("keeps the tabpanel out of the tab order and moves programmatic focus to the page title", async () => {
    await render("general");
    const panel = container.querySelector<HTMLElement>('[role="tabpanel"]')!;
    expect(panel.hasAttribute("tabindex")).toBe(false);
    const title = container.querySelector<HTMLElement>(".settings-page-title")!;
    expect(title.tabIndex).toBe(-1);
  });

  it("embedded in an overlay: no duplicate titlebar or window controls, and the overlay owns Escape", async () => {
    const onClose = vi.fn();
    const onToggleMaximize = vi.fn();
    await render("worktrees", { embedded: true, onClose, onToggleMaximize });
    expect(container.querySelector(".bycoda-settings-titlebar")).toBeNull();
    expect(container.querySelector('[aria-label="Back to workspace"]')).toBeNull();
    // Every section shares one unified column width: no per-page presentation attribute.
    expect(container.querySelector("[data-settings-presentation]")).toBeNull();
    expect(container.querySelector("[data-settings-full]")).toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).not.toHaveBeenCalled();
    const maximize = container.querySelector<HTMLButtonElement>('button[aria-label="Maximize"]')!;
    await act(async () => maximize.click());
    expect(onToggleMaximize).toHaveBeenCalledOnce();
  });

  // Issue #1248: Escape that cancels an IME candidate must not close Settings.
  it("closes on a plain Escape but not on an IME-composing one", async () => {
    const onClose = vi.fn();
    await render("general", { onClose });
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", ...init }));
      });
    await press({ isComposing: true });
    await press({ keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
    await press({});
    expect(onClose).toHaveBeenCalledOnce();
  });

  // Other features hide on this root attribute instead of a `:root:has()` rule.
  it("marks the document while a settings page is mounted", async () => {
    const root2 = document.documentElement;
    expect(root2.hasAttribute("data-app-settings-open")).toBe(false);
    await render("general");
    expect(root2.hasAttribute("data-app-settings-open")).toBe(true);
    await act(async () => root.render(null));
    expect(root2.hasAttribute("data-app-settings-open")).toBe(false);
  });

  it("restyles instead of remounting when the overlay is maximized", async () => {
    await render("general", { embedded: true, onToggleMaximize: vi.fn() });
    const search = container.querySelector<HTMLElement>(".settings-page-title")!;
    await render("general", { embedded: true, onToggleMaximize: vi.fn(), maximized: true });
    expect(container.querySelector<HTMLElement>(".settings-page-title")).toBe(search);
    expect(
      container.querySelector("[data-app-settings]")?.hasAttribute("data-settings-maximized"),
    ).toBe(true);
    expect(container.querySelector('button[aria-label="Restore size"]')).not.toBeNull();
  });

  it("mounts skills inside the unified settings column without presentation overrides", async () => {
    await render("skills", { embedded: true, onToggleMaximize: vi.fn() });
    expect(container.querySelector("[data-settings-presentation]")).toBeNull();
    expect(container.querySelector("[data-settings-full]")).toBeNull();
    const workspace = container.querySelector('[data-settings-section="skills"]');
    expect(workspace?.classList.contains("bycoda-settings-workspace")).toBe(true);
  });

  it.each(["row", "column"])(
    "navigates %s category tabs with matching arrows and boundary keys",
    async (direction) => {
      const computed = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) =>
        element.getAttribute("role") === "tablist"
          ? ({ flexDirection: direction } as CSSStyleDeclaration)
          : computed(element, pseudo),
      );
      await render("general");
      const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      tabs[0]!.focus();
      const perpendicular = new KeyboardEvent("keydown", {
        key: direction === "row" ? "ArrowDown" : "ArrowRight",
        bubbles: true,
        cancelable: true,
      });
      await act(async () => tabs[0]!.dispatchEvent(perpendicular));
      expect(perpendicular.defaultPrevented).toBe(false);
      expect(onSelectSection).not.toHaveBeenCalled();
      await act(async () =>
        tabs[0]!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: direction === "row" ? "ArrowRight" : "ArrowDown",
            bubbles: true,
          }),
        ),
      );
      expect(onSelectSection).toHaveBeenLastCalledWith("appearance");
      expect(document.activeElement).toBe(tabs[1]);
      await act(async () =>
        tabs[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })),
      );
      expect(onSelectSection).toHaveBeenLastCalledWith("policies");
      expect(document.activeElement).toBe(tabs.at(-1));
      // The page owner follows the selection; Home then moves back from the last category.
      await render("policies");
      await act(async () =>
        tabs.at(-1)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })),
      );
      expect(onSelectSection).toHaveBeenLastCalledWith("general");
      expect(document.activeElement).toBe(tabs[0]);
    },
  );

  it("returns to the workspace from its back button without invoking category changes", async () => {
    const onClose = vi.fn();
    await render("general", { onClose });
    const back = container.querySelector<HTMLButtonElement>('[aria-label="Back to workspace"]')!;
    expect(back.closest('[data-tauri-drag-region="false"]')).not.toBeNull();
    await act(async () => back.click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSelectSection).not.toHaveBeenCalled();
  });

  it("shows the on-by-default sleep setting with Linux lock guidance", async () => {
    await render("general");
    const toggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Prevent sleep while agents work"]',
    )!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.closest(".settings-row")!.querySelector(".settings-reset")).toBeNull();
    // The platform detail lives in the row's tooltip.
    const info = toggle
      .closest(".settings-row")!
      .querySelector<HTMLElement>('[role="img"][aria-label="Sleep behavior"]')!;
    await act(async () => info.focus());
    const help = document.querySelector('[role="tooltip"]')?.textContent;
    expect(help).toContain("Prevent idle sleep during agent work");
    expect(help).not.toContain("battery-powered Modern Standby");
    expect(help).toContain("Screen locking stays available");
    expect(help).not.toContain("choosing Sleep still works");
    await act(async () => info.blur());

    // The duration and screen options are under the Sleep group's Advanced section.
    await act(async () =>
      [
        ...toggle
          .closest("section")!
          .querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]'),
      ]
        .find((button) => button.textContent?.trim() === "Advanced")
        ?.click(),
    );
    const hold = [
      ...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
    ].find((button) =>
      button.closest(".settings-row")?.textContent?.includes("Stay awake after agents finish"),
    )!;
    expect(hold.closest(".settings-row")).not.toBe(toggle.closest(".settings-row"));
    expect(hold.closest(".settings-row")?.textContent).toContain("Stay awake after agents finish");
    expect(hold.disabled).toBe(false);
    expect(loadKeepAwakeEnabled()).toBe(true);

    await act(async () => hold.click());
    const fifteen = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).find((button) => button.textContent?.includes("15 minutes"))!;
    await act(async () => fifteen.click());
    expect(loadKeepAwakeHoldAfter()).toBe("15m");

    const screen = container.querySelector<HTMLButtonElement>('[aria-label="Keep the screen on"]')!;
    expect(screen.getAttribute("aria-checked")).toBe("false");
    expect(screen.disabled).toBe(false);
    await act(async () => screen.click());
    expect(localStorage.getItem("bycoda.keepAwakeScreen")).toBe("1");

    const sleepGroup = Array.from(container.querySelectorAll("section")).find((section) =>
      section.querySelector('[data-setting-id="keep-awake"]'),
    )!;
    expect(sleepGroup.querySelector('[data-setting-id="keep-awake"]')).not.toBeNull();
    expect(sleepGroup.querySelector('[data-setting-id="keep-awake-screen"]')).not.toBeNull();
    expect(sleepGroup.querySelector('[data-setting-id="file-tabs"]')).toBeNull();
  });

  it("mentions the Windows Modern Standby limit only on Windows", async () => {
    platform.isWindows = true;
    await render("general");
    const toggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Prevent sleep while agents work"]',
    )!;
    const info = toggle
      .closest(".settings-row")!
      .querySelector<HTMLElement>('[role="img"][aria-label="Sleep behavior"]')!;
    await act(async () => info.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      "battery-powered Modern Standby",
    );
  });

  it("keeps account emails blurred until clicked and hides them when settings reopen", async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "provider_account_identity") {
        const { provider } = args as { provider: string };
        return { email: `${provider}@example.com`, plan: "Pro" };
      }
      return undefined;
    });
    await render("providers");

    // Account emails load for the selected provider only, so check each provider in turn.
    const revealButtons = () =>
      container.querySelectorAll<HTMLButtonElement>('[aria-label="Reveal email"]');
    const emails = revealButtons();
    expect(emails).toHaveLength(1);
    expect(
      [...emails].every((email) =>
        email.querySelector("span[aria-hidden]")?.className.includes("blur-[5px]"),
      ),
    ).toBe(true);
    expect(container.textContent).toContain("Pro");
    await act(async () => emails[0].click());
    expect(emails[0].getAttribute("aria-label")).toBe("Hide email");
    expect(emails[0].querySelector("span[aria-hidden]")?.className).not.toContain("blur");
    await act(async () => emails[0].click());
    expect(emails[0].getAttribute("aria-label")).toBe("Reveal email");

    await act(async () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Providers"] button'),
      )
        .find((button) => button.getAttribute("aria-label")?.split(", ")[0] === "Codex")!
        .click(),
    );
    const codexEmails = revealButtons();
    expect(codexEmails).toHaveLength(1);
    expect(codexEmails[0].querySelector("span[aria-hidden]")?.className).toContain("blur-[5px]");
    await act(async () => codexEmails[0].click());
    expect(codexEmails[0].getAttribute("aria-label")).toBe("Hide email");

    await render("general");
    await render("providers");
    expect(container.querySelector('[aria-label="Hide email"]')).toBeNull();
    expect(revealButtons()).toHaveLength(1);
  });

  it("keeps usage controls and quotas on their own page and redirects old provider links", async () => {
    setCachedRateLimits("claude", "default", {
      provider: "claude",
      session: { usedPercent: 23, windowMinutes: 300, resetsAt: null },
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      error: null,
      status: "ok",
    });
    await render("providers");
    expect(container.querySelector('[role="meter"]')).toBeNull();
    expect(container.querySelector('[aria-label="Show remaining usage"]')).toBeNull();
    expect(container.querySelector('[data-setting-id="provider-usage"]')).toBeNull();
    await render("providers", { anchor: "show-remaining-usage" });
    // The usage page is a lazy module; its first transform can exceed the 1 s
    // default when the whole suite is loading modules in parallel.
    await vi.waitFor(() => expect(container.querySelector('[role="meter"]')).not.toBeNull(), {
      timeout: 15_000,
    });
    expect(
      container
        .querySelector('[role="meter"][aria-label="Claude Code, Default account, 5-hour, left"]')
        ?.getAttribute("aria-valuenow"),
    ).toBe("77");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Show remaining usage"]')!.click(),
    );
    expect(
      container
        .querySelector('[role="meter"][aria-label="Claude Code, Default account, 5-hour, used"]')
        ?.getAttribute("aria-valuenow"),
    ).toBe("23");
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find((button) => button.textContent === "Projects")!
        .click(),
    );
    expect(container.querySelectorAll('[data-setting-id="provider-usage"]')).toHaveLength(1);
    await render("groupLock");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Mask account emails"]')!.click(),
    );
    await render("providers");
    expect(container.querySelector('[aria-label="Reveal email"]')).toBeNull();
    for (const id of ["show-remaining-usage", "provider-usage"]) {
      expect(SETTINGS_INDEX.find((entry) => entry.id === id)?.section).toBe("usage");
    }
    expect(SETTINGS_INDEX.find((entry) => entry.id === "mask-emails")?.section).toBe("groupLock");
  });

  it("sets separate orange and pink colors for two Claude accounts", async () => {
    saveProviderAccount({
      id: "account-work",
      provider: "claude",
      label: "Work",
    });
    await render("providers");
    const pick = async (label: string, color: string) => {
      await accountAction(label, "Color…");
      await act(async () =>
        document.querySelector<HTMLButtonElement>(`[aria-label="${color}"]`)!.click(),
      );
    };
    await pick("Default account", "Orange");
    await pick("Work", "Pink");
    expect(providerAccounts("claude").find((account) => account.id === "default")?.color).toBe(
      "orange",
    );
    expect(providerAccounts("claude").find((account) => account.id === "account-work")?.color).toBe(
      "pink",
    );
    await render("providers", { anchor: "show-remaining-usage" });
    // The usage page is a lazy module: wait for its account sections.
    await vi.waitFor(
      () => expect(container.querySelectorAll("section.usage-account").length).toBeGreaterThan(0),
      { timeout: 15_000 },
    );
    // The usage page sets colors from each account's color menu and shows the current one checked.
    for (const [label, color] of [
      ["Default account", "Orange"],
      ["Work", "Pink"],
    ]) {
      const section = [...container.querySelectorAll<HTMLElement>("section.usage-account")].find(
        (node) => node.getAttribute("aria-label") === `Claude Code, ${label}`,
      )!;
      await act(async () =>
        section.querySelector<HTMLButtonElement>('[aria-label="Account color"]')!.click(),
      );
      expect(
        document
          .querySelector(
            `[role="menuitemradio"][aria-label="${color}"], [role="menuitemcheckbox"][aria-label="${color}"]`,
          )
          ?.getAttribute("aria-checked"),
      ).toBe("true");
      await act(async () =>
        section.querySelector<HTMLButtonElement>('[aria-label="Account color"]')!.click(),
      );
    }
  });

  it("keeps the background effect under Advanced after the scope when artwork is available", async () => {
    localStorage.setItem("bycoda.chatBackgroundPath", "/app-data/backgrounds/chat-background.png");
    // The effect is an advanced image option; revealing it opens the Image layer and Advanced.
    await render("appearance", { anchor: "new-thread-background-effect" });
    await openAppearanceTab("Background");

    const effect = selectTrigger(container, "Background effect");
    const effectRow = effect.closest(".settings-row")!;
    const scopeRow = container
      .querySelector('[aria-label="Show background on"]')!
      .closest(".settings-row")!;
    expect(scopeRow.compareDocumentPosition(effectRow) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false })),
    );
    await chooseSelect(effect, "Dither");
    expect(localStorage.getItem("bycoda.newThreadBackgroundEffect")).toBe("dither");
    expect(effect.textContent).toBe("Dither");
  });

  it("previews and restores Haze with the existing empty-chat visibility", async () => {
    localStorage.setItem("bycoda.chatBackgroundPath", "/background.png");
    localStorage.setItem("bycoda.chatBackgroundEmptyOpacity", "0.4");
    // The preview waits until the image has decoded; make the test image load.
    const OriginalImage = globalThis.Image;
    class DecodedImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    globalThis.Image = DecodedImage as unknown as typeof Image;
    try {
      await render("appearance", { anchor: "new-thread-background-effect" });
      await openAppearanceTab("Background");

      const effect = selectTrigger(container, "Background effect");
      await chooseSelect(effect, "Haze");

      const preview = container.querySelector<HTMLElement>(
        '.chat-pane-background[data-session-empty="true"] > .gradient-blur-background',
      )!;
      expect(preview).not.toBeNull();
      expect(effect.textContent).toBe("Haze");
      // The preview follows the document's --chat-background-empty-opacity (CSS) instead of carrying its own copy,
      // and choosing Haze leaves the saved empty-chat visibility untouched.
      expect(preview.style.opacity).toBe("");
      expect(localStorage.getItem("bycoda.chatBackgroundEmptyOpacity")).toBe("0.4");
      expect(preview.querySelectorAll("span")).toHaveLength(2);
      expect(localStorage.getItem("bycoda.newThreadBackgroundEffect")).toBe("gradient-blur");

      await render("providers");
      await render("appearance", { anchor: "new-thread-background-effect" });
      expect(selectTrigger(container, "Background effect").textContent).toBe("Haze");
      await vi.waitFor(() =>
        expect(container.querySelector(".gradient-blur-background")).not.toBeNull(),
      );
    } finally {
      globalThis.Image = OriginalImage;
    }
  });

  it("manages named accounts independently for each supported provider", async () => {
    saveProviderAccount({
      id: "account-work",
      provider: "codex",
      label: "Wrk",
    });
    await render("providers");

    expect(container.textContent).toContain("Claude Code");
    expect(container.textContent).toContain("Codex");
    await accountAction("Default account", "Edit account");
    const defaultInput = accountNameInput();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        defaultInput,
        "Primary",
      );
      defaultInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click(),
    );
    expect(providerAccounts("claude")[0]?.label).toBe("Primary");

    await accountAction("Wrk", "Edit account");
    const input = accountNameInput();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Work",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click(),
    );
    expect(providerAccounts("codex")[1]?.label).toBe("Work");

    await accountAction("Work", "Remove account…");
    await act(async () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => button.textContent === "Remove account")!
        .click(),
    );
    expect(host).toHaveBeenCalledWith("account.credentials.remove", {
      provider: "codex",
      accountId: "account-work",
    });
    expect(providerAccounts("codex")).toHaveLength(1);
  });

  it("sets another account as default and removes the shared CLI profile", async () => {
    saveProviderAccount({
      id: "account-work",
      provider: "codex",
      label: "Work",
    });
    await render("providers");
    // The inline star on a non-default account row makes it the default in one click.
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Make default: Work"]')!.click(),
    );
    expect(defaultProviderAccountId("codex")).toBe("account-work");
    const menus = container.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Actions for Default account"]',
    );
    await act(async () => menus[1]!.click());
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="Remove account…"]')!
        .click(),
    );
    await act(async () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => button.textContent === "Remove account")!
        .click(),
    );
    expect(host).toHaveBeenCalledWith("account.credentials.remove", {
      provider: "codex",
      accountId: "default",
    });
    expect(providerAccounts("codex").map((entry) => entry.id)).toEqual(["account-work"]);
    expect(defaultProviderAccountId("codex")).toBe("account-work");
  });

  it("colours accounts, flags duplicate sign-ins and surfaces signed-out profiles", async () => {
    saveProviderAccount({
      id: "account-a",
      provider: "claude",
      label: "Max A",
    });
    saveProviderAccount({
      id: "account-b",
      provider: "claude",
      label: "Max B",
    });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const { accountId } = (args ?? {}) as { accountId?: string };
      return command === "provider_account_identity" && accountId !== "default"
        ? { email: "me@example.com", plan: "Max 20x" }
        : undefined;
    });
    setCachedRateLimits("claude", "account-b", {
      provider: "claude",
      session: null,
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      error: "Claude not signed in",
      // Signed-out detection reads the structured reason, never the error text (#1217).
      reason: "signedOut",
      status: "unavailable",
    });
    await render("providers");

    expect(container.textContent).toContain("Same sign-in as Max A");
    expect(container.textContent?.match(/Same sign-in as/g)).toHaveLength(1);
    // A signed-out profile carries no status label; its recovery is the Sign in action.
    expect(container.querySelector('[aria-label="Sign in to Max B"]')).not.toBeNull();
    // Only the non-default accounts offer the inline star; the default account's row has none.
    expect(container.querySelector('[aria-label="Make default: Max A"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Make default: Max B"]')).not.toBeNull();
    expect(container.querySelectorAll('[aria-label^="Make default:"]')).toHaveLength(2);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Actions for Max A"]')!.click(),
    );
    // Making an account default is the star's job, not an overflow menu item.
    expect(document.querySelector('[role="menuitem"][aria-label="Make default"]')).toBeNull();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="Color…"]')!.click(),
    );
    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[aria-label="Purple"]')!.click(),
    );
    expect(providerAccounts("claude").find((entry) => entry.id === "account-a")?.color).toBe(
      "purple",
    );
  });

  it("locks account actions during removal and recovers from removal errors", async () => {
    let reject!: (error: Error) => void;
    host.mockImplementation(async (command: string) => {
      if (command === "account.credentials.remove") {
        return new Promise((_, fail) => {
          reject = fail;
        });
      }
      return undefined;
    });
    await render("providers");
    const remove = container.querySelector<HTMLButtonElement>(
      '[aria-label="Actions for Default account"]',
    )!;
    await accountAction("Default account", "Remove account…");
    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "Remove account",
    )!;
    await act(async () => {
      confirm.click();
    });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(remove.getAttribute("aria-busy")).toBe("true");
    await act(async () => remove.click());
    expect(
      host.mock.calls.filter(([command]) => command === "account.credentials.remove"),
    ).toHaveLength(1);
    await act(async () => reject(new Error("Dialog unavailable")));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Dialog unavailable");
    expect(remove.disabled).toBe(false);
    expect(providerAccounts("claude")).toHaveLength(1);
  });

  it("validates and stores Codex and OpenCode binary overrides", async () => {
    let failAutoCodex = false;
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "generic_acp_list" ? [] : undefined,
    );
    host.mockImplementation(async (command: string, args?: unknown) => {
      if (command !== "binary.inspect") return undefined;
      const payload = args as { provider: string; binaryPath?: string };
      if (payload.provider === "codex" && failAutoCodex && payload.binaryPath == null) {
        throw new Error("Codex auto-detection failed");
      }
      if (payload.binaryPath === "/bad/codex") {
        return { path: payload.binaryPath, error: "Codex failed to start" };
      }
      return payload.provider === "opencode"
        ? { path: payload.binaryPath ?? "/auto/opencode", version: "opencode 1.18.32" }
        : { path: payload.binaryPath ?? "/auto/codex", version: "codex-cli 0.156.1" };
    });
    await render("providers");
    await selectProvider("Codex");

    const details = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show Codex CLI details"]',
    )!;
    await act(async () => details.click());
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="Open Codex CLI location"]')!.click(),
    );
    expect(invoke).toHaveBeenCalledWith("reveal_path", {
      path: "/auto/codex",
    });

    const save = async (provider: "Codex" | "OpenCode", path: string) => {
      const id = `${provider.toLowerCase()}-binary-path`;
      if (!document.querySelector(`#${id}`)) {
        if (!document.querySelector(`[aria-label="Edit ${provider} CLI path"]`)) {
          await selectProvider(provider);
          await act(async () =>
            container
              .querySelector<HTMLButtonElement>(`[aria-label^="Show ${provider} CLI details"]`)!
              .click(),
          );
        }
        await act(async () =>
          document
            .querySelector<HTMLButtonElement>(`[aria-label="Edit ${provider} CLI path"]`)!
            .click(),
        );
      }
      const input = document.querySelector<HTMLInputElement>(`#${id}`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          path,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.closest("form")!.requestSubmit());
    };

    await save("Codex", "/opt/codex/bin/codex");
    await save("OpenCode", "/opt/opencode/bin/opencode");
    expect(JSON.parse(localStorage.getItem("bycoda.providerBinaryPaths.v1") ?? "{}")).toEqual({
      codex: "/opt/codex/bin/codex",
      opencode: "/opt/opencode/bin/opencode",
    });
    await act(async () => details.click());
    expect(document.body.textContent).toContain("/opt/codex/bin/codex");
    expect(document.body.textContent).toContain("codex-cli 0.156.1");
    expect(document.body.textContent).toContain("Restart required");
    await act(async () => details.click());
    const openCodeDetails = container.querySelector<HTMLButtonElement>(
      '[aria-label^="Show OpenCode CLI details"]',
    )!;
    await act(async () => openCodeDetails.click());
    expect(document.body.textContent).toContain("/opt/opencode/bin/opencode");
    expect(document.body.textContent).toContain("opencode 1.18.32");
    await act(async () => openCodeDetails.click());

    await save("Codex", "/bad/codex");
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(
      "Could not inspect the CLI executable.",
    );
    expect(openErrorDetails(dialog())).toContain("Codex failed to start");
    expect(container.textContent).not.toContain("/opt/codex/bin/codex");
    expect(JSON.parse(localStorage.getItem("bycoda.providerBinaryPaths.v1") ?? "{}").codex).toBe(
      "/opt/codex/bin/codex",
    );
    await act(async () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
        .find((button) => button.textContent === "Cancel")!
        .click(),
    );
    expect(document.querySelector('[aria-label="Retry Codex configured path"]')).not.toBeNull();

    failAutoCodex = true;
    await save("Codex", "");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(
      "Could not inspect the CLI executable.",
    );
    expect(openErrorDetails(dialog())).toContain("Codex auto-detection failed");
    expect(JSON.parse(localStorage.getItem("bycoda.providerBinaryPaths.v1") ?? "{}").codex).toBe(
      "/opt/codex/bin/codex",
    );

    failAutoCodex = false;
    await save("Codex", "");
    expect(
      JSON.parse(localStorage.getItem("bycoda.providerBinaryPaths.v1") ?? "{}").codex,
    ).toBeUndefined();
    await act(async () => details.click());
    // The detected path is the whole state: no "Auto-detected" badge, and no stale override.
    expect(document.body.textContent).toContain("/auto/codex");
    expect(document.body.textContent).not.toContain("/opt/codex/bin/codex");
  });

  it("offers manual auto-detect retry when a CLI is missing", async () => {
    host.mockImplementation(async (command: string) => {
      if (command === "binary.inspect") {
        throw new Error("Codex CLI not found");
      }
      return undefined;
    });
    await render("providers");
    await selectProvider("Codex");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Show Codex CLI details"]')!.click(),
    );
    const retry = document.querySelector<HTMLButtonElement>(
      '[aria-label="Retry Codex auto-detect"]',
    )!;
    expect(retry).not.toBeNull();
    const inspections = () => host.mock.calls.filter(([command]) => command === "binary.inspect");
    const before = inspections().length;
    await act(async () => retry.click());
    expect(inspections().length).toBeGreaterThan(before);
  });

  it("reopens, scrolls to, focuses and highlights the same project on a repeated notification settings request", async () => {
    vi.useFakeTimers();
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    rememberNotificationProjects([
      {
        id: "repository:github.com/work/app",
        name: "work/app",
        detail: "github.com",
        kind: "repository",
        paths: ["/repo"],
      },
    ]);
    const shortcut = {
      anchor: "project-notifications" as const,
      notificationProjectPath: "/repo",
      notificationSettingsRequest: 1,
    };
    await render("notifications", shortcut);
    const project = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Notification categories for repo (github.com)"]',
    )!;
    const card = project.closest("fieldset")!;
    const section = container.querySelector('[data-setting-id="project-notifications"]')!;
    const highlight = () => section.querySelector("[data-highlighted]");
    expect(highlight()).not.toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(card);

    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(highlight()).toBeNull();
    await act(async () => project.click());
    expect(project.getAttribute("aria-expanded")).toBe("false");
    const search = container.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!;
    search.focus();
    expect(document.activeElement).toBe(search);
    scroll.mockClear();

    await render("notifications", { ...shortcut, notificationSettingsRequest: 2 });

    expect.soft(project.getAttribute("aria-expanded")).toBe("true");
    expect.soft(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect.soft(scroll.mock.contexts).toContain(card);
    expect.soft(document.activeElement === card).toBe(true);
    expect.soft(highlight()).not.toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(highlight()).toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(card);
  });

  it("clears the project shortcut highlight after 1.8 seconds while keeping its project open and focused", async () => {
    vi.useFakeTimers();
    rememberNotificationProjects([
      {
        id: "repository:github.com/work/app",
        name: "work/app",
        detail: "github.com",
        kind: "repository",
        paths: ["/repo"],
      },
    ]);
    await render("notifications", {
      anchor: "project-notifications",
      notificationProjectPath: "/repo",
    });
    const section = container.querySelector('[data-setting-id="project-notifications"]')!;
    const project = section.querySelector(
      'button[aria-label="Notification categories for repo (github.com)"]',
    )!;
    expect(section.querySelector("[data-highlighted]")).not.toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(project.closest("fieldset"));

    await act(async () => vi.advanceTimersByTimeAsync(1800));

    expect(section.querySelector("[data-highlighted]")).toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(project.closest("fieldset"));
  });

  it("stops watching the panel for a reveal target that never renders", async () => {
    vi.useFakeTimers();
    const lookup = vi.spyOn(document, "getElementById");
    await render("general", { anchor: "never-rendered-setting" });
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    lookup.mockClear();

    const title = container.querySelector<HTMLElement>(".settings-page-title")!;
    await act(async () => title.parentElement!.append(document.createElement("span")));

    expect(lookup).not.toHaveBeenCalledWith(settingDomId("never-rendered-setting"));
  });

  it("still reveals and focuses a setting that renders shortly after the page opens", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    await render("general", { anchor: "late-rendered-setting" });
    await act(async () => vi.advanceTimersByTimeAsync(1000));

    const late = document.createElement("button");
    late.id = settingDomId("late-rendered-setting");
    await act(async () => {
      container.querySelector<HTMLElement>(".settings-page-title")!.parentElement!.append(late);
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(document.activeElement).toBe(late);
  });

  it("moves focus into a browser control when its Host finishes loading", async () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    await render("tools", { anchor: "browser-downloads" });
    const row = container.querySelector<HTMLElement>("#setting-browser-downloads")!;
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(row);
    const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => {
      toggle.disabled = false;
      toggle.removeAttribute("aria-disabled");
    });
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(toggle);
  });

  it("gives every section a rail group", () => {
    const groups = new Set(SETTINGS_SECTIONS.map((section) => section.group));
    expect([...groups].sort()).toEqual(
      [
        "account",
        "app",
        "conversation",
        "models",
        "workspace",
        "connections",
        "privacy",
        "tools",
        "help",
      ].sort(),
    );
  });

  it.each([
    ["browser", "Browser"],
    ["devices", "Devices"],
    ["logs", "Logs"],
    ["devServers", "Logs"],
  ] as const)("opens retired %s links in the matching tool tab", async (alias, label) => {
    await render(alias);
    const list = container.querySelector('[role="tablist"][aria-label="Conversation tools"]')!;
    expect(
      [...list.querySelectorAll('[role="tab"]')]
        .find((tab) => tab.textContent === label)
        ?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(container.querySelector('[data-settings-section="tools"]')).not.toBeNull();
  });

  it("replays an external tool link after switching its inner tab", async () => {
    await render("tools", { anchor: "browser-viewport", notificationSettingsRequest: 1 });
    const list = () =>
      container.querySelector('[role="tablist"][aria-label="Conversation tools"]')!;
    const tab = (label: string) =>
      [...list().querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (node) => node.textContent === label,
      )!;
    await act(async () => tab("Devices").click());
    expect(tab("Devices").getAttribute("aria-selected")).toBe("true");
    await render("tools", { anchor: "browser-viewport", notificationSettingsRequest: 2 });
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(tab("Browser").getAttribute("aria-selected")).toBe("true");
    const row = container.querySelector('[data-setting-id="browser-viewport"]')!;
    expect(row.contains(document.activeElement) || row === document.activeElement).toBe(true);
  });

  it("indexes each setting once", () => {
    const ids = SETTINGS_INDEX.map((entry) => entry.id);
    expect(ids).toEqual([...new Set(ids)]);
  });

  it("lets files open as normal top-bar tabs", async () => {
    await render("workspace");
    const control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="File tabs"]',
    )!;
    const [besideChat, topBar] = Array.from(
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );

    expect(besideChat?.getAttribute("aria-checked")).toBe("true");
    expect(topBar?.getAttribute("aria-checked")).toBe("false");

    await act(async () => topBar?.click());

    expect(topBar?.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("bycoda.fileTabMode")).toBe("workspace");
  });

  it("offers tab animations as an opt-in", async () => {
    // Tab animations sit under an Advanced section; revealing the setting opens it.
    await render("appearance", { anchor: "tab-animations" });
    const control = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Tab animations"]',
    )!;

    expect(control.getAttribute("aria-checked")).toBe("false");
    await act(async () => control.click());
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("bycoda.tabAnimationsEnabled")).toBe("1");
  });

  it("defaults to the icon rail and lets users hide it", async () => {
    await render("appearance");
    let control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    let [iconRail, hidden] = Array.from(
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );

    expect(iconRail?.getAttribute("aria-checked")).toBe("true");
    expect(hidden?.getAttribute("aria-checked")).toBe("false");

    await act(async () => hidden?.click());

    expect(hidden?.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("bycoda.collapsedProjectRailMode")).toBe("hidden");

    await act(async () => root.unmount());
    root = createRoot(container);
    await render("appearance");

    control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    [iconRail, hidden] = Array.from(control.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(iconRail?.getAttribute("aria-checked")).toBe("false");
    expect(hidden?.getAttribute("aria-checked")).toBe("true");
  });

  it("applies interface scale only when the slider commits, in whole 10% steps", async () => {
    await render("appearance");
    const row = container.querySelector('[data-setting-id="interface-scale"]')!;
    expect(row.querySelector('[aria-haspopup="listbox"]')).toBeNull();
    const thumb = row.querySelector<HTMLElement>('[role="slider"]')!;
    expect(thumb.getAttribute("aria-valuetext")).toBe("100%");
    expect(thumb.getAttribute("aria-valuemin")).toBe("50");
    expect(thumb.getAttribute("aria-valuemax")).toBe("200");

    await act(async () => {
      thumb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });

    expect(localStorage.getItem("bycoda.uiScale")).toBe("1.1");
    expect(row.querySelector('[role="slider"]')!.getAttribute("aria-valuetext")).toBe("110%");
    document.documentElement.style.removeProperty("zoom");
  });

  it("reports collapsed project rail changes to the app shell", async () => {
    const onCollapsedProjectRailModeChange = vi.fn();
    await render("appearance", {
      collapsedProjectRailMode: "compact",
      onCollapsedProjectRailModeChange,
    });
    const control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    const hidden = control.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1];

    await act(async () => hidden?.click());

    expect(onCollapsedProjectRailModeChange).toHaveBeenCalledWith("hidden");
  });

  // The search index is hand-maintained; this is what keeps it honest.
  it.each(
    [...new Set(SETTINGS_INDEX.map((entry) => entry.section))].map((section) => ({ section })),
  )("renders every indexed setting on the $section page", async ({ section }) => {
    if (section === "mcp" || section === "tools") {
      vi.mocked(isTauri).mockReturnValue(true);
      const machine = {
        id: "settings-local",
        localHost: true,
        name: "This computer",
        environmentId: "local",
        endpoint: "http://127.0.0.1:9999",
      };
      vi.mocked(invoke).mockImplementation(async (command, args) => {
        if (command === "remote_machines") return [machine];
        if (command === "local_host_connect") return machine;
        if (command === "mcp_discover") return { connections: [], warnings: [] };
        if (command !== "remote_request" || !args || !("method" in args)) return undefined;
        switch (args.method) {
          case "environment.describe":
            return { environmentId: machine.environmentId, capabilities: ["browser.profiles.v1"] };
          case "browser.profiles.list":
            return { profiles: [], localSignIn: true, agentAccess: true, autoShow: true };
          case "projects.list":
            return [];
          case "mcp.tokens.list":
            return { tokens: [] };
          case "mcp.remote.status":
            return { enabled: false, urls: [] };
          case "mcp.oauth.consents.list":
            return { consents: [] };
        }
      });
    }
    // Depth is indexed but only shown in dark mode; the default follows the (light) test system.
    if (section === "appearance") {
      localStorage.setItem("bycoda.colorScheme", "dark");
      applyThemePreference("dark");
    }
    if (section === "worktrees") {
      vi.mocked(invoke).mockImplementation(async (command) =>
        command === "git_worktrees" ? { worktrees: [], defaultRoot: "/worktrees" } : undefined,
      );
    }
    if (section === "skills") {
      vi.mocked(invoke).mockImplementation(async (command) =>
        command === "home_dir" ? "C:/Users/test" : [],
      );
    }
    if (section === "providers") {
      vi.mocked(invoke).mockImplementation(async (command, args) => {
        if (command === "local_host_connect") return { id: "settings-fixture" };
        if (
          command === "remote_request" &&
          args &&
          "method" in args &&
          args.method === "ollama.status"
        )
          return {
            port: 11434,
            portCustom: false,
            runtime: "missing",
            models: [],
            pull: null,
            opencode: { config: "ready", models: [] },
          };
        return undefined;
      });
    }
    await render(section);
    if (section === "voice") {
      const toggle = container.querySelector<HTMLButtonElement>(
        '[data-setting-id="voice-companion"] [role="switch"]',
      )!;
      if (toggle.getAttribute("aria-checked") !== "true") await act(async () => toggle.click());
    }
    if (section === "skills") {
      await act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>("button")]
          .find((button) => button.getAttribute("aria-label") === "More")!
          .click(),
      );
      await act(async () =>
        [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
          .find((item) => item.textContent?.trim() === "Skill folders")!
          .click(),
      );
    }
    const expected = SETTINGS_INDEX.filter((entry) => entry.section === section).map(
      (entry) => entry.id,
    );
    for (const id of expected) {
      if (!renderedSettingIds().includes(id)) await render(section, { anchor: id });
      if (
        section === "providers" &&
        ["models-chat", "default-provider", "agent-clis", "ollama-port"].includes(id)
      ) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      }
      expect(renderedSettingIds(), id).toContain(id);
    }
  });

  it("shows path details for every Agent CLI", async () => {
    await render("providers");
    // Opening the page does not look up release versions; that waits for a check request.
    expect(host.mock.calls.some(([command]) => command === "update.latestVersion")).toBe(false);
    for (const harness of HARNESSES) {
      // One provider's panels mount at a time (#1021); each trigger appears once selected.
      await selectProvider(HARNESS_TITLE[harness]);
      expect(
        container.querySelector(`[aria-label="Show ${HARNESS_TITLE[harness]} CLI details"]`),
      ).not.toBeNull();
    }
  });

  it("checks CLI versions on request and updates one from settings", async () => {
    let claudeVersion = "2.1.284 (Claude Code)";
    let claudeLatest = "2.1.285";
    let cursorLatest = "2026.09.28-64d2043";
    host.mockImplementation(async (command: string, args?: { provider?: string }) => {
      if (command === "binary.inspect") {
        return {
          path: `/bin/${args?.provider}`,
          version: args?.provider === "claude" ? claudeVersion : "2026.09.28-64d2043",
        };
      }
      if (command === "update.latestVersion") {
        return args?.provider === "claude" ? claudeLatest : cursorLatest;
      }
      if (command === "update.run") {
        claudeVersion = "2.1.285 (Claude Code)";
      }
      return undefined;
    });
    await render("providers");
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find((button) => button.textContent === "Providers")!
        .click(),
    );
    const group = container.querySelector('[data-setting-id="harness-updates"]')!;
    const status = container.querySelector('[data-setting-id="cli-path-claude"]')!;
    // The state is an icon named by its accessible label, not row text.
    const statusIcon = () => status.querySelector('[role="img"]')?.getAttribute("aria-label");
    const updateButton = () =>
      [...status.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Update",
      );
    // The first visit may already have checked (or reuse an earlier check), so Check all is
    // asserted by the version reads it starts.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    host.mockClear();
    const checkButton = Array.from(group.querySelectorAll("button")).find(
      (button) => button.textContent === "Check all",
    )!;
    await act(async () => checkButton.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(host.mock.calls.some(([command]) => command === "binary.inspect")).toBe(true);
    expect(status.textContent).toContain("2.1.284");
    // The Update button says it, so the row shows no second status mark.
    expect(statusIcon()).toBeUndefined();
    expect(updateButton()).toBeDefined();
    expect(group.textContent).toContain("Update available: Claude Code");

    await act(async () => updateButton()!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(host).toHaveBeenCalledWith("update.run", {
      provider: "claude",
      targetVersion: "2.1.285",
    });
    expect(status.textContent).toContain("2.1.285");
    expect(statusIcon()).toBe("Up to date");
    expect(updateButton()).toBeUndefined();

    // Claude Code, updated earlier in this session, falls behind again and
    // still counts for Update all.
    claudeLatest = "2.1.286";
    cursorLatest = "2026.09.29-1234567";
    await act(async () => checkButton.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    host.mockClear();
    const updateAll = Array.from(group.querySelectorAll("button")).find(
      (button) => button.textContent === "Update all (2)",
    )!;
    await act(async () => updateAll.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const updated = host.mock.calls
      .filter(([command]) => command === "update.run")
      .map(([, args]) => (args as { provider: string }).provider);
    expect(updated.sort()).toEqual(["claude", "cursor"]);
  });

  it("returns focus to the CLI trigger when the details popover closes", async () => {
    await render("providers");
    await selectProvider("Codex");
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show Codex CLI details"]',
    )!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    trigger.focus();
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps location failures separate from CLI check failures", async () => {
    host.mockImplementation(async (command: string) =>
      command === "binary.inspect"
        ? { path: "/auto/codex", version: "codex-cli 0.156.1" }
        : undefined,
    );
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "reveal_path") throw new Error("File manager unavailable");
      return undefined;
    });
    await render("providers");
    await selectProvider("Codex");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Show Codex CLI details"]')!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="Open Codex CLI location"]')!.click(),
    );
    expect(document.body.textContent).toContain("Could not open the CLI location.");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('#codex-binary-popover button[aria-label^="Details"]')!
        .click(),
    );
    expect(document.body.querySelector('[aria-label="Error details"]')?.textContent).toContain(
      "File manager unavailable",
    );
  });

  it("only tags rows that search can find", async () => {
    for (const section of SETTINGS_SECTIONS.map((item) => item.id)) {
      if (section === "skills") continue;
      await render(section);
      for (const id of renderedSettingIds()) {
        expect(
          SETTINGS_INDEX.some((entry) => entry.id === id) ||
            currentKeybindings().some(
              (row) =>
                keybindingSettingId(row.command) === id &&
                searchSettings(row.command).some((result) => result.settingId === id),
            ),
          `${section}: ${id}`,
        ).toBe(true);
      }
    }
  });
});

describe("settings search", () => {
  async function type(value: string) {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!;
    if (input.inert) {
      await act(async () =>
        container.querySelector<HTMLButtonElement>('button[aria-label="Search settings"]')!.click(),
      );
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  }

  async function choose(index = 0) {
    await act(async () => options()[index]!.click());
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  }

  function options(): HTMLButtonElement[] {
    return Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Settings search results"] [role="option"]',
      ),
    );
  }

  it("distinguishes the live view switches and places development servers under Logs", async () => {
    await render("tools");
    await type("Live view by default");
    expect(options().map((item) => item.textContent)).toEqual([
      expect.stringContaining("Browser"),
      expect.stringContaining("Devices"),
    ]);
    await type("Development servers");
    await vi.waitFor(() =>
      expect(
        options().find((item) => item.textContent?.includes("Automatic refresh"))?.textContent,
      ).toContain("Logs"),
    );
  });

  it.each([
    ["browser-live-view", "Restore browser defaults?"],
    ["device-auto-live", "Restore device preferences and show hidden device sources?"],
    ["servers-auto-refresh", "Restore defaults for logs and development servers?"],
  ])("confirms the reset scope for %s", async (anchor, message) => {
    await render("tools", { anchor });
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Restore defaults"]')!.click(),
    );
    expect(document.body.textContent).toContain(message);
  });

  it("focuses local help for a permission confirmed unnecessary and never requests access", async () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    vi.mocked(invoke).mockImplementation(async (method) => {
      if (method === "system_permissions_status")
        return {
          version: 1,
          platform: "windows",
          elevated: false,
          signing: "unknown",
          entries: [
            {
              id: "screen-recording",
              state: "not-required",
              canOpenSettings: false,
              canRequest: false,
            },
          ],
        };
      return undefined;
    });
    await render("permissions", { anchor: "permission-screen-recording" });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    const help = container.querySelector(
      '#setting-permission-screen-recording [aria-label="Help"]',
    );
    expect(help).not.toBeNull();
    expect(document.activeElement).toBe(help);
    expect(
      vi.mocked(invoke).mock.calls.some(([method]) => method === "system_permission_request"),
    ).toBe(false);
  });

  it("finds a setting that lives on another page", async () => {
    await render("general");
    await type("coffeehouse");
    expect(options().map((item) => item.textContent)).toEqual(["Agent crew"]);

    await choose();
    expect(onSelectSection).toHaveBeenCalledWith("appearance");
  });

  it("finds and reveals project notifications separately from global notifications", async () => {
    await render("general");
    await type("project notifications");
    expect(options().map((item) => item.textContent)).toEqual(["Project notifications"]);

    await choose();
    expect(onSelectSection).toHaveBeenCalledWith("notifications");
    await render("notifications");
    const section = container.querySelector('[data-setting-id="project-notifications"]');
    expect(section?.querySelector('[aria-label="Project notifications"]')).not.toBeNull();
    expect(section?.querySelector("[data-highlighted]")).not.toBeNull();
  });

  // A page whose name starts with the query beats a setting that merely
  // mentions it; anything weaker loses to the settings themselves.
  it("ranks a page against the settings that mention it, grouped under one page heading each", async () => {
    // Results gather by page in order of first appearance; the rank holds within a page.
    // Page results lead the list; each other setting joins one heading per page, in rank order.
    const grouped = (query: string) => {
      const results = searchSettings(query);
      const isPage = (item: (typeof results)[number]) =>
        !item.settingId || item.label === item.sectionLabel;
      const pages = new Map<string, string[]>();
      for (const item of results.filter((entry) => !isPage(entry)))
        pages.set(item.sectionLabel, [...(pages.get(item.sectionLabel) ?? []), item.label]);
      return [...results.filter(isPage).map((item) => item.label), ...[...pages.values()].flat()];
    };
    const titles = () =>
      options().map((item) => item.querySelector("[data-search-result-title]")!.textContent);
    await render("general");
    await type("archive");
    expect(titles()).toEqual(grouped("archive"));
    expect(titles()[0]).toBe("Archive");

    await type("notification");
    // The previous query's group leaves through an exit animation.
    await vi.waitFor(() => expect(titles()).toEqual(grouped("notification")));
    expect(titles()[0]).toBe("Notifications");
  });

  it("closes the results without touching the page when cleared", async () => {
    await render("general");
    const input = await type("sounds");
    expect(options().length).toBeGreaterThan(0);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Clear settings search"]')!.click();
    });
    expect(options()).toHaveLength(0);
    expect(input.value).toBe("");
    expect(onSelectSection).not.toHaveBeenCalled();
  });

  it("records a custom keybinding from the key cell", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyY",
          key: "y",
          ctrlKey: true,
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(
      localStorage.getItem("bycoda.keybindingOverrides"),
      input.closest("[data-setting-id]")?.textContent ?? "",
    ).toBe('{"App: Search":{"shortcut":"Control+Option+Shift+KeyY"}}');
    expect(input.querySelector("[data-shortcut-display]")?.textContent).toBe("Ctrl+Alt+Shift+Y");
  });

  it("lets Tab leave the recorder and keeps Cmd+Delete recordable", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;

    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Tab",
          key: "Tab",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(container.textContent).not.toContain("Del disables");

    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Delete",
          key: "Delete",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(localStorage.getItem("bycoda.keybindingOverrides")).toBe(
      '{"App: Search":{"shortcut":"Command+Delete"}}',
    );
  });

  it("surfaces a storage failure instead of silently dropping the change", async () => {
    await render("keybindings");
    (
      localStorage as unknown as {
        setItem: (key: string, value: string) => void;
      }
    ).setItem = () => {
      throw new Error("quota exceeded");
    };
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyY",
          key: "y",
          ctrlKey: true,
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(container.textContent).toContain("Could not save shortcut.");
  });

  it("records an Alt shortcut on a keybinding row", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyM",
          key: "m",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(localStorage.getItem("bycoda.keybindingOverrides")).toBe(
      '{"App: Search":{"shortcut":"Option+KeyM"}}',
    );
    expect(input.querySelector("[data-shortcut-display]")?.textContent).toBe("Alt+M");
  });

  it("disables and restores an individual keybinding", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Backspace",
          key: "Backspace",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(localStorage.getItem("bycoda.keybindingOverrides")).toBe(
      '{"App: Search":{"disabled":true}}',
    );
    expect(input.querySelector("[data-shortcut-display]")?.textContent).toBe("Disabled");

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Reset App: Search shortcut"]')!
        .click(),
    );
    expect(localStorage.getItem("bycoda.keybindingOverrides")).toBeNull();
  });

  it("reveals a setting on the current page", async () => {
    await render("notifications");
    await type("sounds");
    await choose();
    expect(onSelectSection).not.toHaveBeenCalled();
    const row = container.querySelector('[data-setting-id="sounds"]')!;
    expect(row.getAttribute("data-revealed")).toBe("true");
  });
});
