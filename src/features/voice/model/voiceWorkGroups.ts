import { projectKey } from "../../../shared/lib/paths";
import { elapsedSince } from "../../../shared/lib/time/timestamps";
import { HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import { splitSessionTitle } from "../../usage/public/recordedSessionRows";
import type { VoiceWorkEntry } from "./voiceWorkLedger";

/** Finished work older than this moves behind the list's "Show older" toggle (the ledger keeps 24 h). */
export const VOICE_WORK_OLDER_MS = 6 * 60 * 60 * 1000;

export type VoiceWorkGroup = {
  /** Stable key: the normalized project path, or "" for work without a project. */
  key: string;
  projectPath?: string;
  entries: VoiceWorkEntry[];
};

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
