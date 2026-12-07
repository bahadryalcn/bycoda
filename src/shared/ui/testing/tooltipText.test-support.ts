import { act } from "react";
import { vi } from "vitest";
import { TOOLTIP_DELAY_MS } from "../Tooltip";

/**
 * Lets `ms` of `setTimeout` time pass at once inside one `act`, after running `start` in it.
 * Only `setTimeout`/`clearTimeout` are faked, and only for this call (a test already on fake
 * timers keeps its own clock), so promises, animation frames and IO in between stay real.
 * The delay itself is proven in `Tooltip.visibleLabel.test.ts`.
 */
export async function passTimeouts(ms: number, start?: () => void): Promise<void> {
  const own = !vi.isFakeTimers();
  if (own) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => {
      start?.();
      await vi.advanceTimersByTimeAsync(ms);
    });
  } finally {
    if (own) vi.useRealTimers();
  }
}

/** Hovers a control until the shared tooltip opens and returns its text (key caps included). */
export async function tooltipText(element: HTMLElement): Promise<string> {
  await passTimeouts(TOOLTIP_DELAY_MS + 70, () => {
    element.dispatchEvent(new Event("pointerover", { bubbles: true }));
  });
  const text = document.querySelector('[role="tooltip"]')?.textContent ?? "";
  await act(async () => {
    element.dispatchEvent(new Event("pointerout", { bubbles: true }));
  });
  return text;
}
