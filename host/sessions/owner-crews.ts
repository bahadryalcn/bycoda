import { createHash } from "node:crypto";
import type { CrewDefinition, SavedCrewAgent } from "../../src/features/crews/public/handles";
import { fileMentionNames, hasFileReference } from "../../src/features/files/model/fileMentions";
import { extractChatCitations } from "../../src/features/sessions/model/chatCitation";
import { writtenByAgent } from "../../src/features/sessions/model/agentText";
import { joinMessages } from "../../src/features/sessions/model/composerReturn";
import {
  crewMentionTargets,
  delegationNote,
  type CrewMentionTarget,
} from "../../src/features/sessions/model/crewMentions";
import { userBlockRecall } from "../../src/features/sessions/model/editLastTurn";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
import type { Block } from "../../src/features/sessions/model/session";
import { currentWorkFiles } from "../attachments/work-attachments";
import { isSessionErrorBlock } from "../../src/features/sessions/model/sessionIssue";
import {
  isOwnerStopNotice,
  isTurnInterruptionNotice,
} from "../../src/features/sessions/model/turnInterruption";
import { readCrewCommand } from "../../src/features/sessions/model/workCommands";
import { errorText } from "../../src/shared/lib/errors";
import { trimMessage } from "../../src/shared/lib/text/trimMessage";
import { CrewRequestConflictError } from "../crews/crew-request-conflict";
import { operatorRequest } from "../operator/operator-text";
import {
  crewRefusal,
  INCOMPLETE_CREW_COMMAND,
  namesBareTarget,
  planCrewStarts,
  type CrewNote,
} from "./crew-plan";
import type { MessageReferences, OwnerMessage } from "./owner-message";
import { isProjectlessScope } from "./projectless-scope";

type CrewLibrary = { agents: SavedCrewAgent[]; definitions: CrewDefinition[] };

/** The task or run that was started; `waiting` says why it has not begun yet. */
export type CrewStart = { id?: string; waiting?: string };

const prose = (text: string) => extractChatCitations(text).text;

/**
 * The first of these messages as the crew step got it, if `text` is what Retry sends for them.
 * The app numbers their file and quote tokens again; the phone only joins the texts. With
 * Operator on, the engine removes its command, which the blocks keep. Quotes never reach a crew,
 * so they don't count. Indentation that makes the first line code does.
 */
function firstRepeated(text: string, sent: readonly Block[]): string | undefined {
  const key = (value: string) => trimMessage(prose(value));
  const joined = [
    sent.map((block) => block.text).join("\n\n"),
    joinMessages(sent.flatMap((block) => userBlockRecall(block) ?? [])).text,
  ];
  const asTyped = (value: string) => value;
  const asOperator = (value: string) => operatorRequest(value) ?? value;
  const read = [asTyped, asOperator].find((form) =>
    joined.some((value) => key(form(value)) === key(text)),
  );
  return sent[0] && read?.(sent[0].text);
}

/**
 * A retry sends a failed run's messages again under a new id, joined into one text. This returns
 * the messages as they were first sent, so work they started is found and not started again.
 * `blocks` ends with the run that `message` started.
 */
function originalMessages(message: OwnerMessage, blocks: readonly Block[]): OwnerMessage[] {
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
  if (failed < 0 || recovered || sent.some((block) => writtenByAgent(block) || block.ciContext))
    return [message];
  const first = firstRepeated(message.text, sent);
  if (first === undefined) return [message];
  // A queued row's block has the id of the command that sent it; its work is named after the row.
  const originals = sent.map((block, index) => ({
    id: block.ownerMessageId ?? block.id,
    text: index ? block.text : first,
  }));
  // The prompt can be a retry too. Without its own steers, also drafts, it ends the blocks.
  return [...originalMessages(originals[0]!, earlier.slice(0, start + 1)), ...originals.slice(1)];
}

/**
 * Starts the crews and members the owner's message names, with `/crew:name` or a mention. The
 * message is already accepted, so nothing here may fail it. Returns what the agent should know;
 * `notify` shows the owner the same outcome.
 */
