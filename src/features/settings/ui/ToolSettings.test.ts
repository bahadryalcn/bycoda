// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LOADING_DELAY_MS } from "../../../shared/hooks/useDelayedVisible";
import { toolPreferences } from "../../host-tools/public/toolPreferences";
import { TOOL_SETTINGS_INDEX, toolSettingsTabForAnchor } from "../model/toolSettingsSections";
import type { HostBykitStatus } from "../model/hostBykitStatus";

const mockBykit = vi.hoisted(() => ({
  isTauri: vi.fn(() => false),
  loadHostBykitStatus: vi.fn<() => Promise<HostBykitStatus | null>>(),
  checkHostBykitUpdate: vi.fn<() => Promise<HostBykitStatus | null>>(),
  installHostBykitUpdate: vi.fn<() => Promise<HostBykitStatus | null>>(),
  saveHostBykitAutoUpdate: vi.fn<(enabled: boolean) => Promise<HostBykitStatus | null>>(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => mockBykit.isTauri(),
}));

const emptyBykitSnapshot = { status: null, checking: false, updating: false };

vi.mock("../model/hostBykitStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/hostBykitStatus")>()),
  loadHostBykitStatus: () => mockBykit.loadHostBykitStatus(),
  checkHostBykitUpdate: () => mockBykit.checkHostBykitUpdate(),
  installHostBykitUpdate: () => mockBykit.installHostBykitUpdate(),
  saveHostBykitAutoUpdate: (enabled: boolean) => mockBykit.saveHostBykitAutoUpdate(enabled),
  getHostBykitSnapshot: () => emptyBykitSnapshot,
  subscribeHostBykit: () => () => {},
}));
import {
  SettingsPageResetRegistry,
  type SettingsPageResetRegistration,
} from "../../../shared/ui/settings";
import {
  ToolSettingsPage,
  BrowserSettingsPage,
  DevicesSettingsPage,
  LogsSettingsPage,
  DevServersSettingsPage,
  BykitSettingsPage,
} from "./ToolSettings";
import { RevealedSetting } from "../../../shared/ui/settings";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  mockBykit.isTauri.mockReturnValue(false);
  mockBykit.loadHostBykitStatus.mockReset();
  mockBykit.checkHostBykitUpdate.mockReset();
  mockBykit.installHostBykitUpdate.mockReset();
  mockBykit.saveHostBykitAutoUpdate.mockReset();
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["browser", BrowserSettingsPage],
  ["devices", DevicesSettingsPage],
  ["logs", LogsSettingsPage],
  ["devServers", DevServersSettingsPage],
  ["bykit", BykitSettingsPage],
] as const)("renders every searchable %s control", async (section, Page) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const conditional = new Set([
      "browser-viewport-width",
      "browser-viewport-height",
      "browser-search-template",
    ]);
    await act(async () => root.render(createElement(Page)));
    for (const entry of TOOL_SETTINGS_INDEX.filter(
      (item) => toolSettingsTabForAnchor(item.id) === section && !conditional.has(item.id),
    )) {
      expect(container.querySelector(`[data-setting-id="${entry.id}"]`), entry.id).not.toBeNull();
    }
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("shows no boilerplate copy under topics or rows and one title per topic", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    for (const Page of [
      BrowserSettingsPage,
      DevicesSettingsPage,
      LogsSettingsPage,
      DevServersSettingsPage,
    ]) {
      await act(async () => root.render(createElement(Page)));
      expect(container.textContent).not.toContain("Defaults apply when opening a new tool view");
      expect(container.textContent).not.toContain("Applies when opening a new browser session.");
      expect(container.textContent).not.toContain("Prefills a new browser view");
    }
    await act(async () => root.render(createElement(DevServersSettingsPage)));
    expect(container.textContent).toContain("Development servers");
    expect(container.textContent).not.toContain("Development Servers");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("persists changes, follows external writers and resets a changed row", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BrowserSettingsPage)));
    const toggle = () =>
      container.querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="Live view by default"]',
      )!;
    await act(async () => toggle().click());
    expect(toolPreferences.browserLiveView.load()).toBe(false);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    const row = container.querySelector('[data-setting-id="browser-live-view"]')!;
    await act(async () =>
      row.querySelector<HTMLButtonElement>('[aria-label="Restore default"]')!.click(),
    );
    expect(toolPreferences.browserLiveView.load()).toBe(true);
    await act(async () => toolPreferences.browserLiveView.save(false));
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("keeps durable value and exposes local feedback when saving fails", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BrowserSettingsPage)));
    vi.spyOn(toolPreferences.browserLiveView, "save").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    const toggle = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Live view by default"]',
    )!;
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(container.querySelector('[data-setting-id="browser-live-view"]')?.textContent).toContain(
      "Could not save tool preferences.",
    );
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("restores only the current page defaults", async () => {
  toolPreferences.logsFollow.save(false);
  toolPreferences.logsGrouped.save(false);
  toolPreferences.serversAutoRefresh.save(false);
  toolPreferences.browserLiveView.save(false);
  let registration: SettingsPageResetRegistration | null = null;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(
          SettingsPageResetRegistry.Provider,
          {
            value: (next) => {
              registration = typeof next === "function" ? next(registration) : next;
            },
          },
          createElement(LogsSettingsPage),
        ),
      ),
    );
    expect(registration).not.toBeNull();
    await act(async () => registration?.run());
    expect(toolPreferences.logsFollow.load()).toBe(true);
    expect(toolPreferences.logsGrouped.load()).toBe(true);
    expect(toolPreferences.serversAutoRefresh.load()).toBe(true);
    expect(toolPreferences.browserLiveView.load()).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it.each(["duckduckgo", "google", "bing", "custom"] as const)(
  "switches %s off in one step without losing the custom template",
  async (engine) => {
    const template = "https://example.com/?q={query}";
    toolPreferences.browserSearchTemplate.save(template);
    toolPreferences.browserSearchEngine.save(engine);
    const { container, dispose } = await renderWithReset(BrowserSettingsPage);
    try {
      const toggle = container.querySelector<HTMLElement>(
        '#setting-browser-search-engine [role="switch"]',
      )!;
      await act(async () => toggle.click());
      expect(toolPreferences.browserSearchEngine.load()).toBe("disabled");
      await act(async () => toggle.click());
      expect(toolPreferences.browserSearchEngine.load()).toBe(engine);
      expect(toolPreferences.browserSearchTemplate.load()).toBe(template);
    } finally {
      dispose();
    }
  },
);

