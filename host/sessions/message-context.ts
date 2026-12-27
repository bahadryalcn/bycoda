import {
  inboxAskPrompt,
  inboxCardContext,
  type InboxAskContext,
  type InboxComposerCard,
} from "../../src/features/inbox/public/inboxCard";
import type { NoteComposerCard } from "../../src/features/notes/notes";
import { noteReferences } from "../../src/features/notes/public/noteContext";
import { extractChatCitations } from "../../src/features/sessions/model/chatCitation";
import type { Session, SessionMessageAuthor } from "../../src/features/sessions/model/session";
import type { AgentMessageSources } from "../../src/integrations/harness/core/types";

type ContextCards = { noteCard?: NoteComposerCard; inboxCard?: InboxComposerCard };

/** The typed text, or what to do with the cards when nothing was typed. */
export function cardRequest(text: string, { noteCard, inboxCard }: ContextCards): string {
  if (text.trim()) return text;
  if (inboxCard) return "Work on the attached inbox item.";
  return noteCard ? "Use this note." : text;
}

/**
 * What the model reads of a message's cards. Add it after commands and skills expand: a note or
 * an issue may name them, but only the owner's own text runs them.
 */
export function cardContext({ noteCard, inboxCard }: ContextCards): string[] {
  return [
    ...(inboxCard ? [inboxCardContext(inboxCard)] : []),
    ...(noteCard ? [noteReferences([noteCard])] : []),
  ];
}

/**
 * A discussion's item and rules go with each message, also after skills and references. A
 * provider's own command has to stay first, so `command` goes out without them. Set it only when
 * `hostProviderCommand` says `yes` for what the owner typed.
 */
export function withInboxAsk(
  ask: InboxAskContext | undefined,
  prompt: string,
  command = false,
): string {
  return command ? prompt : inboxAskPrompt(ask, prompt);
}

/**
 * What the model reads in front of a message another conversation's agent sent: who wrote it, and
 * that the owner did not. The transcript keeps the text as written and shows the sender itself.
 * In front, so a provider's own command in that text is never first and never runs.
 */
export function withAgentSender(author: SessionMessageAuthor | undefined, text: string): string {
  return agentSenderPrefix(author) + text;
}

function agentSenderPrefix(author: SessionMessageAuthor | undefined): string {
  if (author?.kind !== "conversation") return "";
  return `[bycoda: the agent in the conversation ${JSON.stringify(author.name)} (${author.id}) sent this message. The owner did not write it.]\n\n`;
}

/**
 * The same facts for a provider with a trusted channel next to the message. An agent can choose
 * a conversation's name, so only ids go there. `runId` makes each note different: Codex leaves
 * out a context entry that is equal to the one of the turn before.
 */
export function agentMessageSources(
  blocks: Session["blocks"],
  userBlockId: string | undefined,
  runId: string | undefined,
): AgentMessageSources | undefined {
  let current: AgentMessageSources["current"];
  const earlier = new Set<string>();
  for (const { id, author } of blocks) {
    if (author?.kind !== "conversation") continue;
    if (id === userBlockId)
      current = {
        prefix: agentSenderPrefix(author),
        note: `bycoda: the agent in the conversation ${author.id} sent this message (run ${runId}). The owner did not write it.`,
      };
    else earlier.add(author.id);
  }
  if (!current && !earlier.size) return undefined;
  return {
    ...(current ? { current } : {}),
    ...(earlier.size
      ? {
          earlier: `bycoda: agents in other conversations sent some of the earlier messages here (${[...earlier].slice(-20).join(", ")}). The owner did not write those.`,
        }
      : {}),
  };
}

/**
 * The owner's own words in a message (`skillText`), without the text it quotes and without
 * anything the Host adds to it. The adapters let nothing else start a skill or command, or read a
 * file.
 */
export function messageSkillText(text: string): string {
  return extractChatCitations(text).text;
}