export function createOwnerCrews(ports: {
  library(projectId: string): Promise<CrewLibrary>;
  blocks(sessionId: string): Promise<readonly Block[]>;
  /** Every file of the chat's folder. Fails when the list is not complete. */
  files(cwd: string): Promise<readonly string[]>;
  delegate(
    target: CrewMentionTarget,
    input: {
      projectId: string;
      sessionId: string;
      prompt: string;
      requestId: string;
      attachments?: ReturnType<typeof currentWorkFiles>;
    },
  ): Promise<CrewStart>;
  notify?(sessionId: string, text: string): void;
}): MessageReferences["crews"] {
  return async (message, session) => {
    const command = readCrewCommand(message.text);
    const named = hasFileReference(prose(message.text));
    if ((!command && !named) || !session.isCurrent()) return "";
    const notes: string[] = [];
    const report = ({ owner, agent }: CrewNote) => {
      notes.push(agent);
      ports.notify?.(session.id, owner);
    };
    const refuse = (reason: string) => report(crewRefusal(reason));

    if (command && (!command.crew || !command.request)) {
      refuse(INCOMPLETE_CREW_COMMAND);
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
    const originals = originalMessages(message, blocks);
    const repeated = originals[0] !== message;
    const fileNames = originals.some(({ text }) => namesBareTarget(text, targets))
      ? await ports.files(session.cwd).then(fileMentionNames, (error) => {
          console.warn("Could not compare crew names with the project's files:", error);
          return undefined;
        })
      : new Set<string>();
    if (!session.isCurrent()) return notes.join("\n");
    for (const original of originals) {
      const plan = planCrewStarts(original.text, targets, fileNames);
      for (const note of plan.notes) report(note);
      if (planning && plan.targets.length) {
        refuse("Crews and members do not start in Plan mode.");
        continue;
      }
      const prompt = plan.request;
      if (plan.targets.length)
        try {
          await session.beforeWork?.();
        } catch {
          return notes.join("\n");
        }
      for (const target of plan.targets) {
        // The owner may stop the turn while an earlier target starts.
        if (!session.isCurrent()) return notes.join("\n");
        // `crews.start` takes 64 plain characters at most.
        const requestId = `mention-${createHash("sha256")
          .update(JSON.stringify([session.id, original.id, target.kind, target.id]))
          .digest("hex")
          .slice(0, 40)}`;
        try {
          const source = blocks.findLast(
            (block) => block.role === "user" && (block.ownerMessageId ?? block.id) === original.id,
          );
          const started = await ports.delegate(target, {
            ...(source?.attachments?.length ? { attachments: currentWorkFiles([source]) } : {}),
            projectId: session.projectId,
            sessionId: session.id,
            prompt,
            requestId,
          });
          const note = delegationNote(target, started.id);
          const again = repeated
            ? " An earlier copy of this message may have started it already. It did not start twice. To start new work, send a new message and change the wording."
            : "";
          if (started.waiting)
            report({
              owner: `${target.name} is waiting to start. ${started.waiting} Follow or stop it on the Work board.${again}`,
              agent: `${note} It has not begun yet: ${started.waiting} It starts by itself, so do not start it again.${again}`,
            });
          else
            report({
              owner: `${target.name} has this request. Follow, open or stop it on the Work board.${again}`,
              agent: `${note}${again}`,
            });
        } catch (error) {
          // A message that was edited after its first text started this target.
          if (error instanceof CrewRequestConflictError)
            refuse(
              // After a failed or stopped turn, the same text would count as a retry again.
              `${target.name} did not get the new text, because an earlier version of this message already started its work. That work is unchanged. Follow or stop it on the Work board. To start new work, send a new message and change the wording. The same text can count as a retry of this message.`,
            );
          else
            report({
              owner: `${target.name} could not start: ${errorText(error)}`,
              agent: `Could not delegate to @${target.token}: ${errorText(error)}. Tell the owner and do not start this work yourself.`,
            });
        }
      }
    }
    return notes.join("\n");
  };
}
