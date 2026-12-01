import { createHash } from "node:crypto";
import type { CrewDefinition, SavedCrewAgent } from "../../src/features/crews/public/handles";
import { hasFileReference } from "../../src/features/files/model/fileMentions";
import { extractChatCitations } from "../../src/features/sessions/model/chatCitation";
import { writtenByAgent } from "../../src/features/sessions/model/agentText";
import {
  crewMentionTargets,
  delegationNote,
  resolveCrewMentions,
  type CrewMentionRefusal,
  type CrewMentionTarget,
} from "../../src/features/sessions/model/crewMentions";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
import type { Block } from "../../src/features/sessions/model/session";
import { isSessionErrorBlock } from "../../src/features/sessions/model/sessionIssue";
import {
  isOwnerStopNotice,
  isTurnInterruptionNotice,
} from "../../src/features/sessions/model/turnInterruption";
import { readCrewCommand } from "../../src/features/sessions/model/workCommands";
import { errorText } from "../../src/shared/lib/errors";
import type { MessageReferences, OwnerMessage } from "./owner-message";
import { isProjectlessScope } from "./projectless-scope";

type CrewLibrary = { agents: SavedCrewAgent[]; definitions: CrewDefinition[] };
type Start = { target: CrewMentionTarget; prompt: string };

/** The task or run that was started; `waiting` says why it has not begun yet. */
export type CrewStart = { id?: string; waiting?: string };

const prose = (text: string) => extractChatCitations(text).text;

/**
 * A retry sends a failed run's messages again under a new id, joined into one text. This returns
 * the messages as they were first sent, so work they started is found and not started again.
 * `blocks` ends with the run that `message` started.
 */
