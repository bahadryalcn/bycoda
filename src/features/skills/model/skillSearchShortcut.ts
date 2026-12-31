import { isImeComposition } from "../../../shared/lib/keyboard";

/** Whether Mod+K belongs to the Skills page: focus is in it, outside a text field, under no dialog. */
export function matchesSkillSearchShortcut(event: KeyboardEvent, workspace: Element) {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.altKey ||
    event.shiftKey ||
    !(event.metaKey || event.ctrlKey) ||
    event.key.toLowerCase() !== "k" ||
    isImeComposition(event)
  )
    return false;
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (
    !target ||
    (target !== document.body && !workspace.contains(target)) ||
    target.closest('input,textarea,select,[contenteditable],.cm-editor,[role="textbox"]')
  )
    return false;
  return (
    !workspace.closest('[hidden],[inert],[aria-hidden="true"]') &&
    !Array.from(
      document.querySelectorAll('[role="dialog"],[role="alertdialog"],[role="menu"],dialog[open]'),
    ).some(
      (node) => !node.contains(workspace) && !node.closest('[hidden],[inert],[aria-hidden="true"]'),
    )
  );
}
