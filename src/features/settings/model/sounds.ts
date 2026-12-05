import { subscribePreferenceChanges } from "../../../shared/lib/storedSetting";
import { play, setEnabled, setVolume, type SoundName } from "./bycodaSoundEngine";
import type { LinkedWorkItemUpdateCard } from "../../inbox/model/linkedWorkItemActivity";
import {
  allowsProjectNotification,
  type NotificationSubject,
} from "../../notifications/model/notificationPreferences";
import { inboxNotificationProjectId } from "../../notifications/model/notificationProjects";

const KEY = "bycoda.sounds";
const ENABLED_AT_KEY = "bycoda.soundsEnabledAt";

export const SOUNDS_DEFAULT = true;

/** Soft enough to sit in the background while a turn runs in another app. */
export const SOUNDS_VOLUME = 0.55;

export const SOUNDS_CHANGE_EVENT = "bycoda:sounds-change";
export const subscribeSoundsEnabled = (onChange: () => void) =>
  subscribePreferenceChanges([KEY], SOUNDS_CHANGE_EVENT, onChange);

export type SoundCue =
  | "turnFinished"
  | "inboxUnseen"
  | "linkedActivity"
  | "updateAvailable"
  | "voiceQuestion"
  | "switch"
  | "copy";

const CUES: Record<SoundCue, SoundName> = {
  turnFinished: "settle",
  inboxUnseen: "knock",
  linkedActivity: "thread",
  updateAvailable: "welcome",
  voiceQuestion: "knock",
  switch: "touch",
  copy: "stamp",
};

export function loadSoundsEnabled(): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return SOUNDS_DEFAULT;
    return raw === "1" || raw === "true";
  } catch {
    return SOUNDS_DEFAULT;
  }
}

export function saveSoundsEnabled(value: boolean): boolean {
  const resuming = value && !loadSoundsEnabled();
  try {
    if (resuming) localStorage.setItem(ENABLED_AT_KEY, String(Date.now()));
    localStorage.setItem(KEY, value ? "1" : "0");
  } catch {
    applySoundEngine();
    return false;
  }
  applySoundEngine();
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent<boolean>(SOUNDS_CHANGE_EVENT, { detail: value }));
  return true;
}

function applySoundEngine() {
  setEnabled(loadSoundsEnabled());
  setVolume(SOUNDS_VOLUME);
}

/** Apply the stored mute/volume before the first cue. */
export function initSounds() {
  applySoundEngine();
}

type ProjectSoundCue = "turnFinished" | "inboxUnseen" | "linkedActivity";

/** Project cues require their subject so new sources cannot bypass project policy. */
export function playCue(cue: Exclude<SoundCue, ProjectSoundCue>): boolean;
export function playCue(cue: ProjectSoundCue, subject: NotificationSubject): boolean;
export function playCue(cue: SoundCue, subject?: NotificationSubject): boolean {
  if (!loadSoundsEnabled()) return false;
  if (subject && !allowsProjectNotification(subject)) return false;
  if (subject?.occurredAt !== undefined) {
    try {
      if (subject.occurredAt < Number(localStorage.getItem(ENABLED_AT_KEY))) return false;
    } catch {
      /* Audio can still play when storage is unavailable. */
    }
  }
  applySoundEngine();
  void play(CUES[cue]);
  return true;
}

let announcedUpdate: string | undefined;
const announcedLinkedActivities = new Set<string>();

/** Remember each session's activity across notice unmounts when switching tabs. */
export function announceLinkedActivity(
  sessionId: string,
  card: LinkedWorkItemUpdateCard | undefined,
) {
  if (!card || card.status !== "ready") return;
  const key = JSON.stringify([
    sessionId,
    card.kind,
    card.repo.toLowerCase(),
    card.number,
    card.updatedAt,
  ]);
  if (announcedLinkedActivities.has(key)) return;
  announcedLinkedActivities.add(key);
  playCue("linkedActivity", {
    projectId: inboxNotificationProjectId({ ...card, provider: "github" }),
    category: card.kind === "pr" ? "pullRequests" : "issues",
    occurredAt: card.updatedAt,
  });
}

/** One cue per available version, including a later probe of the same build. */
export function announceUpdateAvailable(version: string | null) {
  if (!version) {
    announcedUpdate = undefined;
    return;
  }
  if (announcedUpdate === version) return;
  announcedUpdate = version;
  playCue("updateAvailable");
}

/** Test helper: forget which notification cues already fired. */
export function resetSoundCues() {
  announcedUpdate = undefined;
  announcedLinkedActivities.clear();
}
