import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { CONTINUE_PROMPT } from "../../src/features/sessions/model/userPromptText";
import type { HostEngine } from "../engine";
import { readHostAgentDefaults } from "../settings-defaults/read-defaults";
import { readStateFile, writeFileAtomicSync } from "../storage/atomic-write";
import type { SessionQueues } from "./session-queue";

const FILE = "stopped-turns.json";
/** Turns stopped longer ago belong to a quit the owner made, not to the update that followed. */
export const UPDATE_RESUME_WINDOW_MS = 30 * 60_000;
/** Holds the Host sets when it stops or starts over a running turn; any other hold stays. */
const INTERRUPTION_HOLD = /^Host (stopped|restarted)\. This turn was interrupted/;

const StoppedTurns = z.object({
  version: z.string(),
  stoppedAt: z.number(),
  turns: z.array(z.object({ sessionId: z.string(), runId: z.string() })),
});
type StoppedTurns = z.infer<typeof StoppedTurns>;

/**
 * Notes the turns a stopping Host cuts short. Written before anything drains: a stop that hits
 * its deadline, or a database that no longer answers, must not lose the list.
 */
export function recordStoppedTurns(
  dataDir: string,
  version: string,
  turns: StoppedTurns["turns"],
): void {
  if (!turns.length) return;
  const value: StoppedTurns = { version, stoppedAt: Date.now(), turns };
  writeFileAtomicSync(join(dataDir, FILE), JSON.stringify(value), { mode: 0o600 });
}

/** Reads the note once. It is removed first, so a Host that fails while resuming never repeats. */
async function takeStoppedTurns(dataDir: string): Promise<StoppedTurns | undefined> {
  const path = join(dataDir, FILE);
  const { value, status } = await readStateFile(path, (text) =>
    StoppedTurns.parse(JSON.parse(text)),
  );
  if (status === "missing") return undefined;
  await unlink(path);
  return value;
}

export type UpdateResumePorts = {
  dataDir: string;
  version: string;
  engine: Pick<HostEngine, "store" | "command">;
  queues: Pick<SessionQueues, "update">;
  /** Tasks, epics, crews, stewards and automations recover their own conversations. */
  isOrdinaryChat(value: HostSession): Promise<boolean>;
};

/**
 * After an update replaced the Host, continues the owner's conversations the update cut short.
 * Only a version change counts: an ordinary stop or restart stays the owner's decision.
 */
export async function resumeAfterUpdate(ports: UpdateResumePorts): Promise<string[]> {
  const stopped = await takeStoppedTurns(ports.dataDir);
  const age = stopped ? Date.now() - stopped.stoppedAt : 0;
  if (!stopped || stopped.version === ports.version || age < 0 || age > UPDATE_RESUME_WINDOW_MS)
    return [];
  const { store } = ports.engine;
  if (!(await readHostAgentDefaults(store)).autoContinueInterrupted) return [];
  const resumed: string[] = [];
  for (const { sessionId, runId } of stopped.turns) {
    try {
      const value = await store.session(sessionId);
      if (
        value.status !== "interrupted" ||
        value.runId !== runId ||
        !value.session.providerSessionId ||
        !(await ports.isOrdinaryChat(value))
      )
        continue;
      await ports.engine.command({
        type: "send",
        commandId: `update-resume:${runId}`,
        sessionId,
        text: CONTINUE_PROMPT,
      });
      resumed.push(sessionId);
      // Messages that waited behind the turn go out after it, as they would have without the update.
      await ports.queues.update(sessionId, (queue) =>
        queue.status === "paused" && INTERRUPTION_HOLD.test(queue.holdReason ?? "")
          ? { ...queue, status: "active" }
          : undefined,
      );
    } catch (error) {
      // One conversation that cannot continue keeps its Continue button; the others go on.
      console.warn("A conversation could not continue after the update:", error);
    }
  }
  return resumed;
}
