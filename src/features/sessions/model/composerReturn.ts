import {
  attachmentDraftTokens,
  attachmentTokens,
  findTokens,
  rewriteTokenMatches,
} from "./attachmentTokens";
import { providerCommand, skillInvocationTokens } from "../../skills/public/commandText";
import {
  chatCitationToken,
  extractChatCitations,
  withChatCitations,
  type ComposerCitation,
} from "./chatCitation";
import { findCitationTokens } from "./citationTokens";
import type { LastTurnRecall } from "./editLastTurn";
import type { Attachment } from "./session";
import { parseShellCommand } from "./shellRun";
import { readCrewCommand } from "./workCommands";

/** An id is one upload. A path can hold a newer version, so there the content must match too. */
function sameFile(a: Attachment, b: Attachment): boolean {
  if (a.kind !== b.kind) return false;
  return (
    a.id === b.id ||
    (!!a.path &&
      a.path === b.path &&
      a.hostEnvironmentId === b.hostEnvironmentId &&
      a.size === b.size &&
      // With data on one side only, the file on disk may be newer.
      (a.data || "") === (b.data || "") &&
      !a.missing === !b.missing)
  );
}

/** Adds one message's files that no earlier message has, and returns where each one is. */
function placeFiles(all: Attachment[], files: readonly Attachment[]): number[] {
  const earlier = all.length;
  return files.map((file) => {
    const at = all.findIndex((item, index) => index < earlier && sameFile(item, file));
    if (at < 0) return all.push(file) - 1;
    const kept = all[at];
    // The available copy wins. The name and size stay, because the earlier text's tokens use them.
    if (kept.missing && !file.missing) all[at] = { ...file, name: kept.name, size: kept.size };
    return at;
  });
}

/** Like `placeFiles`. An edited copy under the same id is another citation and gets its own id. */
function placeCitations(all: ComposerCitation[], citations: readonly ComposerCitation[]): number[] {
  const earlier = all.slice();
  return citations.map((citation) => {
    const at = earlier.findIndex((item) => item.id === citation.id);
    if (at < 0) return all.push(citation) - 1;
    if (JSON.stringify(earlier[at]) === JSON.stringify(citation)) return at;
    return all.push({ ...citation, id: crypto.randomUUID() }) - 1;
  });
}

/**
 * Several stored messages as one, in order, with an empty line between their texts. Every message
 * numbers its own `[image1]`, `[file1]` and `[quote1]`, so the tokens are renumbered and still
 * name their own item. An item that an earlier message has is not added again. Nothing else is
 * left out, not even above the file limit: sending checks that limit. The first message's text
 * never changes.
 */
export function joinMessages(messages: readonly LastTurnRecall[]): LastTurnRecall {
  const attachments: Attachment[] = [];
  const citations: ComposerCitation[] = [];
  const texts: string[] = [];
  messages.forEach((message, position) => {
    const own = extractChatCitations(message.text);
    const files = message.attachments;
    const fileAt = placeFiles(attachments, files);
    const citationAt = placeCitations(citations, own.citations);
    let text = own.text;
    if (position > 0) {
      const ownDrafts = attachmentDraftTokens(files);
      const drafts = attachmentDraftTokens(attachments);
      const compact = attachmentTokens(attachments);
      text = rewriteTokenMatches(text, findTokens(text, files), ({ token, index }) => {
        const at = fileAt[index];
        if (token === ownDrafts[index]) return drafts[at];
        // A named reference goes by the file's id, not by its number.
        const named = token.includes("; ref=") && attachments[at].id === files[index].id;
        return named ? token : compact[at];
      });
      text = rewriteTokenMatches(
        text,
        findCitationTokens(text, own.citations.length),
        ({ index }) => chatCitationToken(citationAt[index]),
      );
    }
    if (text.trim()) texts.push(text);
  });
  return { text: withChatCitations(texts.join("\n\n"), citations), attachments };
}

/** A text field has only `\n`. Citations are encoded data, so only the words change. */
function readMessage(message: LastTurnRecall) {
  const { text, citations } = extractChatCitations(message.text);
  return { text: text.replace(/\r\n?/g, "\n"), citations, attachments: message.attachments };
}

type Message = ReturnType<typeof readMessage>;

