import { invoke } from "@tauri-apps/api/core";
import type { TurnOutcome } from "../../sessions";
import {
  markUnsentRow,
  subscribeUnsentRowClears,
  UNSENT_ROW_PREFIX,
} from "../../sessions/public/draftCache";
import { persistableQueue, restoreQueuedMessages } from "../../sessions/public/queuePersistence";
import { createStore } from "../../../shared/lib/store";
import { localHostRequest } from "./localHost";
import { agentTextMark } from "./agentText";
import type { OptimisticTurn } from "./remoteSessionTypes";
import { dropUnsent, keepUnsent, type UnsentMessage } from "./unsentMessages";

/**
 * Messages that were not sent, one list per chat. They are saved on this computer's Host beside
 * the composer drafts, so they survive a closed pane and a restart. Only a message that certainly
 * did not go out belongs here: one that may have been sent stays in the outbox.
 *
 * Every change runs on the list the Host has saved, not on this window's copy of it, so another
 * window cannot bring back a message that was already sent again or deleted.
 */
type Change = (list: readonly UnsentMessage[]) => UnsentMessage[];

const NONE: readonly UnsentMessage[] = [];
const lists = new Map<string, readonly UnsentMessage[]>();
const unsaved = new Map<string, Change[]>();
const turnEnds = new Map<string, (outcome: TurnOutcome) => void>();
const store = createStore();
let work: Promise<unknown> = Promise.resolve();

export const subscribeUnsentMessages = store.subscribe;

/** The chat's row: `id` is the chat's id, or its tab's until the chat exists. */
export function unsentRow(environmentId: string, id: string): string {
  return `${UNSENT_ROW_PREFIX}${environmentId}:${id}`;
}

export function unsentMessages(row: string): readonly UnsentMessage[] {
  return lists.get(row) ?? NONE;
}

function show(row: string, next: readonly UnsentMessage[]): void {
  for (const { turn } of next) if (turn.onTurnEnded) turnEnds.set(turn.commandId, turn.onTurnEnded);
  if (next.length) lists.set(row, next);
  else lists.delete(row);
  markUnsentRow(row, next.length > 0);
  store.notify();
}

/**
 * Changes a chat's list here at once, then saves it. Rejects when it could not be saved. The
 * change then stays in this window and is saved with the next `syncUnsentMessages`.
 */
export function changeUnsentMessages(row: string, change: Change): Promise<void> {
  unsaved.set(row, [...(unsaved.get(row) ?? []), change]);
  show(row, change(unsentMessages(row)));
  return syncUnsentMessages(row);
}

/** A new chat got its id, or a discarded one left its tab: its unsent messages stay with the tab. */
export async function moveUnsentMessages(from: string, to: string): Promise<void> {
  const moved = unsentMessages(from);
  if (from === to || !moved.length) return;
  await changeUnsentMessages(to, (list) =>
    moved.reduce<UnsentMessage[]>(
      (next, item) => keepUnsent(next, item.turn, item.reason),
      [...list],
    ),
  );
  // Only now, so a failed save or a restart in between loses nothing.
  await changeUnsentMessages(from, (list) =>
    moved.reduce<UnsentMessage[]>((next, item) => dropUnsent(next, item.turn.commandId), [...list]),
  );
}

/** Saves waiting changes and shows what the Host has. */
export function syncUnsentMessages(row: string): Promise<void> {
  const result = work.then(() => syncRow(row));
  work = result.catch(() => undefined);
  return result;
}

async function syncRow(row: string): Promise<void> {
  const changes = unsaved.get(row) ?? [];
  const known = new Map(unsentMessages(row).map((item) => [item.turn.commandId, item]));
  const { drafts } = await localHostRequest<{
    drafts: { sessionId?: unknown; draft?: unknown }[];
  }>("composerDrafts.list");
  const saved = restoreUnsent(drafts.find((entry) => entry.sessionId === row)?.draft);
  // This window's copy of a message also has its image previews and turn-end callback.
  const base = saved.map((item) => known.get(item.turn.commandId) ?? item);
  const next = changes.reduce<readonly UnsentMessage[]>((list, change) => change(list), base);
  if (changes.length) {
    if (next.length)
      await localHostRequest("composerDrafts.set", {
        sessionId: row,
        draft: await persistableUnsent(next),
      });
    else await localHostRequest("composerDrafts.clear", { sessionId: row });
  }
  const later = (unsaved.get(row) ?? []).slice(changes.length);
  if (later.length) unsaved.set(row, later);
  else unsaved.delete(row);
  show(
    row,
    later.reduce((list, change) => change(list), next),
  );
}

