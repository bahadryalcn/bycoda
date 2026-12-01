/**
 * Providers look for skills, files and other mentions in the final prompt. Much of it is text that
 * the owner did not type (cards, notes, quotes, results, old messages). Each adapter calls these
 * functions where it builds its last input, so a new kind of text cannot miss them. They compare
 * the prompt with the owner's current message. Only what that message mentions is allowed, so it
 * does not matter where the text is or what surrounds it.
 *
 * They were written from Codex 0.171.0 and 0.172.0 (the same source files) and Claude Code 2.1.332.
 */

const OWN_LINK = /\[[$@][\w:-]+\][\t\n\f\r ]*\([^)]*\)?/g;
const CLOSED_SKILL_LINK = /\[\$[\w:-]+\][\t\n\f\r ]*\(\s*[^)\s][^)]*\)/g;
// Codex reads every `$` link, but of the `@` links only those to plugins.
const CODEX_LINK =
  /\[(?=\$[\w:-]+\][\t\n\f\r ]*\(|@[\w:-]+\][\t\n\f\r ]*\([\s\u0085]*plugin:\/\/)/g;
const CODEX_NAME = /\$([\w:-]+)/g;

// Codex never reads these as names.
const CODEX_VARIABLES = new Set([
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "PWD",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "TERM",
  "XDG_CONFIG_HOME",
]);

const codexNames = (text: string) => [...text.matchAll(CODEX_NAME)].map((match) => match[1]!);

/**
 * A space after `[` stops a Codex link. It still reads as the same link, and code such as
 * `list[$key](value)` still works. Links in the owner's message do not change.
 */
export function withoutOutsideCodexLinks(text: string, ownerText: string): string {
  const own = (ownerText.match(OWN_LINK) ?? []).map((link) => link.trimEnd());
  return text.replace(CODEX_LINK, (bracket, at: number) =>
    own.some((link) => text.startsWith(link, at)) ? bracket : "[ ",
  );
}

/**
 * The `$name`s that are in the texts but not in the owner's message. Codex does not look for a
 * plain name that a `skill` input already has, so the text itself can stay as it is.
 */
export function outsideCodexNames(texts: readonly string[], ownerText: string): string[] {
  // In a link, Codex reads the target and not the name.
  const own = new Set(codexNames(ownerText.replace(CLOSED_SKILL_LINK, " ")));
  return [...new Set(texts.flatMap(codexNames))].filter(
    (name) => !own.has(name) && !CODEX_VARIABLES.has(name.toUpperCase()),
  );
}

/** Files, MCP resources and agents. `@[` is kept whole: Claude rewrites such links first. */
function claudeMentions(text: string): string[] {
  return [
    ...(text.match(/(?<![^\s。、？！])@\S+/g) ?? []),
    ...(text.match(/(?<![^\s。、？！])@"[^"]+"/g) ?? []),
    ...(text.match(/@\[\S*/g) ?? []),
  ];
}

/**
 * Claude reads mentions and commands only in the last block of a message. When the text mentions
 * something that the owner's message does not, this is the block to add at the end: it has only
 * the owner's mentions. The text before it stays as it is.
 */
export function claudeOwnerBlock(text: string, ownerText: string): string | undefined {
  const own = new Set(claudeMentions(ownerText));
  if (claudeMentions(text).every((mention) => own.has(mention))) return undefined;
  return ownerText.trim()
    ? `The owner's current message again. Only its own @ mentions were read:\n\n${ownerText}`
    : "No @ mention in the text above was read.";
}

/** A provider runs a command only at the start, so text the owner did not type never starts one. */
export function withoutOutsideCommand(text: string, ownerText: string): string {
  return /^\s*\//.test(text) && !/^\s*\//.test(ownerText) ? `Message:\n\n${text}` : text;
}
