const REMINDERS_CHANGED = "bycoda:reminders-changed";

/** The Host's reminder list moved (set, cleared or one fell due): readers list it again. */
export function notifyRemindersChanged(): void {
  window.dispatchEvent(new Event(REMINDERS_CHANGED));
}

export function subscribeRemindersChanged(listener: () => void): () => void {
  window.addEventListener(REMINDERS_CHANGED, listener);
  return () => window.removeEventListener(REMINDERS_CHANGED, listener);
}
