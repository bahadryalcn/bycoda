/** Less than this of a reply tells the owner nothing. The desktop voice uses the same half second. */
export const RELAY_HEARD_MS = 500;
/** The phone reports whole frames, so the end of a reply may be this much short. */
const END_SLACK_MS = 100;

type Reply = {
  responseId: string;
  /** The results it was created to tell, until it is known whether the owner heard them. */
  tells: string[];
  sentMs: number;
  /** The phone confirmed that it has this much. */
  fetchedMs: number;
  /** When the phone can have begun to play it, for a phone that does not report playback. */
  from?: number;
  report?: { ms: number; at: number };
  end?: "whole" | "broken";
};

export type HeardPorts = {
  now(): number;
  /** The last sign of life of the phone. After it nothing is known to have been played. */
  phoneAt(): number;
  heard(id: string): void;
  unheard(id: string, tried: boolean): void;
};

/**
 * Which results the owner really heard on the phone. Sound that the provider made is not enough: a
 * tap, a barge-in or a lost connection may cut a reply before anyone could understand it. The
 * phone's own report of what it played decides. An older phone, a muted one and one without echo
 * cancellation do not report; for them the time since the phone took the audio counts, only for as
 * long as the phone still answers.
 */
export class HeardReplies {
  /** In the order in which the phone plays them. */
  private replies: Reply[] = [];
  /** The reply before the newest may still play, and then the phone's reports are about it. */
  private before?: { ms: number; limit: number };

  constructor(private readonly ports: HeardPorts) {}

  /** The provider made `ms` of sound. The first of it takes over what the reply tells. */
  sound(responseId: string, ms: number, takeTells: () => string[]) {
    let reply = this.replies.find((entry) => entry.responseId === responseId);
    if (!reply) {
      const last = this.replies.at(-1);
      if (last && this.played(last) < last.sentMs - END_SLACK_MS)
        this.before = { ms: last.report?.ms ?? 0, limit: last.sentMs };
      reply = { responseId, tells: takeTells(), sentMs: 0, fetchedMs: 0 };
      this.replies.push(reply);
    }
    reply.sentMs += ms;
  }
  /** The provider ended the reply. `whole`: it said everything it wanted to say. */
  finished(responseId: string, whole: boolean) {
    const reply = this.replies.find((entry) => entry.responseId === responseId);
    if (reply) reply.end = whole ? "whole" : "broken";
  }
  /** The phone has this audio now. */
  fetched(responseId: string, ms: number) {
    const index = this.replies.findIndex((entry) => entry.responseId === responseId);
    const reply = this.replies[index];
    if (!reply) return;
    reply.fetchedMs += ms;
    const last = this.replies[index - 1];
    reply.from ??= this.ports.now() + (last ? Math.max(0, last.sentMs - this.played(last)) : 0);
  }
  /** What the phone played of the reply that sounds now. False: that was not the newest reply. */
  report(ms: number): boolean {
    const at = this.ports.now();
    const newest = this.replies.at(-1);
    if (!newest) return false;
    if (this.before && ms >= this.before.ms && ms <= this.before.limit) {
      this.before.ms = ms;
      const last = this.replies.at(-2);
      if (last) last.report = { ms, at };
      this.settle();
      return false;
    }
    // The phone plays in order, so whatever came before this reply is over.
    this.before = undefined;
    for (const reply of this.replies.slice(0, -1)) reply.report = { ms: reply.sentMs, at };
    newest.report = { ms, at };
    this.settle();
    return true;
  }
  private played(reply: Reply): number {
    const base = reply.report ?? (reply.from === undefined ? undefined : { ms: 0, at: reply.from });
    if (!base) return 0;
    return Math.min(
      Math.max(reply.fetchedMs, reply.report?.ms ?? 0),
      base.ms + Math.max(0, this.ports.phoneAt() - base.at),
    );
  }
  /** Confirms what was heard by now. */
  settle() {
    for (const reply of this.replies) {
      if (!reply.tells.length) continue;
      const played = this.played(reply);
      const over = !!reply.end && played > 0 && played >= reply.sentMs - END_SLACK_MS;
      if (played >= RELAY_HEARD_MS || (over && reply.end === "whole"))
        for (const id of reply.tells.splice(0)) this.ports.heard(id);
      else if (over) for (const id of reply.tells.splice(0)) this.ports.unheard(id, true);
    }
    // The two newest stay, because the phone's next report may be about either.
    while (this.replies.length > 2 && !this.replies[0]!.tells.length) this.replies.shift();
  }
  /** Nothing more of these replies is played: all of them, or the one that failed. */
  cut(responseId?: string) {
    this.settle();
    const cut = this.replies.filter(
      (reply) => responseId === undefined || reply.responseId === responseId,
    );
    this.replies = this.replies.filter((reply) => !cut.includes(reply));
    this.before = undefined;
    for (const reply of cut.reverse())
      for (const id of reply.tells.reverse()) this.ports.unheard(id, this.played(reply) > 0);
  }
}
