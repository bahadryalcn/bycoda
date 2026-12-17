// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getHarnessUpdateSnapshot } from "../model/harnessUpdateActions";
import { HarnessUpdateNotice } from "./HarnessUpdateNotice";
import { updateHarnessCli } from "../../../integrations/harness/core/child";

let claimed = false;
const bykitMock = vi.hoisted(() => ({
  isTauri: vi.fn(() => false),
  loadHostBykitStatus: vi.fn(),
  checkHostBykitUpdate: vi.fn(),
  installHostBykitUpdate: vi.fn(),
  snapshot: { status: null, checking: false, updating: false } as {
    status: unknown;
    checking: boolean;
    updating: boolean;
  },
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => bykitMock.isTauri(),
}));
vi.mock("../../settings/public/hostBykitStatus", () => ({
  loadHostBykitStatus: () => bykitMock.loadHostBykitStatus(),
  checkHostBykitUpdate: () => bykitMock.checkHostBykitUpdate(),
  installHostBykitUpdate: () => bykitMock.installHostBykitUpdate(),
  getHostBykitSnapshot: () => bykitMock.snapshot,
  subscribeHostBykit: () => () => {},
}));
vi.mock("../../../platform/tauri/hostCommand", () => ({
  hostCommand: vi.fn(async (command: string, args?: { provider: string }) => {
    if (command === "update.claimLaunchCheck") {
      const first = !claimed;
      claimed = true;
      return first;
    }
    if (command === "update.latestVersion")
      return args?.provider === "opencode" ? "2.0.26" : "2.1.285";
    throw new Error(`unexpected ${command}`);
  }),
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  probeHarnessAvailability: vi.fn(async () => undefined),
  isHarnessAvailable: (id: string) => ["claude", "codex", "opencode"].includes(id),
}));
let installed = "2.1.284 (Claude Code)";
let openCodeInstalled = "opencode v2.0.18";
vi.mock("../../../integrations/harness/core/child", () => ({
  inspectHarnessBinary: vi.fn(async (provider: string) => ({
    path: `/bin/${provider}`,
    version: provider === "opencode" ? openCodeInstalled : installed,
  })),
  updateHarnessCli: vi.fn(async (provider: string) => {
    if (provider === "opencode") openCodeInstalled = "opencode v2.0.26";
    else installed = "2.1.285 (Claude Code)";
  }),
}));
const catalogModels: unknown[] = [];
vi.mock("../../sessions/model/models", () => ({
  isPickerProviderVisible: (id: string) => id !== "codex",
  catalogModelsFor: () => catalogModels,
  hasLiveCatalog: () => false,
}));
const refreshHarnessCatalogs = vi.fn(async () => new Set<string>());
// The card refreshes through the strict variant; the other-window listener uses the logging one.
vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogs: (...args: unknown[]) => refreshHarnessCatalogs(...(args as [])),
  refreshHarnessCatalogsStrict: (...args: unknown[]) => refreshHarnessCatalogs(...(args as [])),
}));
const eventListeners = new Set<(event: { payload: unknown }) => void>();
const emit = vi.fn(async (_event: string, payload: unknown) => {
  eventListeners.forEach((listener) => listener({ payload }));
});
vi.mock("@tauri-apps/api/event", () => ({
  emit: (event: string, payload: unknown) => emit(event, payload),
  listen: vi.fn(async (_event: string, listener: (event: { payload: unknown }) => void) => {
    eventListeners.add(listener);
    return () => {
      eventListeners.delete(listener);
    };
  }),
}));
vi.mock("../../sessions/ui/HarnessIcon", () => ({ HarnessIcon: () => null }));

