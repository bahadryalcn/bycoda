// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultNotificationSettings } from "@bycoda/account-contracts";
import { setChannel } from "../../account/model/notificationSettingsModel";
import { setHostPushEvents } from "../../../shared/lib/hostPushEvents";
import { ACCOUNT_CONTEXT } from "../../account/model/testFixtures";
import { NotificationAlerts as ComputerSettings } from "./NotificationsSettings";
import { SignedInAccountNotifications } from "../../account/ui/AccountNotifications";
function NotificationAlerts() {
  return createElement(
    Fragment,
    null,
    createElement(ComputerSettings),
    createElement(SignedInAccountNotifications),
  );
}
const delivery = vi.hoisted(() => ({ signedIn: false, query: vi.fn(), save: vi.fn() }));
vi.mock("../../account/hooks/useAccount", () => ({
  useAccountState: () =>
    delivery.signedIn ? { phase: "signed-in", context: ACCOUNT_CONTEXT } : { phase: "signed-out" },
}));
vi.mock("../../account/hooks/useAccountData", () => ({
  localTimeZone: () => "Europe/Berlin",
  useNotificationSettings: () => ({
    query: delivery.query(),
    save: { mutateAsync: delivery.save, isPending: false },
  }),
}));
import { NOTIFICATION_EVENT_SETTINGS } from "../../notifications/model/notificationEvents";
import { saveNotificationsEnabled } from "../../notifications/model/notifications";

