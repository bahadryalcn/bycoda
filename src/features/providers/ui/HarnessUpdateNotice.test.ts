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
vi.mock("../../settings/public/hostBykitStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../settings/public/hostBykitStatus")>()),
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
  cancelHarnessUpdate: vi.fn(async () => true),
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
    const firstRow = notice!.querySelector("article")!;
    expect(
      firstRow.compareDocumentPosition(bulkUpdate) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    expect(notice?.textContent).toContain("2 updates available");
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
    // The finished row confirms itself, so no success toast repeats it over the open card.
    expect(notice?.textContent).toContain("1 of 2 updated");
    expect(notice?.querySelector('[aria-label="Claude Code updated"]')).not.toBeNull();
    expect(document.body.querySelector('[data-toast-tone="success"]')).toBeNull();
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

  it("says what one update is doing, offers Cancel only while it can stop, then confirms once", async () => {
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
      const { inspectHarnessBinary, cancelHarnessUpdate } =
        await import("../../../integrations/harness/core/child");
      const button = (label: string) =>
        Array.from(notice.querySelectorAll("button")).find((item) => item.textContent === label);
      expect(notice.textContent).toContain("OpenCode update");
      await act(async () => button("Update")!.click());
      expect(notice.textContent).toContain("Updating OpenCode…");
      expect(notice.textContent).toContain("2.0.18 → 2.0.26");
      expect(notice.querySelector('[role="progressbar"]')).not.toBeNull();
      expect(button("Update")).toBeUndefined();
      // The second click of a double click lands on Cancel and must not stop the update.
      await act(async () => button("Cancel")!.click());
      expect(cancelHarnessUpdate).not.toHaveBeenCalled();

      let finishCheck!: () => void;
      vi.mocked(inspectHarnessBinary).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishCheck = () => resolve({ path: "/bin/opencode", version: openCodeInstalled });
          }),
      );
      await act(async () => finishUpdate());
      expect(notice.textContent).toContain("Updating OpenCode…");
      expect(button("Cancel")).toBeUndefined();
      await act(async () => finishCheck());

      expect(document.body.querySelector('[aria-label="Harness updates"]')).toBeNull();
      const visibleToasts = document.body.querySelectorAll(
        "[data-toast-item]:not([data-toast-leaving]) [data-toast-tone]",
      );
      expect(visibleToasts).toHaveLength(1);
      expect(visibleToasts[0].getAttribute("data-toast-tone")).toBe("success");
      expect(visibleToasts[0].textContent).toContain("OpenCode updated");
      expect(visibleToasts[0].textContent).toContain("2.0.26");
    } finally {
      act(() => root.unmount());
    }
  });

  it.each(["open", "dismissed"] as const)(
    "reports a failed update once while the notice is %s",
    async (notice) => {
      vi.resetModules();
      claimed = false;
      installed = "2.1.285 (Claude Code)";
      openCodeInstalled = "opencode v2.0.18";
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { HarnessUpdateNotice: Notice } = await import("./HarnessUpdateNotice");
      const { ToastRegion } = await import("../../../shared/ui/ToastRegion");
      const { updateHarnessCli: updateCli } =
        await import("../../../integrations/harness/core/child");
      let failUpdate!: () => void;
      vi.mocked(updateCli).mockImplementationOnce(
        () =>
          new Promise<string | undefined>((_resolve, reject) => {
            failUpdate = () => reject(new Error("Upgrade failed for bun"));
          }),
      );
      const { logToastAnnouncement } = await import("../../notifications/model/notificationLog");
      const { readNotificationHistoryStatus } =
        await import("../../notifications/model/notificationHistory");
      localStorage.clear();
      // The log as the owner reads it: what kind of row each arrival became.
      const history = () => {
        const read = readNotificationHistoryStatus();
        return read.state === "ready"
          ? read.entries.map((entry) => `${entry.kind}×${entry.count ?? 1}`).sort()
          : [];
      };
      const root = createRoot(document.createElement("div"));
      try {
        await act(async () =>
          root.render(
            createElement(
              StrictMode,
              null,
              createElement(ToastRegion, { onRecord: logToastAnnouncement }),
              createElement(Notice),
            ),
          ),
        );
        const card = document.body.querySelector('[aria-label="Harness updates"]')!;
        const button = (label: string) =>
          Array.from(card.querySelectorAll<HTMLButtonElement>("button")).find(
            (item) => item.textContent === label || item.getAttribute("aria-label") === label,
          )!;
        await act(async () => button("Update").click());
        if (notice === "dismissed") await act(async () => button("Dismiss notice").click());
        await act(async () => failUpdate());

        const danger = document.body.querySelectorAll('[data-toast-tone="danger"]');
        // The offer, and one failure: recorded as a failure with or without its own toast.
        await vi.waitFor(() => expect(history()).toEqual(["failed×1", "notice×1"]));
        expect(danger).toHaveLength(notice === "open" ? 0 : 1);
        if (notice === "open") {
          await act(async () => button("Retry").click());
          await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
          expect(history()).toEqual(["failed×1", "notice×1"]);
        }
      } finally {
        act(() => root.unmount());
        vi.mocked(console.warn).mockRestore();
      }
    },
  );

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
      expect(row.querySelector('[role="progressbar"]')).not.toBeNull();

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
      expect(notice.textContent).toContain(withHarness ? "2 updates available" : "bykit update");
      expect(notice.textContent).toContain("bykit");
      expect(notice.textContent).toContain("0.4.6 → 0.4.9");

      // Rejected install RPC reads the Host's current status cause (e.g. rate-limited HTTP 403),
      // renders localized recovery guidance, keeps diagnostics collapsed behind Details, and offers Retry.
      bykitMock.installHostBykitUpdate.mockRejectedValueOnce(
        new Error("bykit latest release check failed: HTTP 403"),
      );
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
        updateError: "bykit latest release check failed: HTTP 403",
        updateErrorOperation: "install",
        updateErrorCause: "rate_limit",
      });
      const updateButton = () =>
        Array.from(
          notice.querySelectorAll<HTMLButtonElement>(
            withHarness ? "article:last-of-type button" : "button",
          ),
        ).find((button) => button.textContent === "Update" || button.textContent === "Retry")!;
      await act(async () => {
        updateButton().click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(notice.textContent).toContain(
        withHarness ? "Could not update bykit." : "bykit update failed",
      );
      expect(notice.textContent).toContain(
        "GitHub rate-limited the request. Wait a few minutes and try again.",
      );
      expect(notice.textContent).not.toContain("HTTP 403");
      expect(notice.textContent).toContain("Details");
      expect(updateButton().textContent).toBe("Retry");

      // Retry installs and confirms 0.4.9 without provider model-discovery text.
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
      expect(notice.textContent).toContain(withHarness ? "1 of 2 updated" : "bykit updated");
      expect(notice.textContent).toContain("0.4.9");
      expect(notice.textContent).not.toContain("Model discovery can be retried in Providers.");
      if (withHarness) {
        await act(async () =>
          notice.querySelector<HTMLButtonElement>("article:first-of-type button")!.click(),
        );
        expect(document.body.querySelector('[data-toast-tone="info"]')).toBeNull();
        expect(document.body.querySelector('[data-toast-tone="success"]')?.textContent).toContain(
          "bykit updated",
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