describe("HarnessUpdateNotice", () => {
  beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("survives a StrictMode remount and updates from the card", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(StrictMode, null, createElement(HarnessUpdateNotice)));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const notice = document.body.querySelector('[aria-label="Harness updates"]');
    expect(notice?.textContent).toContain("Claude Code");
    expect(notice?.textContent).toContain("2.1.284 → 2.1.285");
    expect(notice?.textContent).toContain("OpenCode");
    expect(notice?.textContent).toContain("2.0.18 → 2.0.26");
    const bulkUpdate = Array.from(notice!.querySelectorAll("button")).find(
      (button) => button.textContent === "Update all",
    )!;
    const lastRow = notice!.querySelector("article:last-of-type")!;
    expect(
      lastRow.compareDocumentPosition(bulkUpdate) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Hidden from the picker, so left out of the toast but kept for Settings.
    expect(notice?.textContent).not.toContain("Codex");
    expect(getHarnessUpdateSnapshot().checks?.map((check) => check.harness)).toEqual([
      "claude",
      "codex",
      "opencode",
    ]);

    const update = Array.from(notice!.querySelectorAll("button")).find(
      (button) => button.textContent === "Update",
    )!;
    await act(async () => {
      update.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(notice?.textContent).not.toContain("Claude Code");
    expect(notice?.textContent).toContain("OpenCode");
    expect(getHarnessUpdateSnapshot().checks?.[0]).toMatchObject({
      harness: "claude",
      status: "current",
      installed: "2.1.285",
    });
    expect(refreshHarnessCatalogs).toHaveBeenCalledWith(["claude"], {
      force: true,
    });
    expect(refreshHarnessCatalogs).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("harness-updated", {
      harness: "claude",
      source: expect.any(String),
    });
    expect(notice?.textContent).not.toContain(
      "CLI version verified. Model discovery can be retried in Providers.",
    );
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(document.body.contains(notice)).toBe(true);
    vi.useRealTimers();
    await act(async () => {
      await emit("harness-updated", {
        harness: "claude",
        source: "other-window",
      });
    });
    expect(refreshHarnessCatalogs).toHaveBeenCalledTimes(2);
    expect(refreshHarnessCatalogs).toHaveBeenLastCalledWith(["claude"], {
      force: true,
    });
    const openCodeRow = Array.from(notice!.querySelectorAll("article")).find((row) =>
      row.textContent?.includes("OpenCode"),
    )!;
    vi.mocked(updateHarnessCli).mockRejectedValueOnce(new Error("Upgrade failed for bun"));
    await act(async () => {
      openCodeRow.querySelector("button")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(openCodeRow.textContent).toContain("OpenCode could not be updated.");
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(document.body.contains(notice)).toBe(true);
    await act(async () => {
      openCodeRow.querySelector("button")!.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(
      getHarnessUpdateSnapshot().checks?.find((check) => check.harness === "opencode"),
    ).toMatchObject({
      status: "current",
      installed: "2.0.26",
      latest: "2.0.26",
    });
    expect(refreshHarnessCatalogs).toHaveBeenLastCalledWith(["opencode"], { force: true });
    expect(document.body.contains(notice)).toBe(false);
    act(() => root.unmount());
  });

  it("keeps the version together during an update and shows only the success toast after", async () => {
    vi.resetModules();
    claimed = false;
    installed = "2.1.285 (Claude Code)";
    openCodeInstalled = "opencode v2.0.18";
    const { HarnessUpdateNotice: Notice } = await import("./HarnessUpdateNotice");
    const { ToastRegion } = await import("../../../shared/ui/ToastRegion");
    const { updateHarnessCli: updateCli } =
      await import("../../../integrations/harness/core/child");
    let finishUpdate!: () => void;
    vi.mocked(updateCli).mockImplementationOnce(
      () =>
        new Promise<string | undefined>((resolve) => {
          finishUpdate = () => {
            openCodeInstalled = "opencode v2.0.26";
            resolve(undefined);
          };
        }),
    );
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () =>
        root.render(
          createElement(StrictMode, null, createElement(ToastRegion), createElement(Notice)),
        ),
      );
      const notice = document.body.querySelector('[aria-label="Harness updates"]')!;
      expect(notice.textContent).toContain("Harness update available");
      await act(async () => notice.querySelector<HTMLButtonElement>("article button")!.click());
      const version = Array.from(notice.querySelectorAll("article span")).find(
        (element) => element.textContent === "2.0.18 → 2.0.26",
      );
      expect(version?.classList.contains("whitespace-nowrap")).toBe(true);
      expect(notice.textContent).toContain("Updating…");
      expect(notice.textContent).toContain("Cancel");

      await act(async () => finishUpdate());

      expect(document.body.querySelector('[aria-label="Harness updates"]')).toBeNull();
      const visibleToasts = document.body.querySelectorAll(
        "[data-toast-item]:not([data-toast-leaving]) [data-toast-tone]",
      );
      expect(visibleToasts).toHaveLength(1);
      expect(visibleToasts[0].getAttribute("data-toast-tone")).toBe("success");
      expect(visibleToasts[0].textContent).toContain("OpenCode");
      expect(visibleToasts[0].textContent).toContain("Updated to 2.0.26");
    } finally {
      act(() => root.unmount());
    }
  });

  it("dismisses while OpenCode is updating and keeps the shared update running", async () => {
    vi.resetModules();
    claimed = false;
    installed = "2.1.284 (Claude Code)";
    openCodeInstalled = "opencode v2.0.18";
    const { HarnessUpdateNotice: Notice } = await import("./HarnessUpdateNotice");
    const { getHarnessUpdateSnapshot: snapshot } = await import("../model/harnessUpdateActions");
    const { updateHarnessCli: updateCli } =
      await import("../../../integrations/harness/core/child");
    let finishUpdate!: () => void;
    vi.mocked(updateCli).mockImplementationOnce(
      () =>
        new Promise<string | undefined>((resolve) => {
          finishUpdate = () => {
            openCodeInstalled = "opencode v2.0.26";
            resolve(undefined);
          };
        }),
    );
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Notice)));
      const notice = document.body.querySelector('[aria-label="Harness updates"]')!;
      const row = Array.from(notice.querySelectorAll("article")).find((item) =>
        item.textContent?.includes("OpenCode"),
      )!;
      await act(async () => row.querySelector("button")!.click());
      expect(snapshot().runs.opencode?.status).toBe("updating");
      expect(row.querySelector("button")!.getAttribute("aria-busy")).toBe("true");

      const dismiss = notice.querySelector<HTMLButtonElement>('[aria-label="Dismiss notice"]')!;
      expect(dismiss.disabled).toBe(false);
      await act(async () => dismiss.click());
      expect(document.body.contains(notice)).toBe(false);
      expect(snapshot().runs.opencode?.status).toBe("updating");

      await act(async () => finishUpdate());
      expect(snapshot().runs.opencode).toEqual({
        status: "updated",
        version: "2.0.26",
        catalogRefresh: "unchanged",
      });
      expect(document.body.querySelector('[aria-label="Harness updates"]')).toBeNull();
      await act(async () => {
        root.render(null);
      });
      await act(async () => root.render(createElement(Notice)));
      expect(document.body.querySelector('[aria-label="Harness updates"]')).toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });

  it.each([false, true])("shows bykit's update result (with harness: %s)", async (withHarness) => {
    vi.resetModules();
    claimed = false;
    installed = withHarness ? "2.1.284 (Claude Code)" : "2.1.285 (Claude Code)";
    openCodeInstalled = "opencode v2.0.26";
    bykitMock.isTauri.mockReturnValue(true);
    bykitMock.loadHostBykitStatus.mockResolvedValueOnce({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.6",
      platform: "windows",
      missingTools: [],
      latestVersion: "0.4.9",
      updateAvailable: true,
      autoUpdate: false,
    });
    const { HarnessUpdateNotice: Notice } = await import("./HarnessUpdateNotice");
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Notice)));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const notice = document.body.querySelector('[aria-label="Harness updates"]')!;
      expect(notice).not.toBeNull();
      expect(notice.textContent).toContain(
        withHarness ? "Harness updates available" : "Update available",
      );
      expect(notice.textContent).toContain("bykit");
      expect(notice.textContent).toContain("0.4.6 → 0.4.9");

      // Failure surfaces inline error + Retry.
      bykitMock.installHostBykitUpdate.mockRejectedValueOnce(new Error("checksum mismatch"));
      const updateButton = () =>
        Array.from(notice.querySelectorAll<HTMLButtonElement>("article:last-of-type button")).find(
          (button) => button.textContent === "Update" || button.textContent === "Retry",
        )!;
      await act(async () => {
        updateButton().click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(notice.textContent).toContain("Could not update bykit.");
      expect(updateButton().textContent).toBe("Retry");

      // Retry installs and shows Updated to 0.4.9 without provider model-discovery text.
      bykitMock.installHostBykitUpdate.mockResolvedValueOnce({
        available: true,
        enabled: true,
        source: "managed",
        version: "0.4.9",
        platform: "windows",
        missingTools: [],
        latestVersion: "0.4.9",
        updateAvailable: false,
        autoUpdate: false,
      });
      await act(async () => {
        updateButton().click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(notice.textContent).toContain("Updated to 0.4.9");
      expect(notice.textContent).not.toContain("Model discovery can be retried in Providers.");
      if (withHarness) {
        await act(async () =>
          notice.querySelector<HTMLButtonElement>("article:first-of-type button")!.click(),
        );
        expect(document.body.querySelector('[aria-label="Harness updates"]')).toBeNull();
        expect(document.body.querySelector('[data-toast-tone="success"]')?.textContent).toContain(
          "Updated to 0.4.9",
        );
      }
    } finally {
      bykitMock.isTauri.mockReturnValue(false);
      act(() => root.unmount());
    }
  });

  it("skips the top-right bykit toast when automatic bykit updates are enabled", async () => {
    vi.resetModules();
    claimed = false;
    installed = "2.1.285 (Claude Code)";
    openCodeInstalled = "opencode v2.0.26";
    bykitMock.isTauri.mockReturnValue(true);
    bykitMock.loadHostBykitStatus.mockResolvedValueOnce({
      available: true,
      enabled: true,
      source: "managed",
      version: "0.4.6",
      platform: "windows",
      missingTools: [],
      latestVersion: "0.4.9",
      updateAvailable: true,
      autoUpdate: true,
    });
    const { HarnessUpdateNotice: Notice } = await import("./HarnessUpdateNotice");
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Notice)));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.body.querySelector('[aria-label="Harness updates"]')).toBeNull();
    } finally {
      bykitMock.isTauri.mockReturnValue(false);
      act(() => root.unmount());
    }
  });

  it("serializes cold-launch binary inspections across six installed updatable providers", async () => {
    vi.resetModules();
    claimed = false;
    const sixInstalled = ["claude", "codex", "grok", "opencode", "pi", "omp"] as const;
    const availability = await import("../../../integrations/harness/core/availability");
    vi.spyOn(availability, "isHarnessAvailable").mockImplementation((id) =>
      (sixInstalled as readonly string[]).includes(id),
    );
    const child = await import("../../../integrations/harness/core/child");
    let activeInspects = 0;
    let peakInspects = 0;
    const inspectedOrder: string[] = [];
    vi.mocked(child.inspectHarnessBinary).mockImplementation(async (provider) => {
      activeInspects += 1;
      peakInspects = Math.max(peakInspects, activeInspects);
      inspectedOrder.push(provider);
      await new Promise((resolve) => setTimeout(resolve, 5));
      activeInspects -= 1;
      return { path: `/bin/${provider}`, version: "1.0.0" };
    });

    const { HarnessUpdateNotice: Notice } = await import("./HarnessUpdateNotice");
    const { getHarnessUpdateSnapshot: snapshot } = await import("../model/harnessUpdateActions");
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => {
        root.render(createElement(Notice));
      });
      await act(async () => {
        await vi.waitFor(() => {
          expect(snapshot().checks).toHaveLength(6);
        });
      });
      expect(peakInspects).toBe(1);
      expect(inspectedOrder).toEqual([...sixInstalled]);
    } finally {
      act(() => root.unmount());
      vi.restoreAllMocks();
    }
  });
});
