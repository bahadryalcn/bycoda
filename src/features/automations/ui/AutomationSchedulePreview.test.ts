// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { createAutomationTrigger } from "../model/automations";
import { TriggerRow, TimeTriggerSentence } from "./TriggerEditor";

it("commits a required schedule time without clearing or changing its recurrence", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const schedule = createAutomationTrigger("time", "weekly", { time: "09:00", dayOfWeek: 3 });
  const change = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(TimeTriggerSentence, {
          trigger: schedule,
          nextAt: 0,
          onChange: change,
        }),
      ),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Time"]')!.click(),
    );
    expect(
      Array.from(document.querySelectorAll("button")).some(
        (button) => button.textContent === "Clear",
      ),
    ).toBe(false);
    const entry = document.querySelector<HTMLInputElement>('input[placeholder="HH:mm"]')!;
    expect(entry).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        entry,
        "14:30",
      );
      entry.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      entry.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    const apply = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Apply",
    )!;
    await act(async () => apply.click());
    expect(change).toHaveBeenCalledWith({ ...schedule, time: "14:30" });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("uses host time and timezone for unsaved schedules and rejects a stale machine response", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"),
    root = createRoot(host);
  const schedule = createAutomationTrigger("time", "daily", { time: "09:00" });
  let stale!: (value: unknown) => void;
  invoke.mockImplementation((_command, args) =>
    args.machineId === "old"
      ? new Promise((resolve) => {
          stale = resolve;
        })
      : Promise.resolve({ timeZone: "UTC", nextRunAt: Date.parse("2026-10-20T09:00:00Z") }),
  );
  const render = async (machineId: string) =>
    act(async () =>
      root.render(
        createElement(TriggerRow, {
          trigger: schedule,
          cwd: "/project",
          background: true,
          machineId,
          onChange: vi.fn(),
          onRemove: vi.fn(),
        }),
      ),
    );
  try {
    await render("old");
    expect(host.textContent).toContain("Loading…");
    expect(host.textContent).not.toContain("unavailable");
    await render("current");
    expect(host.textContent).toContain("UTC");
    expect(host.textContent).toMatch(/Next run .*9:00/);
    expect(invoke).toHaveBeenLastCalledWith(
      "remote_request",
      expect.objectContaining({
        machineId: "current",
        method: "automations.preview",
        params: {
          schedule: {
            scheduleKind: schedule.scheduleKind,
            minute: schedule.minute,
            time: schedule.time,
            dayOfWeek: schedule.dayOfWeek,
          },
        },
      }),
    );
    await act(async () => stale({ timeZone: "Europe/Istanbul", nextRunAt: 1 }));
    expect(host.textContent).not.toContain("Europe/Istanbul");
    invoke.mockRejectedValue(new Error("Old host"));
    await render("outdated");
    expect(host.textContent).not.toContain("Loading…");
    expect(host.textContent).toContain("bycoda schedule preview unavailable");
    expect(host.textContent).not.toContain("Next run");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("formats non-quarter hourly minutes with a leading colon and includes them in options (9-15)", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const trigger = createAutomationTrigger("time", "hourly", { minute: 20 });
  try {
    await act(async () =>
      root.render(
        createElement(TimeTriggerSentence, {
          trigger,
          nextAt: Date.now() + 60_000,
          onChange: vi.fn(),
        }),
      ),
    );
    const minuteBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="Minute"]')!;
    expect(minuteBtn.textContent).toContain(":20");
    await act(async () => minuteBtn.click());
    const options = Array.from(document.querySelectorAll('[role="option"]')).map(
      (o) => o.textContent,
    );
    expect(options).toEqual([":00", ":15", ":20", ":30", ":45"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
