export type EventRef = {
  href: string;
  master?: string;
  occurrenceId?: string;
  /** The listed version, for a server whose list and single read name one version differently. */
  listed?: { etag?: string; digest: string };
};

/** Where listed events live. Kept in memory only, and rebuilt by listing the events again. */
export class EventRefs {
  private readonly entries = new Map<string, EventRef>();
  constructor(private readonly limit = 5_000) {}
  private key = (account: string, eventId: string) => account + ":" + eventId;
  set(account: string, eventId: string, ref: EventRef) {
    const key = this.key(account, eventId);
    this.entries.delete(key);
    this.entries.set(key, ref);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
  }
  get(account: string, eventId: string) {
    return this.entries.get(this.key(account, eventId));
  }
}
