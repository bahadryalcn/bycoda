// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CodeTerminalDialog } from "./CodeTerminalDialog";
import type { CodeTerminalController, CodeTerminalState } from "../runtime/codeTerminalController";

afterEach(() => localStorage.clear());

const exitedController = (): CodeTerminalController => {
  const state: CodeTerminalState = {
    id: "terminal",
    shell: "PowerShell",
    phase: "exited",
    exitCode: 0,
    output: "done",
    truncated: false,
  };
  return {
    snapshot: () => state,
    canDismiss: () => true,
    subscribe: () => () => {},
    start: async () => {},
    refresh: async () => "idle" as const,
    stop: async () => {},
  };
};
const options = {
  cwd: "/project",
  projectCwd: "/project",
  native: false,
  command: "echo done",
  shellKind: "posix" as const,
  isCurrent: () => true,
};

it("adds the finished result to chat once by default", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const report = vi.fn().mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeTerminalDialog, {
          controller: exitedController(),
          options,
          onClose: () => {},
          onReport: report,
        }),
      ),
    );
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0]).toEqual({
      command: "echo done",
      cwd: "/project",
      shell: "PowerShell",
      exitCode: 0,
      output: "done",
      truncated: false,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("retains the result when chat admission refuses it and allows an explicit retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("bycoda.codeRunReport", "off");
  const controller = exitedController();
  const report = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const reportButton = () =>
    Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Add result to chat",
    )!;
  try {
    await act(async () =>
      root.render(
        createElement(CodeTerminalDialog, {
          controller,
          options,
          onClose: () => {},
          onReport: report,
        }),
      ),
    );
    await act(async () => reportButton().click());
    expect(document.body.textContent).toContain("Could not add result to chat. Try again.");
    expect(document.body.textContent).not.toContain(
      "Result added to chat. Review and send when ready.",
    );
    await act(async () => reportButton().click());
    expect(document.body.textContent).toContain(
      "Result added to chat. Review and send when ready.",
    );
    expect(report).toHaveBeenCalledTimes(2);
    expect(report.mock.calls[1][0]).toMatchObject({ output: "done" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("holds a known undelivered command failure for grace without replay", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const state: CodeTerminalState = {
    ...exitedController().snapshot(),
    phase: "not-started",
    output: "",
    actionError: new Error("[RPC_WS_OVERLOAD] Host busy"),
  };
  const start = vi.fn(async () => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeTerminalDialog, {
          controller: { ...exitedController(), start, snapshot: () => state },
          options,
          onClose: () => {},
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_999));
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not run the command.",
    );
    expect(document.body.textContent).not.toContain("Command status unknown");
    expect(start).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("stops a running command before it closes, with no silently locked close", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let state: CodeTerminalState = {
    ...exitedController().snapshot(),
    phase: "running",
    exitCode: null,
    output: "",
  } as CodeTerminalState;
  // The first Stop is not confirmed, so the dialog must stay open.
  const stop = vi
    .fn(async () => {
      state = { ...state, phase: "exited" };
    })
    .mockImplementationOnce(async () => {});
  const onClose = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeTerminalDialog, {
          controller: { ...exitedController(), stop, snapshot: () => state },
          options,
          onClose,
        }),
      ),
    );
    const buttons = [...document.querySelectorAll("button")];
    expect(buttons.some((button) => button.textContent === "Close" && button.disabled)).toBe(false);
    const stopAndClose = buttons.find((button) => button.textContent === "Stop and close");
    expect(stopAndClose).toBeTruthy();
    await act(async () => stopAndClose!.click());
    expect(stop).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => stopAndClose!.click());
    expect(stop).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

function runningController() {
  let state: CodeTerminalState = {
    ...exitedController().snapshot(),
    phase: "running",
    exitCode: null,
    output: "so far",
  };
  const listeners = new Set<() => void>();
  const controller: CodeTerminalController = {
    ...exitedController(),
    snapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stop: async () => {
      state = { ...state, phase: "exited" };
      for (const listener of listeners) listener();
    },
  };
  return controller;
}

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent === label);

it("offers a stopped command's output with an unknown exit code", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("bycoda.codeRunReport", "off");
  const onReport = vi.fn().mockReturnValue(true);
  const onClose = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const props = { controller: runningController(), options, onClose, onReport };
  try {
    await act(async () => root.render(createElement(CodeTerminalDialog, props)));
    expect(button("Add result to chat")).toBeUndefined();
    await act(async () => button("Stop")!.click());
    expect(onClose).not.toHaveBeenCalled();
    expect(onReport).not.toHaveBeenCalled();
    await act(async () => button("Add result to chat")!.click());
    expect(onReport).toHaveBeenCalledOnce();
    expect(onReport.mock.calls[0][0]).toMatchObject({ output: "so far", exitCode: null });
    // A remounted view, now with automatic adding on, must not add the same run again.
    localStorage.clear();
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(CodeTerminalDialog, props)));
    expect(onReport).toHaveBeenCalledOnce();
    expect(button("Add result to chat")).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  [true, 1],
  [false, 0],
])("closes after Stop only when the automatic add did not fail (%s)", async (added, closes) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onReport = vi.fn().mockReturnValue(added);
  const onClose = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeTerminalDialog, {
          controller: runningController(),
          options,
          onClose,
          onReport,
        }),
      ),
    );
    await act(async () => button("Stop and close")!.click());
    expect(onReport).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledTimes(closes);
    if (!added) expect(button("Add result to chat")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