function originalMessages(
  message: OwnerMessage,
  blocks: readonly Block[],
  sessionId: string,
): OwnerMessage[] {
  const current = executionUserIndex(blocks);
  // Only a message that starts a run can be a retry; a steer joins a run.
  if (current < 0 || blocks.slice(current + 1).some((block) => block.role === "user"))
    return [message];
  const earlier = blocks.slice(0, current);
  const start = executionUserIndex(earlier);
  if (start < 0) return [message];
  const run = earlier.slice(start);
  const failed = run.findLastIndex(
    (block) =>
      isSessionErrorBlock(block) || isOwnerStopNotice(block) || isTurnInterruptionNotice(block),
  );
  const recovered = run
    .slice(failed + 1)
    .some((block) => block.role === "assistant" && block.text.trim());
  const sent = run.filter(
    (block) =>
      block.role === "user" && !block.draft && !block.internal && !block.questionAnswers?.length,
  );
  if (
    failed < 0 ||
    recovered ||
    sent.some((block) => writtenByAgent(block) || block.ciContext) ||
    sent.map((block) => block.text.trim()).join("\n\n") !== message.text.trim()
  )
    return [message];
  // A drained row's block is named after the drain; its work is named after the row.
  const drained = `queue-drain:${sessionId}:`;
  const originals = sent.map((block) => ({
    id: block.id.startsWith(drained) ? block.id.slice(drained.length) : block.id,
    text: block.text,
  }));
  return originals.length === 1 ? originalMessages(originals[0]!, earlier, sessionId) : originals;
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

function refusalText({ token, reason, choices }: CrewMentionRefusal): string {
  if (reason === "ambiguous")
    return `@${token} could mean more than one crew or member. Use one of these: ${choices.map((choice) => `@crews:${choice}`).join(", ")}.`;
  if (reason === "limit")
    return `@${token} was not started: one message starts at most five crews and members.`;
  return `@crews:${token} is not a crew or member of this project. It may have been renamed or deleted.`;
}

/**
 * Starts the crews and members the owner's message names, with `/crew:name` or a mention. The
 * message is already accepted, so nothing here may fail it. Returns what the agent should know;
 * `notify` shows the owner the same outcome.
 */
export function createOwnerCrews(ports: {
  library(projectId: string): Promise<CrewLibrary>;
  blocks(sessionId: string): Promise<readonly Block[]>;
  delegate(
    target: CrewMentionTarget,
    input: { projectId: string; sessionId: string; prompt: string; requestId: string },
  ): Promise<CrewStart>;
  notify?(sessionId: string, text: string): void;
}): MessageReferences["crews"] {
  return async (message, session) => {
    const command = readCrewCommand(message.text);
    const named = hasFileReference(prose(message.text));
    if (!command && !named) return "";
    const notes: string[] = [];
    const report = (owner: string, agent = `${owner} Nothing was started for it.`) => {
      notes.push(agent);
      ports.notify?.(session.id, owner);
    };
    const refuse = (reason: string) =>
      report(
        reason,
        `${reason} Nothing was started. Tell the owner, and do not do this work yourself.`,
      );

    if (command && (!command.crew || !command.request)) {
      refuse(
        "/crew needs a crew and a request. For example: /crew:release-team Prepare the release.",
      );
      return notes.join("\n");
    }
    const surelyNamed = !!command || /(^|\s)@crews:\S/i.test(prose(message.text));
    if (isProjectlessScope(session.projectId)) {
      if (surelyNamed) refuse("Crews work in a project, and this chat has none.");
      return notes.join("\n");
    }

    let targets: CrewMentionTarget[];
    let blocks: readonly Block[];
    try {
      const library = await ports.library(session.projectId);
      targets = crewMentionTargets({ ...library, memberAsk: true });
      blocks = await ports.blocks(session.id);
    } catch (error) {
      if (surelyNamed) refuse(`The project's crews could not be read: ${errorText(error)}`);
      else console.warn("Could not read the crews a message may name:", error);
      return notes.join("\n");
    }

    const planning = blocks[executionUserIndex(blocks)]?.intent === "plan";
    const originals = originalMessages(message, blocks, session.id);
    const repeated = originals[0] !== message;
    for (const original of originals) {
      const text = prose(original.text).trim();
      const starts: Start[] = [];
      const own = readCrewCommand(original.text) && readCrewCommand(text);
      if (own?.crew && own.request) {
        const matches = commandCrew(own.crew, targets);
        if (matches.length === 1) starts.push({ target: matches[0]!, prompt: own.request });
        else if (matches.length)
          refuse(
            `More than one crew is named ${own.crew}. Use one of these: ${matches.map(({ token }) => `/crew:${token}`).join(", ")}.`,
          );
        else refuse(`This project has no crew named ${own.crew}.`);
      }
      const mentions = resolveCrewMentions(text, targets);
      for (const refusal of mentions.refused) refuse(refusalText(refusal));
      for (const target of mentions.found)
        if (!starts.some((start) => start.target.id === target.id))
          starts.push({ target, prompt: text });

      if (planning && starts.length) {
        refuse("Crews and members do not start in Plan mode.");
        continue;
      }
      for (const { target, prompt } of starts) {
        // `crews.start` takes 64 plain characters at most.
        const requestId = `mention-${createHash("sha256")
          .update(JSON.stringify([session.id, original.id, target.kind, target.id]))
          .digest("hex")
          .slice(0, 40)}`;
        try {
          const started = await ports.delegate(target, {
            projectId: session.projectId,
            sessionId: session.id,
            prompt,
            requestId,
          });
          const note = delegationNote(target, started.id);
          const again = repeated
            ? " An earlier copy of this message may have started it already. It did not start twice."
            : "";
          if (started.waiting)
            report(
              `${target.name} is waiting to start. ${started.waiting} Follow or stop it on the Work board.${again}`,
              `${note} It has not begun yet: ${started.waiting} It starts by itself, so do not start it again.${again}`,
            );
          else
            report(
              `${target.name} has this request. Follow, open or stop it on the Work board.${again}`,
              `${note}${again}`,
            );
        } catch (error) {
          report(
            `${target.name} could not start: ${errorText(error)}`,
            `Could not delegate to @${target.token}: ${errorText(error)}. Tell the owner and do not start this work yourself.`,
          );
        }
      }
    }
    return notes.join("\n");
  };
}
