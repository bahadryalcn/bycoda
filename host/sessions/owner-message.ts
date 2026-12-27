import {
  type WorkItemMention,
  type WorkItemRead,
} from "../../src/features/inbox/model/workItemRefs";
import { extractChatCitations } from "../../src/features/sessions/model/chatCitation";
import { consumeDelegationCommand } from "../../src/features/sessions/model/delegationCommands";
import type { HarnessId, Session } from "../../src/features/sessions/model/session";
import { consumeWorkCommand } from "../../src/features/sessions/model/workCommands";
import { nativeCommandPrompt } from "../../src/integrations/harness/core/nativeCommands";
import {
  resolveFiles,
  resolveMailMentions,
  resolveNoteImages,
  resolveNotes,
  resolveServers,
  resolveWorkItems,
  type ReferencedImages,
  type ReferencedNote,
  type ServerCheck,
} from "./message-references";
import type { NoteImageFile } from "../notes/note-assets";

/** A message the owner wrote. `id` stays the same when the same queued message is sent again. */
export type OwnerMessage = { id: string; text: string };

/** The chat a message is sent in. `cwd` is the folder the provider works in. */
export type MessageChat = Pick<Session, "id" | "cwd" | "harness"> & { projectId: string };

/**
 * What the provider gets for a command the owner typed; any other text stays as it is.
 * Only for the owner's own text: another agent's message must never start work this way.
 */
export function expandOwnerCommand(text: string, intent?: string, harness?: HarnessId): string {
  const delegation = consumeDelegationCommand(text);
  if (delegation) return delegation.prompt || text;
  // A plan turn investigates; it creates no work.
  const work = intent === "plan" ? undefined : consumeWorkCommand(text)?.prompt;
  return work || (harness ? nativeCommandPrompt(harness, text) : text);
}

// Quoted content and file snapshots are not the owner's words.
const prose = (text: string) => extractChatCitations(text).text;

/** The chat whose message names crews. Once `isCurrent` is false, nothing more may start. */
export type CrewChat = {
  id: string;
  projectId: string;
  cwd: string;
  isCurrent(): boolean;
  /** Settles when a crew may change the folder; rejects when the message was stopped. */
  beforeWork?(): Promise<void>;
};

/**
 * Acts on what the owner's text refers to. Each call returns context for after the message, or
 * an empty text. It is data: skills and commands named inside it are never run.
 */
export type MessageReferences = {
  notes(text: string): Promise<string>;
  /** The images of the named notes; `attached` counts the files the message already has. */
  noteImages(text: string, attached: number): Promise<ReferencedImages>;
  files(text: string, cwd: string): Promise<string>;
  /** Says which of the named saved servers exist. */
  servers(text: string, session: { id: string; cwd: string }, stop: AbortSignal): Promise<string>;
  /** The details of the named work items. `stop` ends the read when nobody needs it any more. */
  workItems(text: string, chat: MessageChat, stop: AbortSignal): Promise<string>;
  /** Hands the message to each crew and member it names; one message starts each work once. */
  crews(message: OwnerMessage, chat: CrewChat): Promise<string>;
};

export function createMessageReferences(ports: {
  noteBySlug(slug: string): Promise<ReferencedNote | null>;
  noteImage(asset: string): Promise<NoteImageFile>;
  files(cwd: string): Promise<{ paths: string[]; complete: boolean }>;
  checkServer(
    id: string,
    session: { id: string; cwd: string },
    stop: AbortSignal,
  ): Promise<ServerCheck>;
  readMail?(refs: string[], chat: MessageChat, stop: AbortSignal): Promise<unknown>;
  readWorkItems(
    mentions: WorkItemMention[],
    chat: MessageChat,
    stop: AbortSignal,
  ): Promise<WorkItemRead[]>;
}): Omit<MessageReferences, "crews"> {
  return {
    notes: (text) => resolveNotes(prose(text), ports.noteBySlug),
    noteImages: (text, attached) =>
      resolveNoteImages(prose(text), attached, {
        bySlug: ports.noteBySlug,
        image: ports.noteImage,
      }),
    files: (text, cwd) => resolveFiles(prose(text), cwd, ports.files),
    servers: (text, session, stop) =>
      resolveServers(prose(text), (id) => ports.checkServer(id, session, stop)),
    workItems: async (text, chat, stop) => {
      const own = prose(text);
      const details = await Promise.all([
        resolveWorkItems(own, (mentions) => ports.readWorkItems(mentions, chat, stop)),
        resolveMailMentions(
          own,
          (refs) => ports.readMail?.(refs, chat, stop) ?? Promise.resolve(null),
        ),
      ]);
      return details.filter(Boolean).join("\n\n");
    },
  };
}

const CURRENT_CHECK_MS = 100;

/**
 * Reads what only other programs can answer, all at the same time. Gives `null` soon after
 * `current` turns false: the message is not sent any more, so nothing else may happen for it.
 * It can take seconds, so call it outside every database scope and session operation.
 */
export async function readOutsideReferences(
  lookup: Pick<MessageReferences, "servers" | "workItems">,
  text: string,
  chat: MessageChat,
  current: () => boolean,
): Promise<{ servers: string; workItems: string } | null> {
  if (!current()) return null;
  const stop = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  // A turn can be stopped in many places. Asking the turn itself cannot miss one.
  const ended = new Promise<null>((resolve) => {
    timer = setInterval(() => {
      if (!current()) resolve(null);
    }, CURRENT_CHECK_MS);
  });
  try {
    const found = await Promise.race([
      Promise.all([
        lookup.servers(text, { id: chat.id, cwd: chat.cwd }, stop.signal),
        lookup.workItems(text, chat, stop.signal),
      ]),
      ended,
    ]);
    return found && current() ? { servers: found[0], workItems: found[1] } : null;
  } finally {
    clearInterval(timer);
    stop.abort();
  }
}

/** The prepared message followed by what it refers to. */
export function withReferences(prompt: string, references: string[]): string {
  const found = references.filter(Boolean);
  return found.length
    ? [prompt.trimEnd(), ...found.map((reference) => `---\n${reference}`)].join("\n\n")
    : prompt;
}
