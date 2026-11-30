// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useSessionReminders } from "../../../features/notifications/hooks/useSessionReminders";
import { ReminderNotices } from "../../../features/sessions/ui/ReminderNotices";

const listReminders = vi.hoisted(() => vi.fn());
vi.mock("../../../features/sessions/model/sessionReminders", async (original) => ({
  ...(await original<typeof import("../../../features/sessions/model/sessionReminders")>()),
  listReminders,
}));

it("closes the failed reminder load and shows it again when the next load fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  listReminders.mockRejectedValue(new Error("Host unavailable"));
  let refresh!: () => Promise<void>;
  function Harness() {
    const reminders = useSessionReminders(
      async () => {},
      async () => {},
      [],
    );
    refresh = reminders.refresh;
    return createElement(ReminderNotices, {
      reminders: reminders.due,
      error: reminders.error,
      onOpen: () => {},
      onSnooze: () => {},
      onDismiss: () => {},
      onDismissError: reminders.dismissError,
      onRetry: () => {},
    });
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () => root.render(createElement(Harness)));
    expect(document.body.textContent).toContain("Couldn’t load reminders.");
    const close = document.querySelector<HTMLButtonElement>(
      '[aria-label="Dismiss: Couldn’t load reminders."]',
    );
    await act(async () => close!.click());
    expect(document.body.textContent).not.toContain("Couldn’t load reminders.");
    await act(async () => refresh());
    expect(document.body.textContent).toContain("Couldn’t load reminders.");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
