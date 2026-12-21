import { useEffect, useEffectEvent, type RefObject } from "react";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { hasActiveModalOverlay } from "../../../shared/ui/overlay";

const NON_TEXT_INPUT_TYPES = /^(button|checkbox|radio|submit|reset|range|color|file|image)$/;

/** True when the keyboard event originated inside an editable field or custom text control. */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest('[contenteditable=""], [contenteditable="true"]')) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.test(target.type)) return true;
  const role = target.getAttribute("role");
  return role === "textbox" || role === "combobox";
}

/**
 * True when `node` is mounted in the document and not hidden by a parent ToolPanel,
 * React `<Activity mode="hidden">`, `hidden`, `inert`, `aria-hidden="true"`, or CSS visibility.
 */
export function isWorkspaceVisible(node: HTMLElement | null): boolean {
  if (!node || !node.isConnected) return false;
  const view = node.ownerDocument.defaultView;
  for (let current: HTMLElement | null = node; current; current = current.parentElement) {
    if (current.hidden || current.inert || current.hasAttribute("inert")) return false;
    if (current.getAttribute("aria-hidden") === "true") return false;
    const style = view?.getComputedStyle(current);
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
  }
  return true;
}

/**
 * Registers the `Mod+K` quick-jump shortcut strictly while the Automations workspace is visible.
 * Ignores hidden ToolPanels, editable targets, contentEditable, IME composition, open modals,
 * and already-prevented events.
 */
export function useAutomationQuickJump({
  containerRef,
  open,
  enabled = true,
  onToggle,
}: {
  containerRef: RefObject<HTMLElement | null>;
  open: boolean;
  enabled?: boolean;
  onToggle: (nextOpen: boolean) => void;
}) {
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isImeComposition(event)) return;
    if (event.altKey || event.shiftKey) return;
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key.toLowerCase() !== "k") return;

    const target = event.target instanceof HTMLElement ? event.target : null;
    if (open) {
      // Allow Mod+K inside our own command dialog to close it; ignore if another modal is above it.
      if (!target?.closest("[data-automation-command-dialog]")) return;
      event.preventDefault();
      onToggle(false);
      return;
    }

    if (!isWorkspaceVisible(containerRef.current)) return;
    if (hasActiveModalOverlay()) return;
    if (isEditableEventTarget(event.target)) return;

    event.preventDefault();
    onToggle(true);
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Scope the Mod+K quick-jump window key listener to the visible Automations workspace.
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
