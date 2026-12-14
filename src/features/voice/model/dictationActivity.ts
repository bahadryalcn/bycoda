import { useSyncExternalStore } from "react";
import { withTimeout } from "../../../shared/lib/withTimeout";
import type { DictationState } from "./dictation";

/** A dictation run that holds the microphone, as its composer button reports it. */
export type ActiveDictation = {
  /** Session whose message box receives the text; absent outside a session. */
  sessionId?: string;
  /** Title of that session as its owner shows it, for the floating indicator. */
  title?: string;
  state: Exclude<DictationState, "idle">;
  /** Whether its composer button is on screen. A hidden one still listens. */
  visible: boolean;
  /** Stops the microphone and finishes what was already said. */
  stop: () => void | Promise<void>;
  /** Only a second shortcut press can request a chat send, never a toolbar stop. */
  stopFromShortcut?: () => void;
  /** Only an explicit user finish may insert text into an external field. */
  finishFromKey?: () => void | Promise<void>;
  /** Closes the microphone at once and discards what was not yet transcribed. */
  cancel?: () => void;
};

/** Longest wait for the last words when the app quits. */
const FINISH_MS = 3_000;

const runs = new Map<symbol, ActiveDictation>();
const listeners = new Set<() => void>();
let snapshot: readonly ActiveDictation[] = [];
let detectedLanguage = "";

/** Keep the most recent confirmed speech language in this window, without storing its text. */
export function reportDictationLanguage(language: string) {
  const code = /^[a-z]{2}(?=$|[-_])/i.exec(language)?.[0].toLowerCase();
  if (!code || code === detectedLanguage) return;
  detectedLanguage = code;
  for (const listener of listeners) listener();
}

export function useDetectedDictationLanguage() {
  return useSyncExternalStore(
    subscribeDictations,
    () => detectedLanguage,
    () => "",
  );
}

/** Reports or clears (`undefined`) one dictation run; same-window only. */
export function reportDictation(owner: symbol, run: ActiveDictation | undefined) {
  if (run) runs.set(owner, run);
  else if (!runs.delete(owner)) return;
  snapshot = [...runs.values()];
  for (const listener of listeners) listener();
}

/** Dictation runs that hold the microphone in this window. */
export const activeDictations = (): readonly ActiveDictation[] => snapshot;

/** Discards every dictation in this window; a run without `cancel` finishes instead. */
export function cancelDictations(): boolean {
  for (const run of snapshot) {
    if (run.cancel) run.cancel();
    else
      void Promise.resolve(run.stop()).catch((error: unknown) =>
        console.warn("Could not finish dictation", error),
      );
  }
  return snapshot.length > 0;
}

/**
 * Before the app quits: closes the microphone and waits a moment for the last words to
 * reach their message box. Returns undefined when nothing is being dictated.
 */
export function finishDictations(): Promise<void> | undefined {
  if (!snapshot.length) return undefined;
  const stopped = Promise.allSettled(snapshot.map((run) => Promise.resolve(run.stop())));
  return withTimeout(stopped, FINISH_MS, "Finishing dictation").then(
    () => {},
    // The words on screen are already in the draft.
    (error: unknown) => console.warn("Dictation did not finish before quitting", error),
  );
}

export function subscribeDictations(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Dictation runs that hold the microphone in this window. */
export function useActiveDictations(): readonly ActiveDictation[] {
  return useSyncExternalStore(subscribeDictations, activeDictations, activeDictations);
}
