/**
 * A typed message without blank lines at its start and whitespace at its end. Spaces before the
 * first words go too, unless they make that line indented code: the Host starts nothing in code.
 */
export function trimMessage(text: string): string {
  const message = text.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
  return /^(?: {4}| {0,3}\t)/.test(message) ? message : message.trimStart();
}
