import type { EditorField } from "./contentRules";

const CONTROL =
  'textarea, input:not([type="hidden"]):not([hidden]):not(:disabled), button:not(:disabled), [role="combobox"]';

/**
 * Moves the keyboard to the control that answers a problem, once the tab that holds it is on
 * screen. A field without a mark of its own falls back to the options of the open account.
 */
export function focusEditorField(root: HTMLElement | null, field?: EditorField): void {
  requestAnimationFrame(() => {
    const mark =
      (field && root?.querySelector<HTMLElement>(`[data-editor-field="${field}"]`)) ??
      root?.querySelector<HTMLElement>("[data-editor-options]");
    if (!mark) return;
    const control = mark.matches(CONTROL) ? mark : mark.querySelector<HTMLElement>(CONTROL);
    control?.scrollIntoView?.({ block: "nearest" });
    control?.focus();
  });
}