const permission = vi.hoisted(() => ({
  value: "denied",
  deliveryCache: "denied",
  probe: vi.fn(),
  windows: true,
}));
vi.mock("../../../platform/tauri/systemPermissions", () => ({
  systemPermissionsStatus: async () => {
    if (permission.value === "unavailable") throw new Error("Unavailable");
    return {
      version: 1,
      platform: "windows",
      signing: "unknown",
      elevated: false,
      entries: [
        {
          id: "notifications",
          state: permission.value === "unsupported" ? "not-required" : permission.value,
          canRequest: false,
          canOpenSettings: true,
        },
      ],
    };
  },
}));
vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/platform")>()),
  get IS_WIN() {
    return permission.windows;
  },
  IS_MAC: false,
}));
vi.mock("../../notifications/model/notifications", () => ({
  NOTIFICATIONS_DEFAULT: false,
  cachedNotificationPermission: () => permission.deliveryCache,
  loadNotificationsEnabled: () => localStorage.getItem("bycoda.notifications") === "1",
  saveNotificationsEnabled: vi.fn(),
  subscribeNotificationsEnabled: (refresh: () => void) => {
    window.addEventListener("notifications-change", refresh);
    return () => window.removeEventListener("notifications-change", refresh);
  },
  probeNotificationPermission: permission.probe,
  requestNotificationPermission: async () => permission.value,
  openNotificationSettings: async () => {
    throw new Error("Unavailable");
  },
}));
vi.mock("../model/bycodaSoundEngine", () => ({
  play: vi.fn(),
  setEnabled: vi.fn(),
  setVolume: vi.fn(),
}));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  delivery.signedIn = false;
  delivery.save.mockReset();
  setHostPushEvents([]);
  permission.value = "denied";
  permission.deliveryCache = "denied";
  permission.probe.mockReset().mockImplementation(async () => {
    permission.deliveryCache = permission.value;
    return permission.value;
  });
  permission.windows = true;
  vi.mocked(saveNotificationsEnabled)
    .mockReset()
    .mockImplementation((next) => {
      localStorage.setItem("bycoda.notifications", next ? "1" : "0");
      window.dispatchEvent(new Event("notifications-change"));
      return true;
    });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  setHostPushEvents([]);
  act(() => root.unmount());
  window.dispatchEvent(new Event("focus"));
  container.remove();
  vi.unstubAllGlobals();
});
it("keeps event choices and schedule findable while application alerts are off", async () => {
  await act(async () => root.render(createElement(NotificationAlerts)));
  expect(container.textContent).toContain("Show desktop alerts while bycoda is in the background.");
  for (const event of NOTIFICATION_EVENT_SETTINGS) {
    const control = container.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${event.label}"]`,
    );
    expect(control, event.label).not.toBeNull();
    expect(control!.disabled).toBe(true);
    expect(control!.getAttribute("aria-checked")).toBe("true");
  }
  expect(
    container
      .querySelector('[data-setting-id="notification-event-finished"]')
      ?.getAttribute("data-dependent"),
  ).toBeTruthy();
  expect(container.querySelector('button[aria-haspopup="dialog"]')).not.toBeNull();
  expect(localStorage.getItem("bycoda.notifications.events.v1")).toBeNull();
});
it.each(["in_app", "push", "email"] as const)(
  "keeps one clock available for %s alone while desktop alerts are off",
  async (channel) => {
    delivery.signedIn = true;
    const base = setChannel(defaultNotificationSettings(), "summary.daily", "in_app", false);
    delivery.query.mockReturnValue({ data: setChannel(base, "summary.daily", channel, true) });
    await act(async () => root.render(createElement(NotificationAlerts)));
    expect(container.querySelectorAll('[aria-label="Daily summary time"]')).toHaveLength(1);
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Daily summary time"]')!.disabled,
    ).toBe(false);
    expect(container.textContent).toContain("Europe/Berlin");
    expect(container.textContent).toContain("Europe/Istanbul");
    expect(container.textContent).toContain("Desktop alerts are off on this computer");
    expect(
      container.querySelectorAll('[data-setting-id="notification-event-finished"]'),
    ).toHaveLength(1);
    const channels = container.querySelectorAll<HTMLInputElement>(
      '[data-setting-id="notification-event-finished"] input',
    );
    expect([...channels].map((control) => control.disabled)).toEqual([false, false, false]);
    const rowNamed = (label: string) =>
      [...container.querySelectorAll(".settings-row-title")]
        .find((title) => title.textContent === label)!
        .closest(".settings-row")!;
    expect(rowNamed("Sign-in from a new device").querySelector("input")).toBeNull();
    expect(rowNamed("Account deletion scheduled").textContent).toContain("Email (Required)");
  },
);
it("explains paired phone ownership and retries a rejected account choice beside its event", async () => {
  delivery.signedIn = true;
  setHostPushEvents(["finished"]);
  delivery.query.mockReturnValue({ data: defaultNotificationSettings() });
  delivery.save
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(defaultNotificationSettings());
  await act(async () => root.render(createElement(NotificationAlerts)));
  const row = container.querySelector('[data-setting-id="notification-event-finished"]')!;
  expect(row.textContent).toContain("Paired phones use their own alerts");
  await act(async () => row.querySelector<HTMLInputElement>("input")!.click());
  const retry = [...row.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  )!;
  await act(async () => retry.click());
  expect(delivery.save).toHaveBeenCalledTimes(2);
  expect(row.querySelector('[role="alert"]')).toBeNull();
});
it("retains the local schedule and events if the account read fails", async () => {
  delivery.signedIn = true;
  delivery.query.mockReturnValue({ isError: true, refetch: vi.fn() });
  await act(async () => root.render(createElement(NotificationAlerts)));
  expect(container.textContent).toContain("Could not load your notification settings.");
  expect(container.querySelector('[role="switch"][aria-label="Agent finished"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Daily summary time"]')).not.toBeNull();
});
it("shows shared OS permission status separately from desktop delivery intent", async () => {
  await act(async () => root.render(createElement(NotificationAlerts)));
  const row = container.querySelector('[data-setting-id="permission-notifications"]')!;
  expect(row.textContent).toContain("Not allowed");
  expect(row.querySelector("button")).not.toBeNull();
  expect(saveNotificationsEnabled).not.toHaveBeenCalled();
});
it("refreshes platform availability without enabling notifications", async () => {
  permission.value = "unsupported";
  await act(async () => root.render(createElement(NotificationAlerts)));
  expect(container.textContent).toContain("Not required");
  permission.value = "granted";
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(container.textContent).toContain("Allowed");
  expect(
    container.querySelector('[aria-label="Desktop notifications"]')?.getAttribute("aria-checked"),
  ).toBe("false");
});

it("refreshes delivery on an OS change and skips the delivery probe on re-entry", async () => {
  await act(async () => root.render(createElement(NotificationAlerts)));
  permission.probe.mockClear();
  permission.value = "granted";
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(permission.probe).toHaveBeenCalledOnce();
  act(() => root.render(null));
  await act(async () => root.render(createElement(NotificationAlerts)));
  expect(
    container.querySelector('[data-setting-id="permission-notifications"]')?.textContent,
  ).toContain("Allowed");
  expect(permission.probe).toHaveBeenCalledOnce();
});