it("restores hidden device sources with Devices and leaves browser defaults alone", async () => {
  toolPreferences.deviceHiddenMachines.save(["pc"]);
  toolPreferences.browserLiveView.save(false);
  const { state, dispose } = await renderWithReset(DevicesSettingsPage);
  try {
    await act(async () => state.registration!.run());
    expect(toolPreferences.deviceHiddenMachines.load()).toEqual([]);
    expect(toolPreferences.browserLiveView.load()).toBe(false);
  } finally {
    dispose();
  }
});

it("saves numeric choices without converting persisted values to strings", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(DevicesSettingsPage)));
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[data-setting-id="device-preview-scale"] [aria-haspopup="listbox"]',
        )!
        .click(),
    );
    const choice = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.textContent?.includes("150%"),
    )!;
    await act(async () => choice.click());
    expect(toolPreferences.devicePreviewScale.load()).toBe(1.5);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("selects revealed topics before rendering and keeps keyboard tabs linked to panels", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (anchor: string | null, request: number) =>
    act(async () =>
      root.render(
        createElement(
          RevealedSetting.Provider,
          { value: anchor },
          createElement(ToolSettingsPage, { revealRequest: request }),
        ),
      ),
    );
  const tab = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (node) => node.textContent === label,
    )!;
  try {
    await render("servers-auto-refresh", 1);
    expect(tab("Logs").getAttribute("aria-selected")).toBe("true");
    await render("device-auto-live", 2);
    expect(tab("Devices").getAttribute("aria-selected")).toBe("true");
    await render("browser-live-view", 3);
    expect(tab("Browser").getAttribute("aria-selected")).toBe("true");
    await render("browser-viewport-width", 2);
    expect(tab("Browser").getAttribute("aria-selected")).toBe("true");
    expect(
      container.querySelector('[data-setting-id="browser-viewport-width"]')?.closest("[hidden]"),
    ).toBeNull();
    expect(toolPreferences.browserViewport.load()).toBe("fit");
    await act(async () =>
      tab("Browser").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      ),
    );
    expect(tab("Devices").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("Devices"));
    expect(
      container
        .querySelector(`#${tab("Devices").getAttribute("aria-controls")}`)
        ?.hasAttribute("hidden"),
    ).toBe(false);
    await render("browser-search-template", 3);
    expect(
      container.querySelector('[data-setting-id="browser-search-template"]')?.closest("[hidden]"),
    ).toBeNull();
    expect(toolPreferences.browserSearchEngine.load()).toBe("disabled");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("preserves invalid drafts across tabs and external saves, then clears only the reset topic", async () => {
  let registration: SettingsPageResetRegistration | null = null;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const tab = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (node) => node.textContent === label,
    )!;
  const input = () =>
    container.querySelector<HTMLInputElement>('[data-setting-id="browser-home-url"] input')!;
  const editInvalid = () =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input(),
        "invalid draft",
      );
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  try {
    await act(async () =>
      root.render(
        createElement(
          SettingsPageResetRegistry.Provider,
          {
            value: (next) => {
              registration = typeof next === "function" ? next(registration) : next;
            },
          },
          createElement(ToolSettingsPage),
        ),
      ),
    );
    await editInvalid();
    await act(async () =>
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(toolPreferences.browserHomeUrl.load()).toBe("http://localhost:3000");
    expect(container.textContent).toContain("Enter an HTTP or HTTPS address without credentials.");
    await act(async () => tab("Logs").click());
    await act(async () => toolPreferences.browserHomeUrl.save("https://example.com"));
    toolPreferences.logsFollow.save(false);
    await act(async () => registration?.run());
    expect(toolPreferences.logsFollow.load()).toBe(true);
    expect(toolPreferences.browserHomeUrl.load()).toBe("https://example.com");
    await act(async () => tab("Browser").click());
    expect(input().value).toBe("invalid draft");
    await act(async () => registration?.run());
    expect(input().value).toBe("http://localhost:3000");
    await editInvalid();
    await act(async () => registration?.run());
    expect(input().value).toBe("http://localhost:3000");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

async function renderWithReset(Page: typeof LogsSettingsPage) {
  const state: { registration: SettingsPageResetRegistration | null } = { registration: null };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        SettingsPageResetRegistry.Provider,
        {
          value: (next) => {
            state.registration = typeof next === "function" ? next(state.registration) : next;
          },
        },
        createElement(Page),
      ),
    ),
  );
  return {
    state,
    container,
    dispose: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function blockWrites(blocked: (key: string, value: string) => boolean) {
  const write = localStorage.setItem.bind(localStorage);
  return vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (blocked(key, value)) throw new Error("quota");
    write(key, value);
  });
}