/** The callback of a message that starts a watched turn. A restart loses it. */
export function unsentTurnEnd(commandId: string): ((outcome: TurnOutcome) => void) | undefined {
  return turnEnds.get(commandId);
}

/** The owner deleted the message, so the turn it was to start never runs. */
export function cancelUnsentTurn(commandId: string): void {
  const onTurnEnded = turnEnds.get(commandId);
  turnEnds.delete(commandId);
  onTurnEnded?.("cancelled");
}

/** Files without a path are written to disk first: the saved row holds no file content. */
async function persistableUnsent(list: readonly UnsentMessage[]) {
  const messages = await Promise.all(
    list.map(async ({ turn, reason }) => {
      const attachments = await Promise.all(
        turn.attachments.map(async (file) => {
          if (file.path || !file.data) return file;
          const path = await invoke<string>("write_attachment", {
            name: file.name,
            data: file.data,
          });
          if (typeof path !== "string" || !path)
            throw new Error(`Could not save the attachment ${file.name}.`);
          return { ...file, path, data: undefined };
        }),
      );
      const [message] = persistableQueue([{ ...turn, id: turn.commandId, attachments }])!;
      return {
        ...message,
        // A file on the Host needs neither a path nor its content here.
        attachments: message.attachments.map((file) =>
          file.hostEnvironmentId ? { ...file, missing: undefined } : file,
        ),
        reason,
        startedAt: turn.startedAt,
        turnModel: turn.turnModel,
        ...(turn.refused ? { refused: true } : {}),
        ...(turn.draft ? { draft: true } : {}),
        ...(turn.draftBlockId ? { draftBlockId: turn.draftBlockId } : {}),
        ...(turn.planBlockId ? { planBlockId: turn.planBlockId } : {}),
        ...(turn.secondOpinion ? { secondOpinion: turn.secondOpinion } : {}),
        ...(turn.ciContext ? { ciContext: turn.ciContext } : {}),
        ...agentTextMark(turn),
      };
    }),
  );
  return {
    // The attachment inventory reads this field of every draft row.
    attachments: messages.flatMap((message) => message.attachments),
    messages,
  };
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

function restoreUnsent(raw: unknown): UnsentMessage[] {
  if (!object(raw) || !Array.isArray(raw.messages)) return [];
  return raw.messages.flatMap((entry: unknown): UnsentMessage[] => {
    if (!object(entry)) return [];
    const secondOpinion = object(entry.secondOpinion)
      ? (entry.secondOpinion as OptimisticTurn["secondOpinion"])
      : undefined;
    const [message] = restoreQueuedMessages([entry]);
    const { turnModel } = entry;
    if (
      !message ||
      !object(turnModel) ||
      [turnModel.harness, turnModel.id, turnModel.name].some((part) => typeof part !== "string") ||
      typeof entry.startedAt !== "number"
    )
      return [];
    const { id, text: messageText, attachments, intent } = message;
    return [
      {
        reason: text(entry.reason) ?? "",
        turn: {
          commandId: id,
          text: messageText,
          attachments,
          intent: intent === "plan" || intent === "build" ? intent : "default",
          startedAt: entry.startedAt,
          turnModel: turnModel as OptimisticTurn["turnModel"],
          authorityGeneration: message.authorityGeneration,
          noteCard: message.noteCard,
          handoffCard: message.handoffCard,
          secondOpinion,
          ciContext: text(entry.ciContext),
          // Any saved value counts: a damaged mark must not give the text the owner's rights.
          ...(entry.agentText === undefined ? {} : { agentText: true as const }),
          draftBlockId: text(entry.draftBlockId),
          planBlockId: text(entry.planBlockId),
          draft: entry.draft === true,
          refused: entry.refused === true,
        },
      },
    ];
  });
}

subscribeUnsentRowClears((row) => {
  const removed = unsentMessages(row);
  unsaved.delete(row);
  lists.delete(row);
  store.notify();
  // A message that just moved to another row is not deleted with this one.
  const kept = new Set([...lists.values()].flat().map((item) => item.turn.commandId));
  for (const { turn } of removed) if (!kept.has(turn.commandId)) cancelUnsentTurn(turn.commandId);
});

export function resetUnsentMessagesForTests(): void {
  for (const row of lists.keys()) markUnsentRow(row, false);
  lists.clear();
  unsaved.clear();
  turnEnds.clear();
  work = Promise.resolve();
}
