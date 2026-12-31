// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountData } from "./AccountData";
import { OPEN_SETTINGS_EVENT } from "../../settings/public/settingsLink";

const mocks = vi.hoisted(() => ({
  days: 1,
  activityRetention: ["account_lifetime"],
  exportItem: null as null | {
    id: string;
    status: string;
    requestedAt: string;
    readyAt?: string | null;
  },
  follow: {
    isError: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(async () => undefined),
  },
  request: vi.fn(async () => undefined),
  save: vi.fn(async () => undefined),
}));
const keep = ["account_lifetime"];

vi.mock("../../../platform/tauri/openExternal", () => ({ openExternal: vi.fn() }));
vi.mock("../hooks/useAccountData", () => ({
  useDataSummary: () => ({
    isPending: false,
    isError: false,
    data: {
      profile: { email: "ada@example.com", displayName: "Ada", createdAt: "2026-01-02T00:00:00Z" },
      devices: { active: 1, revoked: 0 },
      activity: { days: mocks.days, totalMinutes: 60 },
      notifications: { feedItems: 0 },
      support: { tickets: 0 },
      exports: { ready: 0 },
      retention: {
        profile: keep,
        devices: keep,
        activity: mocks.activityRetention,
        notifications: keep,
        support: keep,
        exports: keep,
      },
    },
  }),
  useDataExport: () => ({
    current: mocks.exportItem,
    follow: mocks.follow,
    request: { isPending: false, mutateAsync: mocks.request },
    save: { isPending: false, isSuccess: false, mutateAsync: mocks.save },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  mocks.activityRetention = ["account_lifetime"];
  mocks.exportItem = null;
  mocks.follow = {
    isError: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(async () => undefined),
  };
  mocks.request.mockClear();
  mocks.save.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("account data summary", () => {
  it("links to the sharing rows of Privacy and security instead of repeating them", async () => {
    const open = vi.fn();
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    try {
      await act(async () => root.render(createElement(AccountData)));
      expect(container.textContent).not.toContain("Share anonymous token totals");
      expect(container.textContent).not.toContain("Data sharing history");
      await act(async () =>
        [...container.querySelectorAll("button")]
          .find((b) => b.textContent === "Manage data sharing")
          ?.click(),
      );
      expect((open.mock.calls[0]![0] as CustomEvent).detail).toEqual({
        section: "groupLock",
        anchor: "anonymous-token-totals",
      });
    } finally {
      window.removeEventListener(OPEN_SETTINGS_EVENT, open);
    }
  });

  it("shows a shared retention rule once", async () => {
    await act(async () => root.render(createElement(AccountData)));
    expect(container.textContent?.match(/Kept while your account exists/g)).toHaveLength(1);
  });

  it("keeps category-specific retention when the rules differ", async () => {
    mocks.activityRetention = ["backups_30_days"];
    await act(async () => root.render(createElement(AccountData)));
    const activity = [...container.querySelectorAll(".settings-row")].find((row) =>
      row.textContent?.startsWith("Active time"),
    );
    expect(activity?.textContent).toContain("Backups kept 30 days");
    expect(container.textContent).toContain("Kept while your account exists");
  });

  it.each([
    [1, "1 day, 1h 00m in total"],
    [2, "2 days, 1h 00m in total"],
  ])("pluralises the active days (%i)", async (days, text) => {
    mocks.days = days;
    await act(async () => root.render(createElement(AccountData)));
    expect(container.textContent).toContain(text);
    expect(container.textContent).not.toContain("1 days");
  });

  it("requests an export in the app and saves it once ready", async () => {
    mocks.exportItem = null;
    await act(async () => root.render(createElement(AccountData)));
    const find = (text: string) =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === text);
    await act(async () => find("Request export")?.click());
    expect(mocks.request).toHaveBeenCalledTimes(1);
    mocks.exportItem = {
      id: "exp_1",
      status: "ready",
      requestedAt: "2026-11-09T00:00:00Z",
      readyAt: "2026-11-09T00:01:00Z",
    };
    await act(async () => root.render(createElement(AccountData)));
    await act(async () => find("Save file")?.click());
    expect(mocks.save).toHaveBeenCalledWith(mocks.exportItem);
    expect(container.textContent).toContain("Kept while your account exists");
  });

  it("shows follow error details and status retry without spinning or allowing a second export request", async () => {
    mocks.exportItem = {
      id: "exp_2",
      status: "pending",
      requestedAt: "2026-11-09T00:00:00Z",
      readyAt: null,
    };
    mocks.follow = {
      isError: true,
      isFetching: false,
      error: new Error("Service unavailable (503)"),
      refetch: vi.fn(async () => undefined),
    };
    await act(async () => root.render(createElement(AccountData)));

    const buttons = () => [...container.querySelectorAll("button")];
    const find = (text: string) => buttons().find((b) => b.textContent?.trim() === text);

    expect(container.textContent).toContain("Could not check the export.");
    expect(container.textContent).not.toContain("Preparing your export");

    const requestButton = find("Request export");
    expect(requestButton).toBeTruthy();
    expect(requestButton?.getAttribute("aria-busy")).not.toBe("true");
    expect(requestButton?.disabled || requestButton?.getAttribute("aria-disabled") === "true").toBe(
      true,
    );
    await act(async () => requestButton?.click());
    expect(mocks.request).not.toHaveBeenCalled();

    const detailsButton = find("Details");
    expect(detailsButton).toBeTruthy();
    await act(async () => detailsButton?.click());
    expect(document.body.textContent).toContain("Service unavailable (503)");

    const retryButton = find("Try again");
    expect(retryButton).toBeTruthy();
    await act(async () => retryButton?.click());
    expect(mocks.follow.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.request).not.toHaveBeenCalled();

    mocks.follow = {
      ...mocks.follow,
      isFetching: true,
    };
    await act(async () => root.render(createElement(AccountData)));
    expect(find("Try again")?.getAttribute("aria-busy")).toBe("true");

    mocks.exportItem = {
      id: "exp_2",
      status: "ready",
      requestedAt: "2026-11-09T00:00:00Z",
      readyAt: "2026-11-09T00:01:00Z",
    };
    mocks.follow = {
      ...mocks.follow,
      isError: false,
      isFetching: false,
      error: null,
    };
    await act(async () => root.render(createElement(AccountData)));
    const saveButton = find("Save file");
    expect(saveButton).toBeTruthy();
    await act(async () => saveButton?.click());
    expect(mocks.save).toHaveBeenCalledWith(mocks.exportItem);
  });
});