it("reports a failed reset as unchanged and keeps every earlier value", async () => {
  toolPreferences.logsFollow.save(false);
  toolPreferences.logsGrouped.save(false);
  const { state, container, dispose } = await renderWithReset(LogsSettingsPage);
  const blocked = blockWrites(
    (key, value) => key === toolPreferences.logsGrouped.key && value === "true",
  );
  try {
    await act(async () => state.registration?.run());
    expect(toolPreferences.logsFollow.load()).toBe(false);
    expect(toolPreferences.logsGrouped.load()).toBe(false);
    expect(container.textContent).toContain("Could not save tool preferences.");
    expect(container.textContent).not.toContain("Some settings could not be reset");
    blocked.mockRestore();
    await act(async () => state.registration?.run());
    expect(toolPreferences.logsFollow.load()).toBe(true);
    expect(toolPreferences.logsGrouped.load()).toBe(true);
    expect(container.textContent).not.toContain("Could not save tool preferences.");
  } finally {
    blocked.mockRestore();
    dispose();
  }
});

it("reports a partially restored reset and offers a retry", async () => {
  toolPreferences.logsFollow.save(false);
  toolPreferences.logsGrouped.save(false);
  const { state, container, dispose } = await renderWithReset(LogsSettingsPage);
  const blocked = blockWrites(
    (key, value) =>
      (key === toolPreferences.logsGrouped.key && value === "true") ||
      (key === toolPreferences.logsFollow.key && value === "false"),
  );
  try {
    await act(async () => state.registration?.run());
    expect(container.textContent).toContain(
      "Some settings could not be reset. Retry to finish restoring defaults.",
    );
    blocked.mockRestore();
    await act(async () => state.registration?.run());
    expect(toolPreferences.logsFollow.load()).toBe(true);
    expect(toolPreferences.logsGrouped.load()).toBe(true);
    expect(container.textContent).not.toContain("Some settings could not be reset");
  } finally {
    blocked.mockRestore();
    dispose();
  }
});

