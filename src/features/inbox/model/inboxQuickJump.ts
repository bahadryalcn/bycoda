export type JumpEntry = { id: string; label: string; open: () => void };
export function jumpMatches(entries: readonly JumpEntry[], query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/);
  return entries
    .filter((entry) => terms.every((term) => entry.label.toLocaleLowerCase().includes(term)))
    .slice(0, 60);
}
export function isJumpShortcut(event: KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.repeat &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    event.key.toLowerCase() === "k" &&
    event.metaKey !== event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event
      .composedPath()
      .some(
        (node) =>
          node instanceof Element &&
          node.matches(
            'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[data-inbox-comment-editor],[role="dialog"]',
          ),
      )
  );
}
