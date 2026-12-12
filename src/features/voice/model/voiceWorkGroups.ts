import { projectKey } from "../../../shared/lib/paths";
import { elapsedSince } from "../../../shared/lib/time/timestamps";
import { HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import { splitSessionTitle } from "../../usage/public/recordedSessionRows";
import { voiceWorkKind, type VoiceWorkEntry } from "./voiceWorkLedger";

/** Finished work older than this moves behind the list's "Show older" toggle (the ledger keeps 24 h). */
export const VOICE_WORK_OLDER_MS = 6 * 60 * 60 * 1000;

export type VoiceWorkGroup = {
  /** Stable key: the normalized project path, or "" for work without a project. */
  key: string;
  projectPath?: string;
  entries: VoiceWorkEntry[];
};

/** The state the owner has to act on first; the newest entry wins between equals. */
function urgency(entry: VoiceWorkEntry) {
  if (entry.progress === "waiting") return 4;
  // A later success does not settle an earlier unknown effect, so it stays visible.
  if (entry.status === "uncertain") return 3;
  if (entry.progress === "stalled") return 2;
  if (entry.status === "running" || entry.progress === "working") return 1;
  return 0;
}

/**
 * One entry per piece of work. The ledger records every tool call, so creating a session and then
 * writing to it, or retrying a call, leaves several records of the same work. Records that share a
 * session or a job are one. A record with neither joins the linked work its request started in
 * that project, or an unlinked record of the identical call.
 *
 * A failure is never part of other work, which could hide it: a failed call keeps its own row, and
 * work that failed later is one row only with records of exactly the same work. The result is
 * newest first.
 */
export function uniqueVoiceWork(entries: readonly VoiceWorkEntry[]): VoiceWorkEntry[] {
  const requestKey = (entry: VoiceWorkEntry) =>
    `${entry.projectPath ? projectKey(entry.projectPath) : ""}\n${entry.request}`;
  const isProject = (entry: VoiceWorkEntry) => voiceWorkKind(entry) === "project";
  const isLinked = (entry: VoiceWorkEntry) =>
    !isProject(entry) && entry.sessionIds.length + entry.jobIds.length > 0;
  const isSameCall = (a: VoiceWorkEntry, b: VoiceWorkEntry) =>
    Boolean(a.fingerprint) &&
    a.fingerprint === b.fingerprint &&
    a.action === b.action &&
    a.title === b.title;
  const failures = new Map<string, VoiceWorkEntry[]>();
  const others: VoiceWorkEntry[] = [];
  for (const entry of entries) {
    const key =
      entry.status === "failed"
        ? entry.id
        : entry.progress !== "failed"
          ? undefined
          : isLinked(entry)
            ? JSON.stringify([[...entry.sessionIds].sort(), [...entry.jobIds].sort()])
            : entry.id;
    if (key === undefined) others.push(entry);
    else failures.set(key, [...(failures.get(key) ?? []), entry]);
  }
  let groups: VoiceWorkEntry[][] = [];
  for (const entry of others.filter(isLinked)) {
    const matches = groups.filter((group) =>
      group.some(
        (other) =>
          other.sessionIds.some((id) => entry.sessionIds.includes(id)) ||
          other.jobIds.some((id) => entry.jobIds.includes(id)),
      ),
    );
    // One record can connect two groups that had nothing in common before it.
    groups = groups.filter((group) => !matches.includes(group));
    groups.push([...matches.flat(), entry]);
  }
  for (const entry of others.filter((item) => !isLinked(item))) {
    const group = entry.request
      ? groups.find((candidate) =>
          candidate.some(
            (other) =>
              isProject(other) === isProject(entry) &&
              requestKey(other) === requestKey(entry) &&
              (isLinked(other) || isSameCall(other, entry)),
          ),
        )
      : undefined;
    if (group) group.push(entry);
    else groups.push([entry]);
  }
  return [...groups, ...failures.values()]
    .map((group) => {
      if (group.length === 1) return group[0]!;
      const records = [...group].sort((a, b) => b.startedAt - a.startedAt);
      const lead = records.reduce((best, entry) => (urgency(entry) > urgency(best) ? entry : best));
      const title = records.find((entry) => entry.title)?.title;
      return {
        ...lead,
        startedAt: records[0]!.startedAt,
        sessionIds: [...new Set(records.flatMap((entry) => entry.sessionIds))],
        jobIds: [...new Set(records.flatMap((entry) => entry.jobIds))],
        ...(title ? { title } : {}),
      };
    })
    .sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Collapse repeated voice calls first, then show each confirmed Room job separately.
 * Jobs can share a worker session or a batch receipt. Their status, project and
 * session links still belong to the individual jobs.
 */
export function voiceWorkRows(
  ledger: readonly VoiceWorkEntry[],
  room: readonly VoiceWorkEntry[],
): VoiceWorkEntry[] {
  const byId = new Map(room.map((job) => [job.jobIds[0]!, job]));
  const linked = new Set(ledger.flatMap((entry) => entry.jobIds));
  const combined = uniqueVoiceWork([
    ...ledger,
    ...room.filter(
      (job) =>
        !linked.has(job.jobIds[0]!) && job.progress !== "finished" && job.progress !== "failed",
    ),
  ]);
  return combined
    .flatMap((entry) => {
      if (entry.status !== "done" || !entry.jobIds.length) return [entry];
      const jobs = entry.jobIds.map((id) => byId.get(id));
      // Missing evidence must never make an unfinished batch appear complete.
      if (jobs.some((job) => !job)) return [entry];
      if (jobs.length === 1) {
        const job = jobs[0]!;
        return [{ ...job, sessionIds: [...new Set([...job.sessionIds, ...entry.sessionIds])] }];
      }
      return jobs.filter((job): job is VoiceWorkEntry => !!job);
    })
    .sort((a, b) => urgency(b) - urgency(a) || b.startedAt - a.startedAt);
}

/** Entries grouped by project, in the order each project's newest entry appears. */
export function groupVoiceWork(entries: readonly VoiceWorkEntry[]): VoiceWorkGroup[] {
  const groups = new Map<string, VoiceWorkGroup>();
  for (const entry of entries) {
    const key = entry.projectPath ? projectKey(entry.projectPath) : "";
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        ...(entry.projectPath ? { projectPath: entry.projectPath } : {}),
        entries: [],
      };
      groups.set(key, group);
    }
    group.entries.push(entry);
  }
  return [...groups.values()];
}

/** Finished work that ended more than six hours ago; running, waiting and failed rows never age out. */
export function isOlderVoiceWork(entry: VoiceWorkEntry, now: number): boolean {
  return (
    entry.status === "done" &&
    entry.progress === "finished" &&
    elapsedSince(entry.settledAt ?? entry.startedAt, now) > VOICE_WORK_OLDER_MS
  );
}

/** A session title without its stored harness prefix, and the harness that prefix named. */
export function voiceWorkSessionTitle(title: string): { label: string; harness?: HarnessId } {
  const { label, provider } = splitSessionTitle(title, "");
  const harness = (Object.keys(HARNESS_TITLE) as HarnessId[]).find((id) => id === provider);
  return { label, ...(harness ? { harness } : {}) };
}