it("preserves event choices when desktop delivery is paused and resumed", async () => {
  permission.value = "granted";
  await act(async () => root.render(createElement(NotificationAlerts)));
  const delivery = container.querySelector<HTMLButtonElement>(
    '[aria-label="Desktop notifications"]',
  )!;
  const finished = container.querySelector<HTMLButtonElement>('[aria-label="Agent finished"]')!;
  await act(async () => delivery.click());
  expect(finished.disabled).toBe(false);
  await act(async () => finished.click());
  expect(finished.getAttribute("aria-checked")).toBe("false");
  await act(async () => delivery.click());
  expect(finished.disabled).toBe(true);
  await act(async () => delivery.click());
  expect(finished.disabled).toBe(false);
  expect(finished.getAttribute("aria-checked")).toBe("false");
});

it("retains a valid non-hour schedule value instead of snapping it to a listed hour", async () => {
  localStorage.setItem("bycoda.notifications.dailySummary.time", "09:35");
  await act(async () => root.render(createElement(NotificationAlerts)));
  expect(
    [...container.querySelectorAll('button[aria-haspopup="dialog"]')].some((trigger) =>
      trigger.textContent?.includes("9:35"),
    ),
  ).toBe(true);
  expect(localStorage.getItem("bycoda.notifications.dailySummary.time")).toBe("09:35");
});

it("keeps a rejected preference unchanged and retries beside its initiating control", async () => {
  vi.mocked(saveNotificationsEnabled).mockReturnValueOnce(false).mockReturnValue(true);
  await act(async () => root.render(createElement(NotificationAlerts)));
  const delivery = container.querySelector<HTMLButtonElement>(
    '[aria-label="Desktop notifications"]',
  )!;
  const row = delivery.closest(".settings-row")!;
  await act(async () => delivery.click());
  expect(delivery.getAttribute("aria-checked")).toBe("false");
  expect(row.querySelector('[role="alert"]')?.textContent).toContain("Could not save changes");
  const retry = [...row.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Retry",
  )!;
  await act(async () => retry.click());
  expect(delivery.getAttribute("aria-checked")).toBe("true");
  expect(row.querySelector('[role="alert"]')).toBeNull();
});

it("offers read-only recovery for unavailable permission status", async () => {
  permission.value = "unavailable";
  await act(async () => root.render(createElement(NotificationAlerts)));
  const row = container.querySelector('[data-setting-id="permission-notifications"]')!;
  expect(row.textContent).toContain("Status unavailable");
  permission.value = "granted";
  const refresh = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Check again",
  )!;
  await act(async () => refresh.click());
  expect(container.textContent).toContain("Allowed");
  expect(saveNotificationsEnabled).not.toHaveBeenCalled();
});

it("explains the first unmet delivery-time prerequisite without changing saved choices", async () => {
  localStorage.setItem("bycoda.notifications.dailySummary.enabled", "0");
  await act(async () => root.render(createElement(NotificationAlerts)));
  const time = container.querySelector('[aria-label="Daily summary time"]')!;
  const row = time.closest(".settings-row")!;
  expect(row.textContent).toContain("Enable Desktop notifications first");
  expect(row.textContent).not.toContain("Enable Daily summary first");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Desktop notifications"]')!.click(),
  );
  expect(row.textContent).toContain("Enable Daily summary first");
  expect(row.textContent).not.toContain("Enable Desktop notifications first");
});

it("names Windows availability instead of an already-enabled desktop prerequisite", async () => {
  permission.windows = false;
  await act(async () => root.render(createElement(NotificationAlerts)));
  const row = container.querySelector('[data-setting-id="notification-event-taskbar"]')!;
  // Platform availability wins over the desktop-notifications prerequisite, before and after.
  expect(row.textContent).toContain("Taskbar badges and flashing are available only on Windows.");
  expect(row.textContent).not.toContain("Enable Desktop notifications first");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Desktop notifications"]')!.click(),
  );
  expect(row.textContent).not.toContain("Enable Desktop notifications first");
  expect(row.textContent).toContain("Taskbar badges and flashing are available only on Windows.");
  expect(row.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
});

it("toggles sounds independently of desktop notification intent", async () => {
  await act(async () => root.render(createElement(NotificationAlerts)));
  const sounds = container.querySelector<HTMLButtonElement>('[aria-label="Sounds"]')!;
  await act(async () => sounds.click());
  expect(localStorage.getItem("bycoda.sounds")).toBe("0");
  expect(sounds.getAttribute("aria-checked")).toBe("false");
  expect(saveNotificationsEnabled).not.toHaveBeenCalled();
  await act(async () => sounds.click());
  expect(sounds.getAttribute("aria-checked")).toBe("true");
  expect(saveNotificationsEnabled).not.toHaveBeenCalled();
});
