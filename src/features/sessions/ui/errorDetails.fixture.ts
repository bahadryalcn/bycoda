import { act } from "react";

/** Opens the Details view of the first alert under `root`, or returns its visible copy when short prose renders directly. */
export function openErrorDetails(root: ParentNode): string | null {
  const open = () =>
    root.querySelector('[aria-label="Error details"]') ??
    document.body.querySelector('[aria-label="Error details"]');
  if (open()) return open()!.textContent;
  const alert = root.querySelector('[role="alert"]');
  const trigger = alert?.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="dialog"], button[aria-expanded]',
  );
  if (trigger) {
    act(() => trigger.click());
    return open()?.textContent ?? null;
  }
  return alert?.querySelector(".select-text")?.textContent ?? alert?.textContent ?? null;
}