it("keeps an unsaved draft when the reset fails", async () => {
  toolPreferences.browserLiveView.save(false);
  const { state, container, dispose } = await renderWithReset(BrowserSettingsPage);
  const input = () =>
    container.querySelector<HTMLInputElement>('[data-setting-id="browser-home-url"] input')!;
  const blocked = blockWrites(
    (key, value) => key === toolPreferences.browserLiveView.key && value === "true",
  );
  try {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input(),
        "http://draft.example",
      );
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => state.registration?.run());
    expect(input().value).toBe("http://draft.example");
    expect(toolPreferences.browserLiveView.load()).toBe(false);
    expect(toolPreferences.browserHomeUrl.load()).toBe("http://localhost:3000");
  } finally {
    blocked.mockRestore();
    dispose();
  }
});

it("keeps bykit readiness unknown without querying the Host outside Tauri", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BykitSettingsPage)));
    expect(container.textContent).toContain("All projects, Changes save automatically");
    const row = container.querySelector('[data-setting-id="bykit-status"]')!;
    expect(row.textContent).toContain("bycoda bykit status");
    expect(row.textContent).toContain("Unknown");
    expect(row.textContent).toContain("Host bykit status is only available in the desktop app.");
    expect(row.querySelector('[data-status="queued"]')).not.toBeNull();
    const autoRow = container.querySelector('[data-setting-id="bykit-auto-update"]')!;
    expect(autoRow.getAttribute("data-disabled")).toBe("true");
    expect(autoRow.textContent).toContain(
      "Host bykit status is only available in the desktop app.",
    );
    expect(mockBykit.loadHostBykitStatus).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("shows checking then verified ready status, profile, source and missing tools on Tauri", async () => {
  mockBykit.isTauri.mockReturnValue(true);
  let resolveStatus!: (value: HostBykitStatus | null) => void;
  mockBykit.loadHostBykitStatus.mockReturnValue(
    new Promise((resolve) => {
      resolveStatus = resolve;
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BykitSettingsPage)));
    const row = () => container.querySelector('[data-setting-id="bykit-status"]')!;
    expect(row().textContent).toContain("Checking");
    expect(row().querySelector('[data-status="running"]')).not.toBeNull();

    await act(async () => {
      resolveStatus({
        available: true,
        enabled: true,
        source: "bundled",
        version: "0.2.5",
        platform: "windows",
        missingTools: ["rg", "jq"],
      });
    });

    expect(row().querySelector('[data-status="done"]')?.textContent).toContain("Ready v0.2.5");
    expect(row().textContent).toContain("Windows profile (Bundled), covers missing rg, jq");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("renders ready without version, unavailable, older Host null, and error states on Tauri", async () => {
  mockBykit.isTauri.mockReturnValue(true);
  const renderPage = async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(createElement(BykitSettingsPage)));
    return {
      row: container.querySelector('[data-setting-id="bykit-status"]')!,
      dispose: () => {
        act(() => root.unmount());
        container.remove();
      },
    };
  };

  mockBykit.loadHostBykitStatus.mockResolvedValueOnce({
    available: true,
    enabled: false,
    source: "path",
    version: null,
    platform: "macos",
    missingTools: [],
  });
  const readyNoVersion = await renderPage();
  try {
    expect(readyNoVersion.row.querySelector('[data-status="done"]')?.textContent).toBe("Ready");
    expect(readyNoVersion.row.textContent).toContain("macOS profile (PATH)");
    expect(readyNoVersion.row.textContent).not.toContain("covers missing");
  } finally {
    readyNoVersion.dispose();
  }

  mockBykit.loadHostBykitStatus.mockResolvedValueOnce({
    available: false,
    enabled: true,
    source: "none",
    version: null,
    platform: "linux",
    missingTools: ["rg", "jq", "sqlite3"],
  });
  const unavailable = await renderPage();
  try {
    expect(unavailable.row.querySelector('[data-status="warning"]')?.textContent).toBe(
      "Unavailable",
    );
    expect(unavailable.row.textContent).toContain(
      "No bundled or PATH bykit binary was found on this computer.",
    );
  } finally {
    unavailable.dispose();
  }

  mockBykit.loadHostBykitStatus.mockResolvedValueOnce(null);
  const olderHost = await renderPage();
  try {
    expect(olderHost.row.querySelector('[data-status="queued"]')?.textContent).toBe("Unknown");
    expect(olderHost.row.textContent).toContain("This Host does not report bykit status yet.");
    const autoRow = olderHost.row.parentElement!.querySelector(
      '[data-setting-id="bykit-auto-update"]',
    )!;
    expect(autoRow.getAttribute("data-disabled")).toBe("true");
    expect(autoRow.textContent).toContain(
      "This Host does not support automatic bykit updates yet.",
    );
  } finally {
    olderHost.dispose();
  }

  mockBykit.loadHostBykitStatus.mockRejectedValueOnce(new Error("Host unreachable"));
  const failed = await renderPage();
  try {
    expect(failed.row.querySelector('[data-status="warning"]')?.textContent).toBe("Unknown");
    expect(failed.row.textContent).toContain("Could not read Host bykit status.");
    const autoRow = failed.row.parentElement!.querySelector(
      '[data-setting-id="bykit-auto-update"]',
    )!;
    expect(autoRow.getAttribute("data-disabled")).toBe("true");
    expect(autoRow.textContent).toContain(
      "Retry Host bykit status above to change automatic updates.",
    );
    expect(autoRow.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);

    // Retry reads status without remounting and recovers management controls without running updates.
    mockBykit.loadHostBykitStatus.mockResolvedValueOnce({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.7",
      platform: "windows",
      missingTools: [],
      latestVersion: null,
      updateAvailable: false,
      autoUpdate: true,
      checking: false,
      updating: false,
      updateError: null,
      checkedAt: null,
    });
    const retryButton = [...failed.row.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    )!;
    expect(retryButton).toBeTruthy();
    await act(async () => {
      retryButton.click();
    });
    expect(mockBykit.loadHostBykitStatus).toHaveBeenCalledTimes(5);
    expect(mockBykit.checkHostBykitUpdate).not.toHaveBeenCalled();
    expect(mockBykit.installHostBykitUpdate).not.toHaveBeenCalled();
    expect(failed.row.querySelector('[data-status="done"]')?.textContent).toBe("Ready v0.4.7");
    expect(failed.row.querySelector('button[aria-label="Check for updates"]')).not.toBeNull();
    expect(autoRow.getAttribute("data-disabled")).toBeNull();
    expect(autoRow.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(false);
  } finally {
    failed.dispose();
  }
});

it("supports checking for updates, installing an update, and toggling auto-update with visible feedback", async () => {
  mockBykit.isTauri.mockReturnValue(true);
  mockBykit.loadHostBykitStatus.mockResolvedValueOnce({
    available: true,
    enabled: true,
    source: "managed",
    version: "0.4.6",
    platform: "windows",
    missingTools: ["jq"],
    latestVersion: null,
    updateAvailable: false,
    autoUpdate: true,
    checking: false,
    updating: false,
    updateError: null,
    checkedAt: null,
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BykitSettingsPage)));
    const statusRow = () => container.querySelector('[data-setting-id="bykit-status"]')!;
    const autoRow = () => container.querySelector('[data-setting-id="bykit-auto-update"]')!;
    const buttonByText = (label: string) =>
      [...statusRow().querySelectorAll<HTMLButtonElement>("button")].find(
        (button) =>
          button.textContent?.trim() === label || button.getAttribute("aria-label") === label,
      );
    const autoToggle = () =>
      autoRow().querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="Automatically update bykit"]',
      )!;

    expect(statusRow().querySelector('[data-status="done"]')?.textContent).toContain(
      "Ready v0.4.6",
    );
    expect(autoToggle().getAttribute("aria-checked")).toBe("true");
    expect(autoToggle().disabled).toBe(false);

    // Turning off auto-update saves false to the Host.
    mockBykit.saveHostBykitAutoUpdate.mockResolvedValueOnce({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.6",
      platform: "windows",
      missingTools: ["jq"],
      latestVersion: null,
      updateAvailable: false,
      autoUpdate: false,
      checking: false,
      updating: false,
      updateError: null,
      checkedAt: null,
    });
    await act(async () => autoToggle().click());
    expect(mockBykit.saveHostBykitAutoUpdate).toHaveBeenCalledWith(false);
    expect(autoToggle().getAttribute("aria-checked")).toBe("false");

    // Manual update check finds v0.4.9 and surfaces a single concise badge + Update button without repeating the version.
    mockBykit.checkHostBykitUpdate.mockResolvedValueOnce({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.6",
      platform: "windows",
      missingTools: ["jq"],
      latestVersion: "0.4.9",
      updateAvailable: true,
      autoUpdate: false,
      checking: false,
      updating: false,
      updateError: null,
      checkedAt: 1_700_000_000_000,
    });
    await act(async () => buttonByText("Check for updates")!.click());
    expect(mockBykit.checkHostBykitUpdate).toHaveBeenCalledTimes(1);
    expect(statusRow().querySelector('[data-status="warning"]')?.textContent).toBe(
      "v0.4.6 → v0.4.9",
    );
    expect(statusRow().textContent).not.toContain("Automatic updates are off");
    expect((statusRow().textContent ?? "").match(/0\.4\.9/g)).toHaveLength(1);
    expect(buttonByText("Update")).toBeDefined();
    // Row action matches sibling Settings actions: compact secondary, not the page's filled primary.
    expect(buttonByText("Update")!.dataset.buttonVariant).toBe("secondary");
    expect(buttonByText("Update")!.dataset.buttonSize).toBe("sm");

    // A failed install shows error feedback with a retry action.
    mockBykit.installHostBykitUpdate.mockRejectedValueOnce(new Error("checksum mismatch"));
    await act(async () => buttonByText("Update")!.click());
    expect(statusRow().textContent).toContain("Could not update bykit.");

    // Retrying install succeeds and updates the badge + success message.
    mockBykit.installHostBykitUpdate.mockResolvedValueOnce({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.9",
      platform: "windows",
      missingTools: ["jq"],
      latestVersion: "0.4.9",
      updateAvailable: false,
      autoUpdate: false,
      checking: false,
      updating: false,
      updateError: null,
      checkedAt: 1_700_000_005_000,
    });
    await act(async () => buttonByText("Try again")!.click());
    expect(mockBykit.installHostBykitUpdate).toHaveBeenCalledTimes(2);
    expect(statusRow().querySelector('[data-status="done"]')?.textContent).toBe("Ready v0.4.9");
    expect(statusRow().textContent).toContain("Updated bykit to v0.4.9.");
    expect(buttonByText("Update")).toBeUndefined();

    // Checking when already current shows "Up to date".
    mockBykit.checkHostBykitUpdate.mockResolvedValueOnce({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.9",
      platform: "windows",
      missingTools: ["jq"],
      latestVersion: "0.4.9",
      updateAvailable: false,
      autoUpdate: false,
      checking: false,
      updating: false,
      updateError: null,
      checkedAt: 1_700_000_010_000,
    });
    await act(async () => buttonByText("Check for updates")!.click());
    expect(statusRow().textContent).toContain("Up to date");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("keeps updating and checking progress inside the active button instead of duplicating a running badge", async () => {
  mockBykit.isTauri.mockReturnValue(true);
  mockBykit.loadHostBykitStatus.mockResolvedValueOnce({
    available: true,
    enabled: true,
    source: "managed",
    version: "0.4.6",
    platform: "windows",
    missingTools: ["rg", "jq"],
    latestVersion: "0.4.9",
    updateAvailable: true,
    autoUpdate: false,
    checking: false,
    updating: false,
    updateError: null,
    checkedAt: 1_700_000_000_000,
  });

  let resolveInstall!: (value: HostBykitStatus | null) => void;
  mockBykit.installHostBykitUpdate.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveInstall = resolve;
    }),
  );
  let resolveCheck!: (value: HostBykitStatus | null) => void;
  mockBykit.checkHostBykitUpdate.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveCheck = resolve;
    }),
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BykitSettingsPage)));
    const statusRow = () => container.querySelector('[data-setting-id="bykit-status"]')!;
    const buttonByText = (label: string) =>
      [...statusRow().querySelectorAll<HTMLButtonElement>("button")].find(
        (button) =>
          button.textContent?.trim() === label || button.getAttribute("aria-label") === label,
      );

    // Clicking Update shows progress on the Update button only, with no sibling Updating… badge.
    await act(async () => buttonByText("Update")!.click());
    expect(statusRow().querySelector('[data-status="running"]')).toBeNull();
    expect(statusRow().querySelector('button[aria-busy="true"]')?.textContent).toContain(
      "Updating…",
    );

    await act(async () => {
      resolveInstall({
        available: true,
        enabled: true,
        source: "managed",
        version: "0.4.9",
        platform: "windows",
        missingTools: ["rg", "jq"],
        latestVersion: "0.4.9",
        updateAvailable: false,
        autoUpdate: false,
        checking: false,
        updating: false,
        updateError: null,
        checkedAt: 1_700_000_005_000,
      });
    });

    // Clicking Check for updates shows progress on the Check button only, with no sibling Checking badge.
    await act(async () => buttonByText("Check for updates")!.click());
    expect(statusRow().querySelector('[data-status="running"]')).toBeNull();
    expect(statusRow().querySelector('button[aria-busy="true"]')).not.toBeNull();

    await act(async () => {
      resolveCheck({
        available: true,
        enabled: true,
        source: "managed",
        version: "0.4.9",
        platform: "windows",
        missingTools: ["rg", "jq"],
        latestVersion: "0.4.9",
        updateAvailable: false,
        autoUpdate: false,
        checking: false,
        updating: false,
        updateError: null,
        checkedAt: 1_700_000_010_000,
      });
    });
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("retains the Updating… badge when the Host updates in the background without an Update button", async () => {
  mockBykit.isTauri.mockReturnValue(true);
  mockBykit.loadHostBykitStatus.mockResolvedValueOnce({
    available: true,
    enabled: true,
    source: "managed",
    version: "0.4.6",
    platform: "windows",
    missingTools: ["rg", "jq"],
    latestVersion: null,
    updateAvailable: false,
    autoUpdate: true,
    checking: false,
    updating: true,
    updateError: null,
    checkedAt: 1_700_000_000_000,
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BykitSettingsPage)));
    const statusRow = container.querySelector('[data-setting-id="bykit-status"]')!;
    expect(statusRow.querySelector('[data-status="running"]')?.textContent).toContain("Updating…");
    expect(statusRow.querySelector('button[aria-busy="true"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("renders Saving… inline beside the bykit auto-update toggle without a feedback row", async () => {
  mockBykit.isTauri.mockReturnValue(true);
  const initialStatus: HostBykitStatus = {
    available: true,
    enabled: true,
    source: "managed",
    version: "0.4.9",
    platform: "windows",
    missingTools: [],
    latestVersion: null,
    updateAvailable: false,
    autoUpdate: true,
    checking: false,
    updating: false,
    updateError: null,
    checkedAt: 1_700_000_000_000,
  };
  mockBykit.loadHostBykitStatus.mockResolvedValueOnce(initialStatus);
  let resolveSave!: (value: HostBykitStatus | null) => void;
  mockBykit.saveHostBykitAutoUpdate.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveSave = resolve;
    }),
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BykitSettingsPage)));
    vi.useFakeTimers();
    const row = container.querySelector('[data-setting-id="bykit-auto-update"]')!;
    const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => toggle.click());
    await act(async () => {
      vi.advanceTimersByTime(LOADING_DELAY_MS);
    });
    const status = row.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Saving…");
    expect(row.querySelector(".settings-feedback")).toBeNull();
    await act(async () => {
      resolveSave({ ...initialStatus, autoUpdate: false });
    });
    expect(row.querySelector('[role="status"]')).toBeNull();
  } finally {
    vi.useRealTimers();
    act(() => root.unmount());
    container.remove();
  }
});

