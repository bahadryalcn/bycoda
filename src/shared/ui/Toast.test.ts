// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { Toast, toast, ToastRegion, TOAST_VISIBLE_MS } from "./ToastRegion";
import { toastDurationMs } from "./ToastCard";

beforeEach(() => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

it("expires stacked errors only after ten seconds of window focus, preserving remaining time", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  let focused = false;
  vi.mocked(document.hasFocus).mockImplementation(() => focused);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onDismiss = vi.fn();
  try {
    act(() => {
      root.render(createElement(ToastRegion));
      for (let i = 0; i < 3; i++)
        toast.show({ tone: "danger", message: `Could not update session ${i}.`, onDismiss });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(document.querySelectorAll('[data-toast-tone="danger"]')).toHaveLength(3);
    focused = true;
    act(() => window.dispatchEvent(new Event("focus")));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    // A system clock correction must not extend the focused-time countdown.
    vi.setSystemTime(Date.now() - 3_600_000);
    focused = false;
    act(() => window.dispatchEvent(new Event("blur")));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    focused = true;
    act(() => window.dispatchEvent(new Event("focus")));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_999);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(onDismiss).toHaveBeenCalledTimes(3);
    expect(document.querySelector('[data-toast-tone="danger"]')).toBeNull();
  } finally {
    act(() => {
      toast.dismissAll();
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("announces the message and does not restart expiry when a parent rerenders", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const first = vi.fn();
  const latest = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "info",
          durationMs: TOAST_VISIBLE_MS,
          message: "Could not save",
          onDismiss: first,
        }),
      ),
    );
    const status = document.querySelector('[role="status"]')!;
    expect(status.textContent).toContain("Could not save");
    expect(status.hasAttribute("aria-label")).toBe(false);
    expect(status.querySelector('button[aria-label="Dismiss notice"]')).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "info",
          durationMs: TOAST_VISIBLE_MS,
          message: "Could not save",
          onDismiss: latest,
        }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps a sticky danger notice with an action and announces it assertively", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onDismiss = vi.fn();
  const onClick = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "danger",
          title: "Update failed",
          message: "Try again",
          durationMs: null,
          action: { label: "Retry", onClick },
          onDismiss,
        }),
      ),
    );
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("Update failed");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    const retry = [...alert.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    act(() => retry.click());
    expect(onClick).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps an Undo notice while focused or hovered and resumes only its remaining time", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  const outside = document.createElement("button");
  document.body.append(container, outside);
  const root = createRoot(container);
  const onDismiss = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "info",
          durationMs: TOAST_VISIBLE_MS,
          message: "Archived",
          action: { label: "Undo", onClick: vi.fn() },
          onDismiss,
        }),
      ),
    );
    const notice = document.querySelector<HTMLElement>('[role="status"]')!;
    const undo = [...notice.querySelectorAll("button")].find(
      (button) => button.textContent === "Undo",
    )!;
    const close = notice.querySelector<HTMLButtonElement>('button[aria-label="Dismiss notice"]')!;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    act(() => undo.focus());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(undo);
    act(() => {
      notice.dispatchEvent(new PointerEvent("pointerenter"));
      close.focus();
      outside.focus();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => notice.dispatchEvent(new PointerEvent("pointerleave")));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_999);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(onDismiss).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    container.remove();
    outside.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("pauses expiry in a hidden document and still permits explicit dismissal while focused", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onDismiss = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "info",
          durationMs: TOAST_VISIBLE_MS,
          message: "Saved",
          onDismiss,
        }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    hidden = true;
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    const close = document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss notice"]')!;
    act(() => close.focus());
    hidden = false;
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => close.click());
    expect(onDismiss).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("does not expire while dismissal is disabled by an operation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onDismiss = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "info",
          durationMs: TOAST_VISIBLE_MS,
          message: "Updating",
          dismissDisabled: true,
          onDismiss,
        }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "info",
          durationMs: TOAST_VISIBLE_MS,
          message: "Updated",
          onDismiss,
        }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOAST_VISIBLE_MS);
    });
    expect(onDismiss).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("expires a danger notice after ten seconds by default", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onDismiss = vi.fn();
  try {
    act(() => root.render(createElement(Toast, { tone: "danger", message: "Failed", onDismiss })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Failed");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(onDismiss).toHaveBeenCalledOnce();
    onDismiss.mockClear();
    // Other tones share the same default.
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "info",
          durationMs: TOAST_VISIBLE_MS,
          message: "Saved",
          onDismiss,
        }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOAST_VISIBLE_MS);
    });
    expect(onDismiss).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("places the action after the message and blocks a second activation while pending", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onClick = vi.fn();
  const notice = (pending: boolean) =>
    createElement(Toast, {
      tone: "danger",
      title: "Update failed",
      message: "The feed returned 503",
      action: { label: "Retry", onClick, pending },
      onDismiss: vi.fn(),
    });
  try {
    act(() => root.render(notice(true)));
    const alert = document.querySelector('[role="alert"]')!;
    const text = alert.textContent ?? "";
    expect(text.indexOf("Update failed")).toBeLessThan(text.indexOf("The feed returned 503"));
    expect(text.indexOf("The feed returned 503")).toBeLessThan(text.indexOf("Retry"));
    const retry = [...alert.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    expect(retry.getAttribute("aria-busy")).toBe("true");
    act(() => retry.click());
    expect(onClick).not.toHaveBeenCalled();
    act(() => root.render(notice(false)));
    act(() => retry.click());
    expect(onClick).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("shows a short detail in the card and puts a long one behind Details at the bottom end", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const notice = (detail: string) =>
    createElement(Toast, {
      tone: "danger",
      message: "Couldn’t open the folder",
      detail,
      action: { label: "Retry", onClick: vi.fn() },
      onDismiss: vi.fn(),
    });
  const buttons = () =>
    [...document.querySelectorAll('[role="alert"] button')].map((b) => b.textContent);
  try {
    act(() => root.render(notice("Expected an absolute file path")));
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("Expected an absolute file path");
    expect(buttons().some((label) => label?.startsWith("Details"))).toBe(false);

    act(() => root.render(notice("Error: spawn ENOENT\n    at onexit (child_process:286:19)")));
    expect(alert.textContent).not.toContain("spawn ENOENT");
    const labels = buttons();
    const details = labels.findIndex((label) => label?.startsWith("Details"));
    expect(details).toBeGreaterThanOrEqual(0);
    // Details sits before the one action, in the card's bottom row.
    expect(details).toBeLessThan(labels.indexOf("Retry"));

    act(() => root.render(notice("Couldn’t open the folder.")));
    expect(buttons().some((label) => label?.startsWith("Details"))).toBe(false);
    expect(alert.textContent?.match(/Couldn’t open the folder/g)).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("uses the routine corner by default and honours an explicit placement", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          createElement(Toast, {
            tone: "info",
            message: "Default",
            durationMs: null,
            onDismiss: () => {},
          }),
          createElement(Toast, {
            tone: "info",
            message: "Corner",
            durationMs: null,
            placement: "top-center",
            onDismiss: () => {},
          }),
        ),
      ),
    );
    expect(document.querySelector('[data-toast-region="top-end"]')?.textContent).toContain(
      "Default",
    );
    expect(document.querySelector('[data-toast-region="top-center"]')?.textContent).toContain(
      "Corner",
    );
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("picks the default time by tone and keeps an error with an action until dismissed", () => {
  expect(toastDurationMs("info", false)).toBe(5_000);
  expect(toastDurationMs("success", false)).toBe(5_000);
  expect(toastDurationMs("success", true)).toBe(TOAST_VISIBLE_MS);
  expect(toastDurationMs("warning", false)).toBe(8_000);
  expect(toastDurationMs("danger", false)).toBe(TOAST_VISIBLE_MS);
  expect(toastDurationMs("danger", true)).toBeNull();
});

it("expires by tone and keeps the dismiss control visible on a persistent error", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const info = vi.fn();
  const warning = vi.fn();
  const failure = vi.fn();
  try {
    act(() => {
      root.render(createElement(ToastRegion));
      toast.show({ tone: "info", message: "Copied", onDismiss: info });
      toast.show({ tone: "warning", message: "Almost full", onDismiss: warning });
      toast.show({
        tone: "danger",
        message: "Push failed",
        action: { label: "Open log", onClick: () => undefined },
        onDismiss: failure,
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(info).toHaveBeenCalledOnce();
    expect(warning).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(warning).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(failure).not.toHaveBeenCalled();
    expect(document.querySelector("[data-close-always]")?.textContent).toContain("Push failed");
  } finally {
    act(() => {
      toast.dismissAll();
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shows the same toast once with a repeat count and restarts its time", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onDismiss = vi.fn();
  try {
    act(() => {
      root.render(createElement(ToastRegion));
      toast.show({ tone: "info", title: "Copied", message: "Path", onDismiss });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    act(() => {
      toast.show({ tone: "info", title: "Copied", message: "Path" });
      toast.show({ tone: "info", title: "Copied", message: "Path" });
    });
    const cards = () =>
      document.querySelectorAll("[data-toast-item]:not([data-toast-leaving]) [data-toast-tone]");
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.textContent).toContain("×3");
    // The repeat restarted the five seconds: 4 s later it is still there.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(onDismiss).toHaveBeenCalledOnce();
    // A different tone is a different toast.
    act(() => {
      toast.show({ tone: "info", message: "Same" });
      toast.show({ tone: "warning", message: "Same" });
    });
    expect(cards()).toHaveLength(2);
  } finally {
    act(() => {
      toast.dismissAll();
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("runs the action from a card click, but not from its controls", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onClick = vi.fn();
  const onDismiss = vi.fn();
  const render = (actionOnCardClick: boolean) =>
    act(() =>
      root.render(
        createElement(Toast, {
          tone: "info",
          message: "Working",
          durationMs: null,
          action: { label: "Open", onClick },
          actionOnCardClick,
          onDismiss,
        }),
      ),
    );
  const card = () => document.querySelector<HTMLElement>('[data-toast-tone="info"]')!;
  const press = (label: string) =>
    [...card().querySelectorAll("button")]
      .find(
        (button) => button.textContent === label || button.getAttribute("aria-label") === label,
      )!
      .click();
  try {
    render(false);
    act(() => card().click());
    expect(onClick).not.toHaveBeenCalled();
    render(true);
    act(() => card().click());
    expect(onClick).toHaveBeenCalledOnce();
    // The button runs it once, not once more through the card.
    act(() => press("Open"));
    expect(onClick).toHaveBeenCalledTimes(2);
    act(() => press("Dismiss notice"));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(onClick).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
