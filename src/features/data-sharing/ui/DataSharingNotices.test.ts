// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { activitySharing, dataTransfers, type SharingMode } from "../model/transfers";
import { DataSharingNotices } from "./DataSharingNotices";
import { ActivitySharingSetting } from "./SharingSettings";

it("applies all five active-time choices, recording successful sends without a toast", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 25, 23, 55));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const sentModes: string[] = [];
  const send = vi.fn(async () => {
    sentModes.push(activitySharing.load());
  });
  const transfer = (accountId = "account-a") =>
    dataTransfers.run(
      {
        kind: "activity",
        destination: "https://account.test/v1/activity/days",
        files: [{ name: "activity-days.json", text: '{"days":[]}' }],
        linkedToAccount: true,
      },
      activitySharing,
      send,
      undefined,
      accountId,
    );
  const click = (label: string) => {
    const button = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
      (item) => item.textContent?.trim() === label,
    );
    expect(button, label).toBeDefined();
    button!.click();
  };

  const openReview = () => {
    let result: Promise<boolean> | undefined;
    act(() => {
      result = transfer();
    });
    act(() => click("Details"));
    return result;
  };

  try {
    dataTransfers.accountChanged("account-a");
    act(() => root.render(createElement(DataSharingNotices)));
    const oneTime = openReview();
    await act(async () => {
      click("Send once");
      expect(await oneTime).toBe(true);
    });
    expect(activitySharing.load()).toBe("ask");
    expect(sentModes).toEqual(["ask"]);
    expect(dataTransfers.history()).toHaveLength(1);
    expect(document.body.textContent).not.toContain("Approve data sharing");
    expect(document.body.textContent).not.toContain("Data sent");
    await expect(transfer()).resolves.toBe(false);
    expect(dataTransfers.pending()).toBeNull();
    expect(send).toHaveBeenCalledOnce();

    vi.setSystemTime(new Date(2026, 10, 26, 23, 55));
    const today = openReview();
    await act(async () => {
      click("Send for today");
      expect(await today).toBe(true);
    });
    expect(activitySharing.load()).toBe("ask");
    expect(dataTransfers.history()).toHaveLength(2);
    await act(async () => {
      const following = transfer();
      expect(dataTransfers.pending()).toBeNull();
      await expect(following).resolves.toBe(true);
    });
    expect(dataTransfers.history()).toHaveLength(2);

    act(() => {
      void transfer("account-b");
      expect(dataTransfers.pending()).not.toBeNull();
      dataTransfers.accountChanged(null);
      dataTransfers.accountChanged("account-a");
    });

    vi.setSystemTime(new Date(2026, 10, 27, 0, 1));
    const automatic = openReview();
    const save = vi.spyOn(activitySharing, "save").mockReturnValueOnce(false);
    act(() => click("Always send"));
    expect(document.body.textContent).toContain("Could not save changes");
    expect(send).toHaveBeenCalledTimes(3);
    save.mockRestore();
    await act(async () => {
      click("Always send");
      expect(await automatic).toBe(true);
    });
    expect(sentModes).toEqual(["ask", "ask", "ask", "auto"]);
    expect(activitySharing.load()).toBe("auto");
    expect(localStorage.getItem("bycoda.data-sharing.activity")).toBe("auto");
    expect(dataTransfers.history()).toHaveLength(3);
    await act(async () => {
      const following = transfer();
      expect(dataTransfers.pending()).toBeNull();
      await expect(following).resolves.toBe(true);
    });
    expect(dataTransfers.history()).toHaveLength(3);
    act(() => {
      activitySharing.save("ask");
    });
    vi.setSystemTime(new Date(2026, 10, 28, 23, 55));
    const later = openReview();
    act(() => click("More options"));
    await act(async () => {
      click("Not today");
      expect(await later).toBe(false);
    });
    expect(activitySharing.load()).toBe("ask");
    await expect(transfer()).resolves.toBe(false);

    vi.setSystemTime(new Date(2026, 10, 29, 0, 1));
    const never = openReview();
    act(() => click("More options"));
    await act(async () => {
      click("Never send");
      expect(await never).toBe(false);
    });
    expect(localStorage.getItem("bycoda.data-sharing.activity")).toBe("off");
    vi.setSystemTime(new Date(2026, 10, 30, 0, 1));
    await expect(transfer()).resolves.toBe(false);
    expect(dataTransfers.pending()).toBeNull();
    expect(send).toHaveBeenCalledTimes(5);
  } finally {
    act(() => root.unmount());
    dataTransfers.pending()?.decide(false);
    dataTransfers.accountChanged(null);
    localStorage.clear();
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("offers Always send for every category and saves it through the category permission", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let mode: SharingMode = "ask";
  const permission = {
    load: () => mode,
    save: (next: SharingMode) => {
      mode = next;
      return true;
    },
  };
  const click = (label: string) => {
    const button = [...document.querySelectorAll<HTMLElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    );
    expect(button, label).toBeDefined();
    button!.click();
  };
  try {
    act(() => root.render(createElement(DataSharingNotices)));
    let result: Promise<boolean> | undefined;
    act(() => {
      result = dataTransfers.run(
        {
          kind: "statistics",
          destination: "https://account.test/v1/anonymous/ping",
          files: [{ name: "anonymous-ping.json", text: "{}" }],
          linkedToAccount: false,
        },
        permission,
        async () => undefined,
      );
    });
    act(() => click("Details"));
    await act(async () => {
      click("Always send");
      expect(await result).toBe(true);
    });
    expect(mode).toBe("auto");
  } finally {
    act(() => root.unmount());
    dataTransfers.pending()?.decide(false);
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("walks the open details through every queued request and closes the notice after the last answer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const permission = { load: (): SharingMode => "ask", save: () => true };
  const request = (kind: "statistics" | "tokens") =>
    dataTransfers.run(
      {
        kind,
        destination: `https://account.test/v1/anonymous/${kind}`,
        files: [{ name: `${kind}.json`, text: "{}" }],
        linkedToAccount: false,
      },
      permission,
      async () => undefined,
    );
  const click = (label: string) => {
    const button = [...document.querySelectorAll<HTMLElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    );
    expect(button, label).toBeDefined();
    button!.click();
  };
  try {
    act(() => root.render(createElement(DataSharingNotices)));
    let statistics: Promise<boolean> | undefined;
    let tokens: Promise<boolean> | undefined;
    act(() => {
      statistics = request("statistics");
      tokens = request("tokens");
    });
    act(() => click("Details"));
    expect(document.body.textContent).toContain("Anonymous usage statistics");
    await act(async () => {
      click("Send once");
      expect(await statistics).toBe(true);
    });
    expect(document.body.textContent).toContain("Anonymous token totals");
    await act(async () => {
      click("Do not send");
      expect(await tokens).toBe(false);
    });
    expect(dataTransfers.pending()).toBeNull();
    expect(document.body.textContent).not.toContain("Approve data sharing");
    expect(document.body.textContent).not.toContain("Anonymous token totals");
  } finally {
    act(() => root.unmount());
    while (dataTransfers.pending()) dataTransfers.pending()?.decide(false);
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("says when the active-time choice could not be saved", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = () => {};
  const save = vi.spyOn(activitySharing, "save").mockReturnValue(false);
  await act(async () => root.render(createElement(ActivitySharingSetting)));
  const never = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find((node) =>
    node.textContent?.includes("Off"),
  )!;
  await act(async () => never.click());
  expect(container.textContent).toContain("Could not save changes");
  save.mockRestore();
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows today's active-time grant and deferral in Settings, resets cleanly, and updates on account switch, storage event, and midnight", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 25, 23, 59, 0));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const send = vi.fn(async () => undefined);
  const transfer = (accountId = "account-a") =>
    dataTransfers.run(
      {
        kind: "activity",
        destination: "https://account.test/v1/activity/days",
        files: [{ name: "activity-days.json", text: '{"days":[]}' }],
        linkedToAccount: true,
      },
      activitySharing,
      send,
      undefined,
      accountId,
    );
  const click = (label: string) => {
    const button = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
      (item) => item.textContent?.trim() === label,
    );
    expect(button, label).toBeDefined();
    button!.click();
  };

  try {
    dataTransfers.accountChanged("account-a");
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          createElement(DataSharingNotices),
          createElement(ActivitySharingSetting),
        ),
      ),
    );
    expect(container.textContent).not.toContain("until midnight");

    // 1. Not today pauses until midnight and surfaces in Settings.
    let first!: Promise<boolean>;
    act(() => {
      first = transfer();
    });
    act(() => click("Details"));
    act(() => click("More options"));
    await act(async () => {
      click("Not today");
      expect(await first).toBe(false);
    });
    expect(container.textContent).toContain("Paused until midnight for this account.");
    expect(container.textContent).toContain("Reset today’s choice");

    // 2. Failed reset shows error and preserves paused state; successful reset allows a renewed review.
    const failSave = vi.spyOn(activitySharing, "save").mockReturnValueOnce(false);
    act(() => click("Reset today’s choice"));
    expect(container.textContent).toContain("Could not save changes");
    expect(container.textContent).toContain("Paused until midnight for this account.");
    failSave.mockRestore();

    act(() => click("Reset today’s choice"));
    expect(container.textContent).not.toContain("Paused until midnight for this account.");
    expect(container.textContent).not.toContain("Could not save changes");

    // Renewed transfer opens a fresh review and Send for today sets the daily grant.
    let second!: Promise<boolean>;
    act(() => {
      second = transfer();
    });
    expect(dataTransfers.pending()).not.toBeNull();
    act(() => click("Details"));
    await act(async () => {
      click("Send for today");
      expect(await second).toBe(true);
    });
    expect(container.textContent).toContain("Allowed until midnight for this account.");

    // 3. Switching accounts hides account-a's grant; switching back restores it.
    act(() => dataTransfers.accountChanged("account-b"));
    expect(container.textContent).not.toContain("Allowed until midnight for this account.");
    act(() => dataTransfers.accountChanged("account-a"));
    expect(container.textContent).toContain("Allowed until midnight for this account.");

    // 4. Crossing local midnight clears the active daily exception while Settings remains open.
    await act(async () => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(container.textContent).not.toContain("Allowed until midnight for this account.");

    // 5. Cross-window storage event updates Settings immediately.
    const nextDayGrant = JSON.stringify([new Date().toDateString(), "account-a"]);
    localStorage.setItem("bycoda.data-sharing.activity", nextDayGrant);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "bycoda.data-sharing.activity",
          newValue: nextDayGrant,
        }),
      );
    });
    expect(container.textContent).toContain("Allowed until midnight for this account.");
  } finally {
    act(() => root.unmount());
    while (dataTransfers.pending()) dataTransfers.pending()?.decide(false);
    dataTransfers.accountChanged(null);
    localStorage.clear();
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shows native and Host crash context in the shared review while keeping manual reports generic and preview close non-destructive", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const askPermission = { load: (): SharingMode => "ask", save: () => true };
  const send = vi.fn(async () => undefined);
  const click = (label: string) => {
    const button = [...document.querySelectorAll<HTMLElement>("button")].find(
      (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
    );
    expect(button, label).toBeDefined();
    button!.click();
  };

  try {
    dataTransfers.accountChanged("account-a");
    act(() => root.render(createElement(DataSharingNotices)));

    // 1. Native app crash review: shows crash context, closing preview keeps notice open, dismissing notice declines.
    let appCrash!: Promise<boolean>;
    act(() => {
      appCrash = dataTransfers.run(
        {
          kind: "diagnostics",
          crashOrigin: "app",
          destination: "https://account.test/v1/diagnostics/reports",
          files: [{ name: "report.json", text: '{"trigger":"crash"}' }],
          linkedToAccount: true,
        },
        askPermission,
        send,
      );
    });
    expect(document.body.textContent).toContain("Bycoda closed unexpectedly");
    expect(document.body.textContent).toContain("Crash report");
    expect(send).not.toHaveBeenCalled();

    act(() => click("Details"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Crash report");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("report.json");

    // Closing the preview modal must NOT decline or send; the notice stays open.
    const modalClose = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] header button[aria-label="Close"]',
    )!;
    act(() => modalClose.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(dataTransfers.pending()).not.toBeNull();
    expect(send).not.toHaveBeenCalled();

    // Dismissing the toast declines the crash transfer.
    const toastDismiss = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss notice"]',
    )!;
    await act(async () => {
      toastDismiss.click();
      expect(await appCrash).toBe(false);
    });
    expect(send).not.toHaveBeenCalled();

    // 2. Host crash review: distinguishes the background service and sends only on explicit approval.
    let hostCrash!: Promise<boolean>;
    act(() => {
      hostCrash = dataTransfers.run(
        {
          kind: "diagnostics",
          crashOrigin: "host",
          destination: "https://account.test/v1/diagnostics/reports",
          files: [{ name: "report.json", text: '{"trigger":"crash"}' }],
          linkedToAccount: true,
        },
        askPermission,
        send,
      );
    });
    expect(document.body.textContent).toContain(
      "The Bycoda background service closed unexpectedly",
    );
    act(() => click("Details"));
    await act(async () => {
      click("Send once");
      expect(await hostCrash).toBe(true);
    });
    expect(send).toHaveBeenCalledTimes(1);

    // 3. Generic manual diagnostic report keeps generic title and copy.
    let manual!: Promise<boolean>;
    act(() => {
      manual = dataTransfers.run(
        {
          kind: "diagnostics",
          destination: "https://account.test/v1/diagnostics/reports",
          files: [{ name: "report.json", text: '{"trigger":"manual"}' }],
          linkedToAccount: true,
        },
        askPermission,
        send,
      );
    });
    expect(document.body.textContent).toContain("Approve data sharing");
    expect(document.body.textContent).toContain("Diagnostic report");
    expect(document.body.textContent).not.toContain("Crash report");
    act(() => click("Details"));
    await act(async () => {
      click("Do not send");
      expect(await manual).toBe(false);
    });
  } finally {
    act(() => root.unmount());
    while (dataTransfers.pending()) dataTransfers.pending()?.decide(false);
    dataTransfers.accountChanged(null);
    container.remove();
    vi.unstubAllGlobals();
  }
});
