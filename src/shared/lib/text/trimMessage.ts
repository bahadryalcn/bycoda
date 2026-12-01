/**
 * A typed message without blank lines at its start and whitespace at its end. Spaces before the
 * first words go too, unless they make that line indented code: the Host starts nothing in code.
 */
export function trimMessage(text: string): string {
  return trimMessageStart(text).trimEnd();
}

/** The message after its leading command. One space or line break only separates the two. */
export function messageAfterCommand(rest: string): string {
  return trimMessageStart(rest.replace(/^(?:\r\n|\s)/, ""));
}

function trimMessageStart(text: string): string {
  const message = text.replace(/^(?:[^\S\r\n]*(?:\r\n?|\n))+/, "");
  return /^(?: {4}| {0,3}\t)/.test(message) ? message : message.trimStart();
}
