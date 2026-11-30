import { createHash } from "node:crypto";
import type { CrewDefinition, SavedCrewAgent } from "../../src/features/crews/public/handles";
import { fileReferences, hasFileReference } from "../../src/features/files/model/fileMentions";
import { findWorkItemMentions } from "../../src/features/inbox/model/workItemRefs";
import { noteReferences, noteSlugsInText } from "../../src/features/notes/noteContext";
import { extractChatCitations } from "../../src/features/sessions/model/chatCitation";
import {
  crewMentionTargets,
  delegationNote,
  findCrewMentions,
  type CrewMentionTarget,
} from "../../src/features/sessions/model/crewMentions";
import { consumeDelegationCommand } from "../../src/features/sessions/model/delegationCommands";
import { findServerMentionIds } from "../../src/features/sessions/model/serverMentionIds";
import type { HarnessId } from "../../src/features/sessions/model/session";
import { consumeWorkCommand } from "../../src/features/sessions/model/workCommands";
import { nativeCommandPrompt } from "../../src/integrations/harness/core/nativeCommands";
import { errorText } from "../../src/shared/lib/errors";
import { isProjectlessScope } from "./projectless-scope";

/** A message the owner wrote. `id` stays the same when the same queued message is sent again. */
export type OwnerMessage = { id: string; text: string };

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

/** What the owner's text names that the agent looks up itself: work items and saved servers. */
export function namedReferences(text: string): string[] {
  const own = prose(text);
  const items = findWorkItemMentions(own).map((mention) => mention.raw);
  const servers = findServerMentionIds(own);
  return [
    ...(items.length
      ? [
          `Referenced work items: ${items.join(", ")}. Read their details with the inbox tools when you need them.`,
        ]
      : []),
    ...(servers.length
      ? [`Saved server references (resolve by id using servers.get): ${servers.join(", ")}`]
      : []),
  ];
}

/**
 * Acts on what the owner's text refers to. Each call returns context for after the message, or
 * an empty text. It is data: skills and commands named inside it are never run.
 */
export type MessageReferences = {
  notes(text: string): Promise<string>;
  files(text: string, cwd: string): Promise<string>;
  /** Hands the message to each crew and member it names; one message starts each work once. */
  crews(message: OwnerMessage, session: { id: string; projectId: string }): Promise<string>;
};

type ReferencedNote = { id: string; title: string; body: string };

export function createMessageReferences(ports: {
  noteBySlug(slug: string): Promise<ReferencedNote | null>;
  files(cwd: string): Promise<string[]>;
  crewLibrary(
    projectId: string,
  ): Promise<{ agents: SavedCrewAgent[]; definitions: CrewDefinition[] }>;
  /** Starts the work and returns its task or run id. */
  delegate(
    target: CrewMentionTarget,
    input: { projectId: string; sessionId: string; prompt: string; requestId: string },
  ): Promise<string | undefined>;
}): MessageReferences {
  return {
    async crews(message, session) {
      const prompt = prose(message.text).trim();
      if (!hasFileReference(prompt) || isProjectlessScope(session.projectId)) return "";
      const targets = crewMentionTargets({
        ...(await ports.crewLibrary(session.projectId)),
        memberAsk: true,
      });
      const notes: string[] = [];
      for (const target of findCrewMentions(prompt, targets)) {
        // `crews.start` takes 64 plain characters at most.
        const requestId = `mention-${createHash("sha256")
          .update(JSON.stringify([session.id, message.id, target.kind, target.id]))
          .digest("hex")
          .slice(0, 40)}`;
        try {
          const reference = await ports.delegate(target, {
            projectId: session.projectId,
            sessionId: session.id,
            prompt,
            requestId,
          });
          notes.push(delegationNote(target, reference));
        } catch (error) {
          // The message is already accepted, so the agent passes the failure on.
          notes.push(
            `Could not delegate to @${target.token}: ${errorText(error)}. Tell the owner and do not start this work yourself.`,
          );
        }
      }
      return notes.join("\n");
    },
    async notes(text) {
      const found: ReferencedNote[] = [];
      for (const slug of noteSlugsInText(prose(text))) {
        const note = await ports.noteBySlug(slug);
        if (note && !found.some((entry) => entry.id === note.id)) found.push(note);
      }
      return noteReferences(found);
    },
    async files(text, cwd) {
      const own = prose(text);
      return hasFileReference(own) ? fileReferences(own, await ports.files(cwd)) : "";
    },
  };
}

/** The prepared message followed by what it refers to. */
export function withReferences(prompt: string, references: string[]): string {
  const found = references.filter(Boolean);
  return found.length
    ? [prompt.trimEnd(), ...found.map((reference) => `---\n${reference}`)].join("\n\n")
    : prompt;
}
