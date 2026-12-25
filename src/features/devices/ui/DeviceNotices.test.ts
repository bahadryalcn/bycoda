// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DeviceNotices } from "./DeviceNotices";

const refreshFrame = { pending: false, disabled: false, onClick: vi.fn() };
const setupControl = { pending: false, disabled: false, onClick: vi.fn() };

function render(props: Partial<Parameters<typeof DeviceNotices>[0]>) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    createElement(DeviceNotices, { actionCompleted: false, refreshFrame, ...props }),
  );
  return host;
}

it("shows a device error above the setup banner instead of hiding it", () => {
  const host = render({
    setupControl,
    notice: { error: true, display: "Tap failed: lease invalid", onDismiss: vi.fn() },
  });
  const error = host.querySelector('[data-tone="danger"]');
  expect(error?.textContent).toContain("Tap failed: lease invalid");
  expect(host.textContent).toContain("Set up device control");
  expect(error!.compareDocumentPosition(host.lastElementChild!)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

it("keeps the stale-frame refresh action visible next to a device error", () => {
  const host = render({
    actionCompleted: true,
    notice: { error: true, display: "Screenshot failed", onDismiss: vi.fn() },
  });
  expect(host.querySelector('[data-tone="danger"]')?.textContent).toContain("Screenshot failed");
  expect(host.querySelector('[data-tone="warning"]')?.textContent).toContain("Action completed");
  expect(host.textContent).toContain("Refresh frame");
});

it("keeps the setup banner ahead of an informational notice when there is no error", () => {
  const host = render({
    setupControl,
    notice: { error: false, display: "Screen captured", onDismiss: vi.fn() },
  });
  expect(host.textContent).toContain("Set up device control");
  expect(host.textContent).not.toContain("Screen captured");
  expect(host.querySelector('[data-tone="danger"]')).toBeNull();
});

it("takes a confirmation off the screen on its own but keeps an error until it is dismissed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  const onDismiss = vi.fn();
  const show = (error: boolean) =>
    act(async () =>
      root.render(
        createElement(DeviceNotices, {
          actionCompleted: false,
          refreshFrame,
          notice: { error, display: "Screenshot saved.", onDismiss },
        }),
      ),
    );
  try {
    await show(true);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(onDismiss).not.toHaveBeenCalled();
    await show(false);
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(onDismiss).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
