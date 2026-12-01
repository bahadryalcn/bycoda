import { GFM, parser } from "@lezer/markdown";
import { extractChatCitations } from "../../src/features/sessions/model/chatCitation";
import {
  resolveCrewMentions,
  type CrewMentionRefusal,
  type CrewMentionTarget,
} from "../../src/features/sessions/model/crewMentions";
import { readCrewCommand } from "../../src/features/sessions/model/workCommands";
import { ignoredMentionMarkdown } from "../../src/shared/lib/text/ignoredMentionMarkdown";

/** The same outcome, worded for the owner and for the agent. */
export type CrewNote = { owner: string; agent: string };

export const INCOMPLETE_CREW_COMMAND =
  "/crew needs a crew and a request. For example: /crew:release-team Prepare the release.";

export const crewRefusal = (reason: string): CrewNote => ({
  owner: reason,
  agent: `${reason} Nothing was started. Tell the owner, and do not do this work yourself.`,
});

/**
 * A command or skill at the start, with the one space or line break after it. These can stay in
 * the message. Skills can have any name, but a path with another slash or a dot is no command.
 */
const LEADING_COMMAND = /^\s*\/(?:crew:(?:"[^"\r\n]*"|[^\s"]+)|[a-z0-9][\w:-]*)(?:\r\n|\s)/i;
const markdown = parser.configure(GFM);
const CODE = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "HTMLBlock",
  "CommentBlock",
  "Comment",
  "ProcessingInstructionBlock",
  "ProcessingInstruction",
  // Not shown as text: HTML attributes, and the addresses and titles of links.
  "HTMLTag",
  "LinkReference",
  "LinkTitle",
  "URL",
]);

/** Markdown also ends a line at a single CR, but the readers do not. The length stays the same. */
const lineFeeds = (text: string) => text.replace(/\r(?!\n)/g, "\n");

/**
 * Marks code and quotes. The shared rule keeps this the same as for notes, files and servers. The
 * parser adds what only the document's structure shows: indented code, and code and quotes
 * inside lists.
 */
function ignoredText(message: string): Uint8Array {
  const text = lineFeeds(message);
  const ignored = ignoredMentionMarkdown(text);
  // Markdown reads a command as a paragraph, so indented code right after it would not be code.
  // The text after the command is therefore also read on its own.
  const command = LEADING_COMMAND.exec(text)?.[0].length ?? 0;
  for (const start of new Set([0, command]))
    markdown.parse(text.slice(start)).iterate({
      enter(node) {
        const from = start + node.from;
        if (node.name === "QuoteMark") {
          // Only this line. A `Blockquote` node also holds the owner's next line without a `>`.
          const end = text.indexOf("\n", from);
          ignored.fill(1, from, end < 0 ? text.length : end);
          return;
        }
        if (!CODE.has(node.name)) return;
        ignored.fill(1, from, start + node.to);
        return false;
      },
    });
  return ignored;
}

/** The crew `/crew:name` means: its token, or its exact name in any case. */
function commandCrew(name: string, targets: readonly CrewMentionTarget[]): CrewMentionTarget[] {
  const key = name.toLowerCase();
  return targets.filter(
    (target) =>
      target.kind === "crew" &&
      (target.tokens.includes(key) || target.name.trim().toLowerCase() === key),
  );
}

function mentionRefusal(
  { token, reason, choices }: CrewMentionRefusal,
  filesKnown: boolean,
): CrewNote {
  const clear = choices.map((choice) => `@crews:${choice}`).join(" or ");
  if (reason === "file") {
    const why = filesKnown
      ? `@${token} is also a file or folder in this project`
      : `@${token} could not be compared with this project's files`;
    const owner = `${why}, so it started no crew or member. To start one, write ${clear}.`;
    // The owner may mean the file, so the agent goes on with the message.
    return { owner, agent: `${owner} Tell the owner this, and go on with the message.` };
  }
  if (reason === "ambiguous")
    return crewRefusal(
      `@${token} could mean more than one crew or member. To start one, write ${clear}.`,
    );
  if (reason === "limit")
    return crewRefusal(
      `@${token} was not started: one message starts at most five crews and members.`,
    );
  return crewRefusal(
    `@crews:${token} is not a crew or member of this project. It may have been renamed or deleted.`,
  );
}

function readMessage(message: string) {
  // Quoted content is not the owner's words, and it must not supply the command either.
  const text = extractChatCitations(message).text;
  const command = readCrewCommand(message) && readCrewCommand(text);
  const ignored = ignoredText(text);
  // The command's own name mentions nobody.
  if (command) ignored.fill(1, 0, text.trimEnd().length - command.request.length);
  return { text, command, ignored };
}

/** Whether a bare `@name` matches a crew or member, so the project's files must be compared. */
export function namesBareTarget(message: string, targets: readonly CrewMentionTarget[]): boolean {
  const { text, ignored } = readMessage(message);
  return resolveCrewMentions(lineFeeds(text), targets, {
    ignored,
    isFile: () => true,
  }).refused.some(({ reason }) => reason === "file");
}

/**
 * What one message of the owner starts, each target once, and why anything else it names does
 * not start. Every target gets `request`, which never holds the command. `fileNames` comes from
 * `fileMentionNames`; without it, a bare name starts nothing.
 */
export function planCrewStarts(
  message: string,
  targets: readonly CrewMentionTarget[],
  fileNames: ReadonlySet<string> | undefined,
): { targets: CrewMentionTarget[]; request: string; notes: CrewNote[] } {
  const { text, command, ignored } = readMessage(message);
  const request = command ? command.request : text.trim();
  const notes: CrewNote[] = [];
  let first: CrewMentionTarget | undefined;
  if (command) {
    if (!command.crew || !request)
      return { targets: [], request, notes: [crewRefusal(INCOMPLETE_CREW_COMMAND)] };
    const matches = commandCrew(command.crew, targets);
    if (matches.length === 1) first = matches[0];
    else
      notes.push(
        crewRefusal(
          matches.length
            ? `More than one crew is named ${command.crew}. Use one of these: ${matches.map(({ token }) => `/crew:${token}`).join(", ")}.`
            : `This project has no crew named ${command.crew}.`,
        ),
      );
  }
  const { found, refused } = resolveCrewMentions(lineFeeds(text), targets, {
    ignored,
    first,
    isFile: (token) => !fileNames || fileNames.has(token),
  });
  notes.push(...refused.map((refusal) => mentionRefusal(refusal, !!fileNames)));
  return { targets: found, request, notes };
}