/**
 * Whether the text starts with a shell line or a command, whatever follows it. OMP reads every
 * first word as a command, so its answer covers the other providers and bycoda's own commands.
 * Only a quoted crew name can also have a slash.
 */
function startsWithAnyCommand(text: string): boolean {
  const start = text.trimStart();
  return (
    // Without the rest, neither the length limit nor an empty command hides a shell line.
    parseShellCommand(`${start.slice(0, 2)}x`) !== undefined ||
    /^\/(?:\s|$)/.test(start) ||
    providerCommand(text, "omp", undefined) !== "no" ||
    readCrewCommand(text) !== null
  );
}

/**
 * The text with the first character of its leading command, and of every skill it names, as
 * inline code: `!ls` becomes `` `!`ls ``. A command has to start the message. A skill name works
 * anywhere and for the whole message. Codex reads `$name` itself, also after a `\` and in code, so
 * the character must be apart from the name.
 */
function withoutCommands(text: string): string {
  // Without a letter it is an amount such as `$5`.
  const skills = skillInvocationTokens(text).filter((token) => /[A-Za-z]/.test(token.name));
  const starts = new Set(skills.map((token) => token.start));
  if (startsWithAnyCommand(text)) starts.add(text.length - text.trimStart().length);
  let out = "";
  let at = 0;
  for (const start of [...starts].sort((a, b) => a - b)) {
    // Two backticks in a row would not end the code.
    const gap = text[start + 1] === "`" ? " " : "";
    out += `${text.slice(at, start)}\`${text[start]}\`${gap}`;
    at = start + 1;
  }
  return out + text.slice(at);
}

/**
 * The length of `text` in the draft's own spelling if the draft starts with that message: its
 * words, then nothing or an empty line, and its files and citations first.
 */
function leadingLength(text: string, message: Message, draft: Message): number | undefined {
  if (
    !text.trim() ||
    !message.attachments.every((file, index) => {
      const own = draft.attachments[index];
      return !!own && sameFile(file, own);
    }) ||
    !message.citations.every(
      (citation, index) => JSON.stringify(citation) === JSON.stringify(draft.citations[index]),
    )
  )
    return undefined;
  const spell = ({ attachments }: Message, value: string) => {
    const tokens = attachmentTokens(attachments);
    const matches = findTokens(value, attachments);
    return {
      tokens,
      matches,
      text: rewriteTokenMatches(value, matches, ({ index }) => tokens[index]),
    };
  };
  const expected = spell(message, text).text;
  const held = spell(draft, draft.text);
  if (held.text !== expected && !held.text.startsWith(`${expected}\n\n`)) return undefined;
  let added = 0;
  for (const match of held.matches) {
    if (match.start + added >= expected.length) break;
    added += held.tokens[match.index].length - match.token.length;
  }
  return expected.length - added;
}

export type ReturnedMessage = LastTurnRecall & {
  /** Where the returned text ends in the visible text, without citation data. */
  caret: number;
  /** A command or skill in the returned text no longer runs; the owner should be told. */
  changed: boolean;
};

/**
 * A message that returns to a composer, followed by what the composer already holds. If the draft
 * already starts with that message, the draft stays as it is. One Send covers both, so unless the
 * draft is empty (no text, files or citations), commands and skills in the returned text stay
 * visible as text but do not run. Besides line endings, this is the only change to that text.
 */
export function joinReturnedMessage(
  returned: LastTurnRecall,
  draft: LastTurnRecall,
): ReturnedMessage {
  const message = readMessage(returned);
  const own = readMessage(draft);
  const store = (value: Message, text = value.text): LastTurnRecall => ({
    text: withChatCitations(text, value.citations),
    attachments: value.attachments,
  });
  const inert = withoutCommands(message.text);
  for (const text of [inert, message.text]) {
    const caret = leadingLength(text, message, own);
    if (caret === undefined) continue;
    const attachments = [...own.attachments];
    // Only brings back files that the draft's copy is missing.
    placeFiles(attachments, message.attachments);
    return { ...store({ ...own, attachments }), caret, changed: false };
  }
  const empty = !own.text.trim() && !own.attachments.length && !own.citations.length;
  const text = empty ? message.text : inert;
  return {
    ...joinMessages([store(message, text), store(own)]),
    caret: text.trim() ? text.length : 0,
    changed: text !== message.text,
  };
}
