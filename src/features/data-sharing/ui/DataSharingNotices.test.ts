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
      click("Ask later");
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
