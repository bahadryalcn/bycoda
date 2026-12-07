import { act } from "react";

/** Opens the Details view (popover or inline disclosure) of the first alert under `root` and returns the raw error text. */
export function openErrorDetails(root: ParentNode): string | null {
  const open = () =>
    root.querySelector('[aria-label="Error details"]') ??
    document.body.querySelector('[aria-label="Error details"]');
  if (open()) return open()!.textContent;
  const alert = root.querySelector('[role="alert"]');
  act(() =>
    alert
      ?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"], button[aria-expanded]')
      ?.click(),
  );
  return open()?.textContent ?? null;
}
