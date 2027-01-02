// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import {
  describeWorkMachineIssue,
  summarizeWorkMachineIssues,
  WorkConnectionNotice,
  type WorkMachineIssueInput,
} from "./WorkConnectionNotice";

describe("describeWorkMachineIssue", () => {
  it("explains turned-off, pairing-refused, sign-in, updating, host-not-running, outdated and offline states", () => {
    const cases: {
      input: WorkMachineIssueInput;
      subject?: "tasks" | "sprints" | "automations" | "crews";
      summary: string;
      activity: string;
      actionKind: string;
    }[] = [
      {
        input: {
          machineName: "MacBook Pro",
          issue: { reason: "turned-off", retrying: false },
        },
        subject: "automations",
        summary: "MacBook Pro is turned off on this computer.",
        activity: "Turn it on in Settings → Devices & sharing.",
        actionKind: "manage-machines",
      },
      {
        input: {
          machineName: "MacBook Pro",
          issue: { reason: "pairing-refused", retrying: false },
        },
        subject: "sprints",
        summary: "MacBook Pro no longer accepts this computer’s pairing.",
        activity: "Pair it again in Settings → Devices & sharing.",
        actionKind: "manage-machines",
      },
      {
        input: {
          machineName: "MacBook Pro",
          issue: { reason: "needs-sign-in", retrying: false },
        },
        subject: "crews",
        summary: "MacBook Pro needs you to sign in again.",
        activity: "Open Settings → Devices & sharing to reconnect.",
        actionKind: "manage-machines",
      },
      {
        input: {
          machineName: "MacBook Pro",
          issue: { reason: "updating", retrying: true },
          hasCachedData: true,
        },
        subject: "tasks",
        summary: "bycoda Host on MacBook Pro is restarting for an update.",
        activity: "Showing last known tasks.",
        actionKind: "retry",
      },
      {
        input: {
          machineName: "MacBook Pro",
          issue: { reason: "host-not-running", retrying: true },
        },
        subject: "tasks",
        summary: "MacBook Pro is reachable, but bycoda Host isn’t running there.",
        activity: "Start bycoda Host there; bycoda keeps checking.",
        actionKind: "retry",
      },
      {
        input: {
          machineName: "MacBook Pro",
          issue: {
            reason: "offline",
            retrying: true,
            details: "SSH timed out connecting to the machine.",
          },
        },
        subject: "tasks",
        summary: "MacBook Pro: SSH timed out connecting to the machine.",
        activity: "bycoda keeps trying in the background.",
        actionKind: "retry",
      },
      {
        input: {
          machineName: "MacBook Pro",
          outdated: true,
        },
        subject: "sprints",
        summary: "bycoda Host on MacBook Pro needs an update.",
        activity: "Update it in Settings → Devices & sharing.",
        actionKind: "manage-machines",
      },
    ];

    for (const item of cases) {
      const view = describeWorkMachineIssue(item.input, item.subject);
      expect(view.summary).toContain(item.summary);
      expect(view.activity).toContain(item.activity);
      expect(view.actionKind).toBe(item.actionKind);
    }
    expect(
      summarizeWorkMachineIssues([
        { machineName: "MacBook Pro", issue: { reason: "turned-off", retrying: false } },
      ]),
    ).toBe("MacBook Pro is turned off on this computer.");
  });
});

describe("WorkConnectionNotice", () => {
  it("renders Manage connections for turned-off machines in panel mode without Retry", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    const events: string[] = [];
    const onOpen = () => events.push("open-connections");
    window.addEventListener("bycoda:open-connections", onOpen);
    try {
      await act(async () =>
        root.render(
          createElement(WorkConnectionNotice, {
            variant: "panel",
            subject: "tasks",
            machines: [
              { machineName: "MacBook Pro", issue: { reason: "turned-off", retrying: false } },
            ],
            onRetry: vi.fn(),
          }),
        ),
      );
      expect(container.textContent).toContain("MacBook Pro is turned off");
      expect(container.textContent).toContain("Turn it on in Settings → Devices & sharing.");
      const manage = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === "Manage connections",
      );
      const retry = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === "Retry",
      );
      expect(manage).toBeTruthy();
      expect(retry).toBeUndefined();
      await act(async () => manage!.click());
      expect(events).toEqual(["open-connections"]);
    } finally {
      window.removeEventListener("bycoda:open-connections", onOpen);
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it("says an outage once, with the real reason and Retry", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    const onRetry = vi.fn();
    try {
      await act(async () =>
        root.render(
          createElement(WorkConnectionNotice, {
            variant: "inline",
            subject: "automations",
            machines: [
              {
                machineName: "MacBook Pro",
                issue: { reason: "offline", retrying: true },
                failure: new Error("SSH timed out connecting to the machine."),
              },
            ],
            onRetry,
          }),
        ),
      );
      expect(container.textContent).toContain("MacBook Pro isn’t reachable right now.");
      expect(container.textContent).toContain("bycoda keeps trying in the background.");
      expect(container.textContent).not.toContain("Showing");
      const retry = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === "Retry",
      );
      expect(retry).toBeTruthy();
      await act(async () => retry!.click());
      expect(onRetry).toHaveBeenCalledTimes(1);
      // The panel title names the machine; its description must not say the same again.
      await act(async () =>
        root.render(
          createElement(WorkConnectionNotice, {
            variant: "panel",
            subject: "automations",
            machines: [
              { machineName: "MacBook Pro", issue: { reason: "offline", retrying: true } },
            ],
            onRetry,
          }),
        ),
      );
      expect(container.textContent).toContain("Can’t reach MacBook Pro");
      expect(container.textContent).not.toContain("isn’t reachable right now");
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
