import type { TurnOutcome } from "../../sessions";
import { errorText } from "../../../shared/lib/errors";
import { remoteRequest } from "./connections";
import type { CommandReceipt, HostSession } from "./protocol";
import { turnOutcome } from "./turnOutcome";

export type TurnToWatch = {
  machineId: string;
  environmentId: string;
  /** The Host request that starts the turn. Its receipt names the run and the chat. */
  commandId: string;
  /** The message's block, when the request has another id (a chat created with its first turn). */
  blockId?: string;
  onEnded: (outcome: TurnOutcome) => void;
};

type Watch = { turn: TurnToWatch; timer?: ReturnType<typeof setTimeout> };

const FIRST_READ_MS = 5_000;
const MAX_READ_MS = 60_000;
/** About a day of reads at the longest wait. Then the turn's end stays unknown. */
const MAX_READS = 1_440;

const watches = new Map<string, Watch>();
const keyOf = (turn: Pick<TurnToWatch, "commandId" | "blockId">) => turn.blockId ?? turn.commandId;

/**
 * Reports once how a turn ended. It reads the Host's receipt and chat itself, so it needs no pane,
 * tab or session record. It lives as long as the window: nothing is followed after a restart.
 */
export function watchTurnEnd(turn: TurnToWatch): void {
  stopWatchingTurn(keyOf(turn));
  const watch: Watch = { turn };
  watches.set(keyOf(turn), watch);
  scheduleRead(watch, 1);
}

/**
 * Forgets a turn that did not start, for example because the Host refused its message. Returns
 * its callback, for when that message is sent again.
 */
export function stopWatchingTurn(blockId: string): TurnToWatch["onEnded"] | undefined {
  const watch = watches.get(blockId);
  clearTimeout(watch?.timer);
  watches.delete(blockId);
  return watch?.turn.onEnded;
}

/** Reports an end that was already read elsewhere. The turn is never reported again. */
export function reportTurnEnd(blockId: string, outcome: TurnOutcome): void {
  const watch = watches.get(blockId);
  if (!watch) return;
  stopWatchingTurn(blockId);
  watch.turn.onEnded(outcome);
}

function scheduleRead(watch: Watch, reads: number): void {
  if (reads > MAX_READS) {
    stopWatchingTurn(keyOf(watch.turn));
    return;
  }
  watch.timer = setTimeout(
    () => {
      void readOutcome(watch.turn)
        .catch((error: unknown) => {
          // Any other failed read says nothing about the turn and is tried again.
          if (/\bSession not found on this machine\b/.test(errorText(error)))
            return "cancelled" as const;
          return undefined;
        })
        .then((outcome) => {
          // A newer watch, a stop or the pane's own report may have taken over during the read.
          if (watches.get(keyOf(watch.turn)) !== watch) return;
          if (outcome) reportTurnEnd(keyOf(watch.turn), outcome);
          else scheduleRead(watch, reads + 1);
        })
        .catch((error: unknown) => console.warn("The turn's end could not be reported", error));
    },
    Math.min(FIRST_READ_MS * 2 ** (reads - 1), MAX_READ_MS),
  );
}

async function readOutcome(turn: TurnToWatch): Promise<TurnOutcome | undefined> {
  const read = <T>(method: string, params: unknown) =>
    remoteRequest<T>(turn.machineId, method, params, true, false, turn.environmentId);
  const receipt = await read<CommandReceipt | null>("commands.status", {
    commandId: turn.commandId,
  });
  if (receipt?.turn === "none") return "completed";
  // Without the mark, a missing run id says nothing about the turn.
  if (!receipt?.runId) return undefined;
  const host = await read<HostSession>("sessions.get", { sessionId: receipt.sessionId });
  return turnOutcome(host, { runId: receipt.runId, blockId: keyOf(turn) });
}
