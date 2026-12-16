import { useEffect, useEffectEvent, useState } from "react";
import {
  voiceWorkActive,
  voiceWorkEnded,
  VoiceWorkUpdates,
  type VoiceUpdate,
} from "../../model/voiceWorkAnnouncements";
import type { Session } from "../../../sessions/public/session";
import type { VoiceWorkEntry, VoiceWorkLedger } from "../../model/voiceWorkLedger";

/** Block count, last block id and its text length: any new or streamed output changes it. */
function sessionActivity(blocks: Session["blocks"]) {
  const last = blocks[blocks.length - 1];
  return `${blocks.length}:${last?.id ?? ""}:${last?.text.length ?? 0}`;
}

/**
 * Watches delegated work in app state and announces when it ends. The ledger learns progress from
 * sessions (busy flag) and Assistant jobs; each newly finished or failed entry, and every update
 * passed to the returned `announce`, waits in a queue the companion owns until `open` (the shared
 * announcement gate) is true. `deliver` then speaks it on whichever client is live and returns
 * false when no client can take it, so it stays queued across reconnects.
 */
export function useVoiceWorkAnnouncements<
  S extends Pick<Session, "id" | "busy"> & Partial<Pick<Session, "title" | "blocks">>,
>(input: {
  ledger: VoiceWorkLedger;
  sessions: readonly S[];
  /** Whether a session's last turn failed or it waits for the owner; reported by the ledger. */
  status?: (session: S) => { failed: boolean; needsInput: boolean };
  jobs: readonly { id: string; status: string; title?: string }[] | undefined;
  /** Workspace projects, so a created project can turn finished once its folder is listed. */
  projects?: readonly { path: string }[];
  open: boolean;
  deliver: (update: VoiceUpdate) => boolean;
  /** Entries another announcer reports or whose current scope must stay private. */
  skip?: (entry: VoiceWorkEntry) => boolean;
  speakUpdate?: (event: NonNullable<VoiceUpdate["event"]>) => boolean;
}) {
  const [queue] = useState(() => new VoiceWorkUpdates());
  const [pending, setPending] = useState(0);
  const deliver = useEffectEvent(input.deliver);
  const skip = useEffectEvent((entry: VoiceWorkEntry) => input.skip?.(entry) === true);
  const status = useEffectEvent((session: S) => input.status?.(session));
  const enabled = useEffectEvent(
    (update: VoiceUpdate) =>
      !update.event ||
      (input.speakUpdate?.(update.event) ??
        (update.event !== "started" && update.event !== "progress")),
  );
  const { ledger, sessions, jobs, projects, open } = input;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Feeds session and job state from the app stores into the persisted work ledger, which lives outside React.
  useEffect(() => {
    // Sessions or jobs changed: let the ledger see linked work start and end.
    const announced: VoiceUpdate[] = [];
    const ended = ledger.observe(
      {
        sessions: sessions.map((session) => {
          const state = status(session);
          return {
            id: session.id,
            busy: Boolean(session.busy),
            ...(session.title ? { title: session.title } : {}),
            ...(session.blocks ? { activity: sessionActivity(session.blocks) } : {}),
            ...(state?.failed ? { failed: true } : {}),
            ...(state?.needsInput ? { needsInput: true } : {}),
          };
        }),
        jobs: (jobs ?? []).map((job) => ({
          id: job.id,
          status: job.status,
          ...(job.title ? { title: job.title } : {}),
        })),
        ...(projects ? { projects } : {}),
      },
      (entry, resumed) => {
        if (!skip(entry)) announced.push(voiceWorkActive(entry, resumed));
      },
    );
    announced.push(...ended.filter((entry) => !skip(entry)).map(voiceWorkEnded));
    const due = announced.filter(enabled);
    if (due.length) setPending(queue.add(due));
  }, [ledger, sessions, jobs, projects, queue]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Hands held updates to the live provider connection once the announcement gate opens.
  useEffect(() => {
    // The gate opened or an update arrived: speak held updates on the client that is live now.
    if (!open || !pending) return;
    const due = queue.take();
    const undelivered = due.filter((update) => {
      if (!enabled(update)) return false;
      if (update.work) {
        const work = update.work;
        const current = ledger.entries().find((entry) => entry.id === work.id);
        if (
          !current ||
          current.status !== work.status ||
          current.progress !== work.progress ||
          skip(current)
        )
          return false;
      }
      return !deliver(update);
    });
    if (undelivered.length) queue.restore(undelivered);
    setPending(queue.size);
  }, [ledger, open, pending, queue]);
  return (update: VoiceUpdate) => setPending(queue.add([update]));
}
