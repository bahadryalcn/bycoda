import { invoke } from "@tauri-apps/api/core";
import { remoteRequest } from "./connections";
import { isLocalSyncMachine } from "./localSync";
import type { HostSession, RemoteMachine } from "./protocol";
import { noteAdoptedBeat } from "./hostWake";
import { remoteIntentAuthority } from "./remoteOutbox";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { QueueDeferredError } from "./sharedQueue";
import { withTimeout } from "../../../shared/lib/withTimeout";

async function localMachine() {
  const machines = await invoke<RemoteMachine[]>("remote_machines");
  const machine = machines.find(isLocalSyncMachine);
  if (!machine)
    throw new QueueDeferredError("Host unavailable. Check the connection and try again.");
  return machine;
}

const STOP_CONFIRM_MS = 15_000;
type AdoptedStopObservation = Pick<HostSession, "status" | "runId" | "revision">;
const adoptedStops = new Map<string, { observe?: (state: AdoptedStopObservation) => void }>();
const adoptedStopListeners = new Set<() => void>();

export function subscribeAdoptedStopping(listener: () => void): () => void {
  adoptedStopListeners.add(listener);
  return () => adoptedStopListeners.delete(listener);
}

export function isAdoptedTurnStopping(sessionId: string): boolean {
  return adoptedStops.has(sessionId);
}

export function observeAdoptedStop(sessionId: string, state: AdoptedStopObservation): void {
  adoptedStops.get(sessionId)?.observe?.(state);
}

export async function stopAdoptedBackgroundWork(
  sessionId: string,
  expectedRunId?: string,
  authorityGeneration?: number,
): Promise<void> {
  const authority = remoteIntentAuthority({ authorityGeneration });
  const machine = await localMachine();
  const snapshot = await remoteRequest<HostSession>(
    machine.id,
    "sessions.get",
    { sessionId },
    true,
    true,
    machine.environmentId,
  );
  if (snapshot.status !== "running" || !snapshot.runId) return;
  if (expectedRunId && snapshot.runId !== expectedRunId) return;
  await remoteRequest(
    machine.id,
    "commands.dispatch",
    {
      type: "stopItem",
      commandId: newRequestId(),
      ...authority,
      sessionId,
      runId: snapshot.runId,
    },
    false,
    true,
    machine.environmentId,
  );
}

export async function cancelAdoptedTurn(
  sessionId: string,
  expectedRunId?: string,
  authorityGeneration?: number,
): Promise<void> {
  if (adoptedStops.has(sessionId)) return;
  const pending: { observe?: (state: AdoptedStopObservation) => void } = {};
  adoptedStops.set(sessionId, pending);
  for (const listener of adoptedStopListeners) listener();
  try {
    const authority = remoteIntentAuthority({ authorityGeneration });
    const machine = await localMachine();
    const load = () =>
      remoteRequest<HostSession>(
        machine.id,
        "sessions.get",
        { sessionId },
        true,
        true,
        machine.environmentId,
      );
    const snapshot = await load();
    if (snapshot.status !== "running") return;
    if (!expectedRunId || !snapshot.runId)
      throw new Error("The active Host turn could not be verified. Try Stop again.");
    if (snapshot.runId !== expectedRunId) return;

    const ended = (state: AdoptedStopObservation) =>
      state.status !== "running" || (!!state.runId && state.runId !== expectedRunId);
    const settled = new Promise<void>((resolve) => {
      pending.observe = (state) => {
        if (state.revision > snapshot.revision && ended(state)) resolve();
      };
    });
    try {
      await remoteRequest(
        machine.id,
        "commands.dispatch",
        {
          type: "cancel",
          commandId: newRequestId(),
          ...authority,
          sessionId,
          runId: expectedRunId,
        },
        false,
        true,
        machine.environmentId,
      );
    } catch (error) {
      const latest = await load().catch(() => undefined);
      if (!latest || !ended(latest)) throw error;
      return;
    }

    // Acceptance only records the command. Keep Stop pending until the mirror
    // sees the original run close, then fall back to one fresh read at the deadline.
    noteAdoptedBeat({ ids: [sessionId], reset: false });
    try {
      await withTimeout(settled, STOP_CONFIRM_MS, "Host Stop confirmation");
    } catch {
      const latest = await load().catch(() => undefined);
      if (!latest || !ended(latest))
        throw new Error("The Host has not confirmed that the turn stopped. Try Stop again.");
    }
  } finally {
    adoptedStops.delete(sessionId);
    for (const listener of adoptedStopListeners) listener();
    noteAdoptedBeat({ ids: [sessionId], reset: false });
  }
}
