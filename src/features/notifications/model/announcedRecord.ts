import { withStorageLock } from "./storageLock";

/**
 * One notification per event, whichever window or path notices it. A turn's end, an issue or a
 * request goes through these steps; all windows share the record that says how far it is.
 *
 * - Seen: a transcript shows it, or a Host's fresh list row does. Every window notes it once and
 *   then always tries to claim it: a transcript at once, a list after a short delay. Rows that
 *   leave the list, a reconnect or a closed tab undo nothing.
 *   Only evidence that the owner no longer has the conversation cancels it: deleted, archived, or
 *   hidden from the lists.
 * - Claimed: under a lock, the first to ask announces it. Each source names the event by what it
 *   knows (run, end time, prompt, request id). A turn is known by any name it shares; a request is
 *   new only when something known about it differs. The list always comes to know the run, so what
 *   a transcript took for a known request is still announced from there.
 * - Shown: handed to the banner batch right after the claim. A window that dies within the batch
 *   delay takes the banner with it.
 * - Cleared: requests only, because the same one can be asked again. Evidence is a loaded
 *   transcript without it, a fresh row that stopped asking for it, a different run or prompt, or
 *   a new start of the app. A missing row, an unloaded tab and a cached list say nothing.
 *
 * When the record cannot tell or cannot be shared, the event is announced: twice is better than
 * not at all.
 */
const LOCK = "bycoda.notifications.announced";
export const MAX_ANNOUNCED = 1000;

/** Newest last: an event's key, and what is known about its occurrences. */
export type AnnouncedEntries = Map<string, readonly string[]>;

/** Lets go of the oldest. */
export function keepNewest(entries: Map<string, unknown> | Set<string>): void {
  while (entries.size > MAX_ANNOUNCED) entries.delete(entries.keys().next().value!);
}

/** Announced events in storage. While `shared` says no, the record is this window's own. */
export class AnnouncedRecord {
  private own: AnnouncedEntries | undefined;

  constructor(
    private readonly storageKey: string,
    private readonly shared: () => boolean = () => true,
  ) {}

  /** Lets `decide` read and change the record while no other window can. It says whether the
   * caller announces the event. */
  async update(decide: (entries: AnnouncedEntries) => boolean): Promise<boolean> {
    try {
      return await withStorageLock(LOCK, () => {
        const entries = this.read();
        const before = JSON.stringify([...entries]);
        const announce = decide(entries);
        if (JSON.stringify([...entries]) !== before) this.write(entries);
        return announce;
      });
    } catch {
      return true;
    }
  }

  clear(): void {
    this.write(new Map());
  }

  private read(): AnnouncedEntries {
    if (this.own || !this.shared()) return new Map(this.own);
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(this.storageKey) ?? "[]");
      if (!Array.isArray(parsed)) return new Map();
      return new Map(
        parsed.filter(
          (entry): entry is [string, string[]] =>
            Array.isArray(entry) &&
            typeof entry[0] === "string" &&
            Array.isArray(entry[1]) &&
            entry[1].every((id) => typeof id === "string"),
        ),
      );
    } catch {
      return new Map();
    }
  }

  private write(entries: AnnouncedEntries): void {
    keepNewest(entries);
    this.own = undefined;
    if (this.shared()) {
      try {
        localStorage.setItem(this.storageKey, JSON.stringify([...entries]));
        return;
      } catch {
        // Unwritable storage: only this window remembers, and only until it closes.
      }
    }
    this.own = entries;
  }
}