it.each([
  ["install", "Could not update bykit.", "install"],
  ["check", "Could not check for bykit updates.", "check"],
  // An older Host does not say what failed.
  [undefined, "bykit update failed", "check"],
] as const)(
  "titles and retries a Host bykit %s error by what failed",
  async (operation, title, retried) => {
    mockBykit.isTauri.mockReturnValue(true);
    mockBykit.installHostBykitUpdate.mockReset().mockResolvedValue(null);
    mockBykit.checkHostBykitUpdate.mockReset().mockResolvedValue(null);
    mockBykit.loadHostBykitStatus.mockResolvedValueOnce({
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
      updateError: "checksum mismatch",
      ...(operation ? { updateErrorOperation: operation } : {}),
      checkedAt: 1_700_000_000_000,
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(createElement(BykitSettingsPage)));
      const statusRow = container.querySelector('[data-setting-id="bykit-status"]')!;
      expect(statusRow.textContent).toContain(title);
      expect(statusRow.textContent).toContain(
        "The downloaded file failed verification. Try again.",
      );
      expect(statusRow.textContent).not.toContain("checksum mismatch");
      const retry = [...statusRow.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Try again",
      )!;
      await act(async () => retry.click());
      expect(mockBykit.installHostBykitUpdate).toHaveBeenCalledTimes(retried === "install" ? 1 : 0);
      expect(mockBykit.checkHostBykitUpdate).toHaveBeenCalledTimes(retried === "check" ? 1 : 0);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  },
);

it("does not infer rate limiting from a generic HTTP 403 on older Hosts", async () => {
  mockBykit.isTauri.mockReturnValue(true);
  mockBykit.loadHostBykitStatus.mockResolvedValueOnce({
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
    updateError: "bykit latest release check failed: HTTP 403",
    updateErrorOperation: "check",
    checkedAt: 1_700_000_000_000,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BykitSettingsPage)));
    const statusRow = container.querySelector('[data-setting-id="bykit-status"]')!;
    expect(statusRow.textContent).toContain("Could not download the release from GitHub.");
    expect(statusRow.textContent).not.toContain("rate-limited");
    expect(statusRow.textContent).not.toContain("HTTP 403");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("uses the Host status cause after a rejected bykit install RPC (rate-limited HTTP 403) and falls back on older Hosts", async () => {
  mockBykit.isTauri.mockReturnValue(true);
  mockBykit.installHostBykitUpdate
    .mockReset()
    .mockRejectedValueOnce(new Error("bykit latest release check failed: HTTP 403"))
    .mockRejectedValueOnce(new Error("bykit v0.4.9 checksum mismatch for bykit.zip"));
  const baseStatus: HostBykitStatus = {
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
    checkedAt: 1_700_000_000_000,
  };
  mockBykit.loadHostBykitStatus
    .mockResolvedValueOnce(baseStatus)
    .mockResolvedValueOnce({
      ...baseStatus,
      updateError: "bykit latest release check failed: HTTP 403",
      updateErrorOperation: "install",
      updateErrorCause: "rate_limit",
    })
    .mockResolvedValueOnce(null);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BykitSettingsPage)));
    const statusRow = () => container.querySelector('[data-setting-id="bykit-status"]')!;
    const updateBtn = [...statusRow().querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Update",
    )!;
    await act(async () => updateBtn.click());
    expect(statusRow().textContent).toContain(
      "GitHub rate-limited the request. Wait a few minutes and try again.",
    );
    expect(statusRow().textContent).not.toContain("HTTP 403");

    // Retry on an older Host without structured status still infers checksum guidance from the error text.
    const retryBtn = [...statusRow().querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    )!;
    await act(async () => retryBtn.click());
    expect(statusRow().textContent).toContain(
      "The downloaded file failed verification. Try again.",
    );
    expect(statusRow().textContent).not.toContain("checksum mismatch");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
