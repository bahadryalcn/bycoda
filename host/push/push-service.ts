import { widgetPushPayload, widgetPushIdentity } from "./widget-payload";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import type { AssistantNotification } from "../../src/shared/model/host-contracts/assistant";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { hostWarnDeduped } from "../diagnostics/log-dedupe";
import {
  ExpoPushError,
  fetchExpoReceipts,
  sendExpoPush,
  type ExpoPushMessage,
  type ExpoPushPlatform,
  type ExpoPushResult,
  type ExpoReceipt,
} from "./expo-push";
import {
  AssistantPushLedger,
  assistantPushAllowed,
  assistantPushMessage,
  followedSessionPushEvent,
  type AssistantPushSource,
} from "./push-assistant";
import {
  detectPushEvents,
  PUSH_EVENT_KINDS,
  type PushEvent,
  type PushEventKind,
  type PushSnapshot,
} from "./push-events";
import type { ApprovalRegistry } from "../approvals/approval-registry";
import { inQuietHours } from "./push-quiet-hours";
import {
  pushChannel,
  REMINDER_PUSH_TEXT,
  type PushDeviceStore,
  type PushPlatform,
  type PushRecipient,
} from "./push-store";

/** A desktop window counts as in use for this long after its last active report. */
export const DESKTOP_PRESENCE_MS = 20_000;
const POLL_MS = 4_000;
/**
 * How often an unchanged widget is sent again. iOS wakes an app for only a few background pushes an hour,
 * and a heartbeat spends the same allowance as real news, so an iPhone gets one before its widget gives
 * up on old content (two hours) and no more.
 */
const WIDGET_HEARTBEAT_MS: Record<PushPlatform, number> = {
  ios: 90 * 60_000,
  android: 4 * 60_000,
};
/** A held-back update is still worth showing for this long; the phone refuses older ones. */
const WIDGET_TTL_S = 60 * 60;
/** At most this many pushes reach one phone per tick; the rest wait for later ticks. */
const MAX_PER_TICK = 3;
/** Events one phone is still owed beyond its per-tick cap; past this, the oldest are dropped with a warning. */
const MAX_BACKLOG = 30;
/** A push Expo could not take is retried for this long, then dropped with a warning. */
const RETRY_TTL_MS = 15 * 60_000;
/** After an unreachable Expo, sends pause for this long, doubling per consecutive failure up to the cap. */
const EXPO_BACKOFF_BASE_MS = 30_000;
const EXPO_BACKOFF_CAP_MS = 10 * 60_000;
/** An Assistant tick's read of pending items and phones is reused for sends until it is this old, then re-read. */
const ASSISTANT_RECHECK_MS = 1_000;
/** A Session push covers the Assistant's notification of the same followed-session state this long. */
const SESSION_PUSH_COVER_MS = 15 * 60_000;
/** Expo advises waiting before reading receipts; the first background read happens this long after a send. */
const RECEIPT_CHECK_MS = 60_000;
/** A ticket without a receipt yet is read again with doubling delays, at most this many times. */
const RECEIPT_ATTEMPTS = 5;
/** Tickets awaiting their receipt; past this, the oldest are dropped unchecked. */
const MAX_PENDING_RECEIPTS = 2_000;
/** Receipts stay readable for about a day; an older ticket is no longer asked about. */
const RECEIPT_MAX_AGE_MS = 23 * 60 * 60_000;
/**
 * "Test from computer" reads its own receipt after these pauses, all within the budget, then answers.
 * The phone gives the whole request 12s (mobile/src/remote/host-transport.ts), so the send and the
 * reads must finish well before that.
 */
const TEST_RECEIPT_DELAYS_MS = [1_500, 2_000, 2_500];
const TEST_RECEIPT_BUDGET_MS = 8_000;
/** The shortest receipt read worth starting inside the test budget. */
const MIN_RECEIPT_READ_MS = 1_000;
const PLATFORM_LABEL: Record<ExpoPushPlatform, string> = { android: "Android", ios: "iOS" };

/** A receipt said APNs or FCM did not take an accepted message. Carries no token or message text. */
export class PushDeliveryError extends Error {
  constructor(
    readonly kind: string,
    readonly reason: string | undefined,
    readonly platform: ExpoPushPlatform | undefined,
  ) {
    super(
      `${platform ? `${PLATFORM_LABEL[platform]} delivery failed` : "Delivery failed"} (${kind}${reason ? `: ${reason}` : ""})`,
    );
    this.name = "PushDeliveryError";
  }
}

/** An accepted ticket whose receipt is still owed. `to` is the push token and is never logged. */
type PendingReceipt = { to: string; sentAt: number; dueAt: number; attempts: number };

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

const sessionPushKey = (deviceHash: string, event: Pick<PushEvent, "sessionId" | "kind">) =>
  `${deviceHash}\n${event.sessionId}\n${event.kind}`;

/** An event owed to a phone; `failedSince` is set once Expo has refused it, which starts its retry window. */
type QueuedEvent = PushEvent & { failedSince?: number };

/** Pending Assistant items and phones as read at `readAt`, keyed for lookup by id and device hash. */
type AssistantView = {
  readAt: number;
  pending: Map<string, AssistantNotification>;
  phones: Map<string, PushRecipient>;
};

/** First occurrence of each kind + session, so a session re-reported while queued is sent once. */
function uniqueEvents<T extends PushEvent>(events: T[]): T[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    const key = `${event.kind}:${event.sessionId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function retainNewest(events: QueuedEvent[]): QueuedEvent[] {
  if (events.length <= MAX_BACKLOG) return events;
  hostWarnDeduped(
    `Push notifications: ${events.length - MAX_BACKLOG} queued event(s) dropped; a phone's backlog is full.`,
  );
  return events.slice(-MAX_BACKLOG);
}

type Dependencies = {
  store: PushDeviceStore;
  environmentId: string;
  /** Every top-level conversation on this Host. */
  sessions: () => Promise<HostSessionSummary[]>;
  /** Pending Assistant notifications with the Host's own delivery verdicts; absent disables that channel. */
  assistant?: AssistantPushSource;
  assistantLedger?: AssistantPushLedger;
  /** Resolves legacy duplicate folder ids to the canonical project id before sending push data. */
  canonicalProjectId?: (projectId: string) => Promise<string>;
  /**
   * Whether the owner's desktop shows this project now. A project in a locked group, or one whose
   * state is unknown because no desktop is open, answers false and its names stay out of a push.
   */
  projectVisible?: (projectId: string) => Promise<boolean>;
  /** Whether the owner uses some computer with the desktop app open, also in the background. */
  ownerAtComputer?: () => Promise<boolean>;
  /** Native-authorized configured Telegram channel; runs even when no phone is paired. */
  telegram?: () => Promise<void>;
  /** Remote-answerable owner approvals; absent disables that channel. */
  approvals?: ApprovalRegistry;
  send?: typeof sendExpoPush;
  /** Reads delivery receipts for accepted tickets. */
  receipts?: typeof fetchExpoReceipts;
  /** Delay before the first background receipt read. */
  receiptCheckMs?: number;
  /** Pauses between the test push's own receipt reads. */
  testReceiptDelaysMs?: readonly number[];
  /** Waits in the test push's receipt poll; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Durable notification timestamps use wall time, never the desktop heartbeat clock. */
  wallNow?: () => number;
  pollMs?: number;
  /** Releases what `sessions` listens to when the service stops. */
  onStop?: () => void;
};

/**
 * Sends conversation events while the owner is at no computer. Assistant reports use their
 * independent phone settings, also meanwhile, except those about a conversation's own events.
 */
export class PushNotifications {
  private snapshot: PushSnapshot | undefined;
  private widgetIdentity = "";
  private widgetSentAt: Record<PushPlatform, number> = { ios: 0, android: 0 };
  private presence = new Map<string, number>();
  /** Events waiting for a phone's later ticks, keyed by the phone's device hash. Memory only. */
  private backlog = new Map<string, QueuedEvent[]>();
  /** When a Session event push last reached a phone, by phone, session and kind. Memory only. */
  private sessionPushed = new Map<string, number>();
  /** Phones an approval push already reached, so a retry for another phone never repeats it. Memory only. */
  private approvalDelivery = new Map<string, { since: Map<string, number>; done: Set<string> }>();
  /** Last owned-event set and the recipient fingerprint it was computed under. Memory only. */
  private ownedCache: { key: string; kinds: PushEventKind[] } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;
  /** Expo is shared by every phone, so its outage backoff is global; the per-phone state above is unchanged. */
  private expoFailures = 0;
  private expoRetryAt: number | undefined;
  /** Accepted tickets whose receipt is still owed, oldest first. Memory only. */
  private pendingReceipts = new Map<string, PendingReceipt>();
  private receiptTimer: ReturnType<typeof setTimeout> | undefined;
  private receiptCheck: Promise<void> | undefined;
  private readonly now: () => number;
  private readonly send: typeof sendExpoPush;
  private readonly receipts: typeof fetchExpoReceipts;

  constructor(private readonly deps: Dependencies) {
    this.now = deps.now ?? monotonicNow;
    this.send = deps.send ?? sendExpoPush;
    this.receipts = deps.receipts ?? fetchExpoReceipts;
  }

  /** Reported on each desktop heartbeat: focused window with recent input. */
  desktopPresence(clientId: string, active: boolean): void {
    if (active) this.presence.set(clientId, this.now());
    else this.presence.delete(clientId);
  }

  desktopActive(): boolean {
    for (const [clientId, at] of this.presence) {
      if (elapsedSince(at, this.now()) <= DESKTOP_PRESENCE_MS) return true;
      // A closed window stops reporting; drop it so the map cannot grow.
      this.presence.delete(clientId);
    }
    return false;
  }

  /** Asked only when something would be pushed: the answer can need a native read. */
  private async atComputer(): Promise<boolean> {
    if (this.desktopActive()) return true;
    try {
      return (await this.deps.ownerAtComputer?.()) ?? false;
    } catch {
      return false;
    }
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule();
    this.scheduleReceipts();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.receiptTimer) clearTimeout(this.receiptTimer);
    this.receiptTimer = undefined;
    this.pendingReceipts.clear();
    this.deps.onStop?.();
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.tick().then(
        () => this.schedule(),
        (error: unknown) => {
          hostWarnDeduped(
            `Push notifications: ${error instanceof Error ? error.message : String(error)}`,
          );
          this.schedule();
        },
      );
    }, this.deps.pollMs ?? POLL_MS);
    this.timer.unref?.();
  }

  /** One read of every conversation; exported for tests. */
  async tick(): Promise<void> {
    try {
      await this.deps.telegram?.();
    } catch {
      hostWarnDeduped("Assistant Telegram delivery is unavailable; mobile push remains active.");
    }
    const recipients = await this.deps.store.recipients();
    if (recipients.length === 0) {
      // Nobody to notify: skip the list read, and start from a fresh baseline later.
      this.snapshot = undefined;
      this.widgetIdentity = "";
      this.backlog.clear();
      this.approvalDelivery.clear();
      return;
    }
    // Widget updates are silent, so the banner choices do not decide them. Turning notifications off on the
    // phone, or muting this computer there, removes its registration and ends them too.
    const widgetRecipients = recipients.filter((r) => r.widgetUpdates === true);
    const away = !this.desktopActive();
    if (!away && widgetRecipients.length === 0) {
      // Nothing needs the session list: conversation pushes are suppressed while the desktop is in use and
      // no widget wants an update. Skip the read; the next away tick starts from a fresh baseline, so
      // transitions the desktop's user already saw are not owed later.
      this.snapshot = undefined;
      this.backlog.clear();
      await this.channel("Assistant", () => this.tickAssistant(recipients));
      return;
    }
    const sessions = await this.deps.sessions();
    const widget = widgetPushPayload(sessions, (this.deps.wallNow ?? Date.now)());
    const widgetIdentity = `${widgetPushIdentity(widget)}:${JSON.stringify(widgetRecipients.map((r) => [r.deviceHash, r.pushToken]).sort())}`;
    const widgetChanged = widgetIdentity !== this.widgetIdentity;
    const widgetDue = widgetRecipients.filter(
      (r) =>
        widgetChanged ||
        widget.at - this.widgetSentAt[r.platform] >= WIDGET_HEARTBEAT_MS[r.platform],
    );
    if (widgetChanged || widgetDue.length > 0) {
      // Data-only delivery reaches headless tasks. The registration itself is the consent.
      // An unchanged heartbeat only refreshes the widget's expiry, so it goes at normal priority: Android
      // Doze batches it instead of waking the phone. iOS background pushes must use apns-priority 5.
      const messages = widgetDue.map((r): ExpoPushMessage => ({
        to: r.pushToken,
        data: {
          kind: "widget",
          environmentId: this.deps.environmentId,
          widget: JSON.stringify(widget),
        },
        priority: widgetChanged && r.platform === "android" ? "high" : "normal",
        _contentAvailable: true,
        collapseId: `bycoda-widget-${this.deps.environmentId}`,
        ttl: WIDGET_TTL_S,
      }));
      try {
        // A throttled phone or a failed request leaves the identity uncommitted, so the next tick sends the
        // widget again. Replay is safe here: the message is data-only and its collapseId replaces a duplicate.
        if ((await this.deliver(messages)).length === 0) {
          this.widgetIdentity = widgetIdentity;
          for (const { platform } of widgetDue) this.widgetSentAt[platform] = widget.at;
        }
      } catch {
        hostWarnDeduped("Widget push delivery unavailable; session notifications remain active.");
      }
    }
    const { events, next } = detectPushEvents(this.snapshot, sessions);
    this.snapshot = next;
    const owed =
      events.length > 0 || this.backlog.size > 0 || !!this.deps.approvals?.unpushed().length;
    const toPhone = away && !(owed && (await this.atComputer()));
    // Events of a time the owner was at a computer were announced there; they are not owed later.
    if (toPhone) await this.channel("Session", () => this.deliverEvents(recipients, events));
    else this.backlog.clear();
    await this.channel("Assistant", () => this.tickAssistant(recipients));
    if (toPhone) await this.channel("Approval", () => this.tickApprovals(recipients));
  }

  /**
   * Whether this phone's quiet hours hold a push back now. Only what waits for the owner is urgent,
   * and only while the phone lets urgent notifications through. The Inbox reads the conversations
   * themselves, so an event that was not pushed is still there.
   */
  private quiet(recipient: PushRecipient, urgent: boolean): boolean {
    if (urgent && recipient.assistantUrgentDuringQuiet) return false;
    return inQuietHours(recipient.quietHours, (this.deps.wallNow ?? Date.now)());
  }

  /** One channel's failure is logged and never skips the channels after it. */
  private async channel(name: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      hostWarnDeduped(
        `Push notifications: ${name} delivery failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Each phone gets at most MAX_PER_TICK events per tick. The rest wait in that phone's bounded backlog
   * and go out on later ticks. Preferences and quiet hours are checked on every send, so a turned-off
   * kind stops here and an event of the quiet hours is not owed after them.
   */
  private async deliverEvents(recipients: PushRecipient[], events: PushEvent[]): Promise<void> {
    const now = this.now();
    // Rebuilt from the current recipients, so a removed phone's backlog is dropped with it.
    const plan = recipients.map((recipient) => {
      const owed = (this.backlog.get(recipient.deviceHash) ?? []).filter((event) => {
        if (
          event.kind === "input" &&
          events.some(
            (current) =>
              current.kind === "input" &&
              current.sessionId === event.sessionId &&
              current.inputKind !== event.inputKind,
          )
        )
          return false;
        const fresh =
          event.failedSince === undefined || elapsedSince(event.failedSince, now) <= RETRY_TTL_MS;
        if (!fresh)
          hostWarnDeduped(
            "Push notifications: a push Expo could not take was dropped after retrying.",
          );
        return fresh;
      });
      const queue = uniqueEvents<QueuedEvent>(
        [...owed, ...events].filter(
          (event) => recipient.events[event.kind] && !this.quiet(recipient, event.kind === "input"),
        ),
      );
      return {
        recipient,
        sending: queue.slice(0, MAX_PER_TICK),
        waiting: queue.slice(MAX_PER_TICK),
      };
    });
    this.backlog.clear();
    for (const { recipient, waiting } of plan)
      if (waiting.length > 0) this.backlog.set(recipient.deviceHash, retainNewest(waiting));
    // Asked at send time, so a project locked while its event waited in a backlog stays unnamed.
    const visible = new Set<string>();
    await Promise.all(
      [...new Set(plan.flatMap(({ sending }) => sending.map((event) => event.projectId)))].map(
        async (projectId) => {
          if (await this.projectNamed(projectId)) visible.add(projectId);
        },
      ),
    );
    const entries = plan.flatMap(({ recipient, sending }) =>
      sending.map((event) => ({
        recipient,
        event,
        message: this.message(recipient, event, visible.has(event.projectId)),
      })),
    );
    // Only what Expo certainly did not take returns to the queue (throttled, never sent): accepted or
    // unknown-outcome pushes are never sent twice, and the retry window starts at the first refusal.
    const unsent = new Set(await this.attempt(entries.map((entry) => entry.message)));
    for (const [key, at] of this.sessionPushed)
      if (elapsedSince(at, now) > SESSION_PUSH_COVER_MS) this.sessionPushed.delete(key);
    for (const { recipient, event, message } of entries)
      if (!unsent.has(message))
        this.sessionPushed.set(sessionPushKey(recipient.deviceHash, event), now);
    for (const { recipient } of plan) {
      const refused = entries
        .filter((entry) => entry.recipient === recipient && unsent.has(entry.message))
        .map(({ event }): QueuedEvent => ({ ...event, failedSince: event.failedSince ?? now }));
      if (refused.length === 0) continue;
      const waiting = this.backlog.get(recipient.deviceHash) ?? [];
      this.backlog.set(recipient.deviceHash, retainNewest(uniqueEvents([...refused, ...waiting])));
    }
  }

  /**
   * An approval that waits while nobody uses the desktop reaches each interested phone once. The message
   * carries no operation text; the phone opens the approval and reads the full summary from the Host.
   * A phone in quiet hours is still owed the push: it goes out afterwards if the approval still waits.
   */
  private async tickApprovals(recipients: PushRecipient[]): Promise<void> {
    const registry = this.deps.approvals;
    if (!registry) return;
    const unpushed = registry.unpushed();
    // A resolved or expired approval no longer needs its delivery record.
    const live = new Set(unpushed.map((item) => item.id));
    for (const id of this.approvalDelivery.keys())
      if (!live.has(id)) this.approvalDelivery.delete(id);
    const now = this.now();
    const wanted = recipients.filter((recipient) => recipient.events.approvals);
    const held = wanted.filter((recipient) => this.quiet(recipient, true));
    const interested = wanted.filter((recipient) => !held.includes(recipient));
    const owes = (id: string, phones: PushRecipient[]) =>
      phones.some((phone) => !this.approvalDelivery.get(id)?.done.has(phone.deviceHash));
    // Only the first few go out this tick; the rest stay unpushed and are picked up by later ticks.
    // One that only quiet phones still wait for is left out, so it cannot use up another phone's turn.
    const waiting = unpushed
      .filter((item) => owes(item.id, interested) || !owes(item.id, held))
      .slice(0, MAX_PER_TICK);
    if (waiting.length === 0) return;
    const entries = waiting.flatMap((item) => {
      const state = this.approvalDelivery.get(item.id) ?? {
        since: new Map<string, number>(),
        done: new Set<string>(),
      };
      this.approvalDelivery.set(item.id, state);
      // Each phone's retry window starts with its own first attempt, so quiet hours never use it up.
      for (const { deviceHash } of interested)
        if (!state.since.has(deviceHash)) state.since.set(deviceHash, now);
      return interested
        .filter((recipient) => !state.done.has(recipient.deviceHash))
        .map((recipient) => ({
          item,
          recipient,
          message: {
            to: recipient.pushToken,
            title: recipient.title,
            body: recipient.texts.approvals,
            data: {
              kind: "approval",
              approvalId: item.id,
              environmentId: this.deps.environmentId,
            },
            sound: "default",
            channelId: pushChannel(recipient, "needs-you"),
            priority: "high",
          } satisfies ExpoPushMessage,
        }));
    });
    const unsent = new Set(await this.attempt(entries.map((entry) => entry.message)));
    for (const { item, recipient, message } of entries)
      if (!unsent.has(message)) this.approvalDelivery.get(item.id)?.done.add(recipient.deviceHash);
    // Marked pushed once every interested phone is settled (accepted or unknown outcome, which is never
    // replayed) or after the retry window; until then a certainly refused phone is retried alone.
    for (const item of waiting) {
      const state = this.approvalDelivery.get(item.id);
      if (!state) continue;
      const unsettled = interested.filter((phone) => !state.done.has(phone.deviceHash));
      const expired = unsettled.filter(
        (phone) => elapsedSince(state.since.get(phone.deviceHash) ?? now, now) > RETRY_TTL_MS,
      );
      for (const phone of expired) state.done.add(phone.deviceHash);
      if (expired.length)
        hostWarnDeduped("Push notifications: an approval push was dropped after retrying.");
      if (expired.length < unsettled.length) continue;
      // Settled for the phones that may ring; the quiet ones follow after their hours.
      if (owes(item.id, held)) continue;
      registry.markPushed(item.id);
      this.approvalDelivery.delete(item.id);
    }
  }

  /**
   * Phones receive their configured Assistant channel independently of desktop
   * activity. Urgent reminders stop on acknowledgement.
   */
  private async tickAssistant(recipients: PushRecipient[]): Promise<void> {
    const { assistant, assistantLedger: ledger } = this.deps;
    if (!assistant || !ledger || !recipients.some((recipient) => recipient.events.assistant))
      return;
    // One read of the pending items per tick, reusing the recipients already fetched for this tick.
    let view = await this.readAssistantView(assistant, recipients);
    const sends: { deviceHash: string; id: string }[] = [];
    for (const phone of view.phones.values()) {
      if (!phone.events.assistant) continue;
      for (const item of view.pending.values()) {
        // The Session channel already told this phone about this followed-session state: record
        // the occurrence as delivered, also for an item its quiet hours still hold back.
        const event = followedSessionPushEvent(item.id);
        const pushedAt = event && this.sessionPushed.get(sessionPushKey(phone.deviceHash, event));
        const pushed =
          pushedAt !== undefined && elapsedSince(pushedAt, this.now()) <= SESSION_PUSH_COVER_MS;
        const announced = !pushed && !!event && (await this.atComputer());
        // A conversation that waits for the owner is still owed once they leave the computer.
        if (announced && event?.kind === "input") continue;
        if (pushed || announced) {
          const occurrence = await ledger.reserve(
            phone.deviceHash,
            item,
            (this.deps.wallNow ?? Date.now)(),
          );
          if (occurrence !== null) await ledger.accept(phone.deviceHash, item.id, occurrence);
          continue;
        }
        if (assistantPushAllowed(item, phone, (this.deps.wallNow ?? Date.now)()))
          sends.push({ deviceHash: phone.deviceHash, id: item.id });
      }
    }
    if (sends.length === 0) return;
    // One receipt per occurrence: a partial or unknown Expo result never permits a restart replay.
    for (const send of sends) {
      // Unsent reminders stay pending (no reservation) and go out on a later tick once Expo is back.
      if (!this.expoOpen()) break;
      // A fresh read only once the view is old, so an acknowledgement or a removed phone stops the send within the recheck age.
      if (elapsedSince(view.readAt, this.now()) > ASSISTANT_RECHECK_MS)
        view = await this.readAssistantView(assistant);
      const current = view.pending.get(send.id);
      const recipient = view.phones.get(send.deviceHash);
      if (
        !current ||
        !recipient ||
        !assistantPushAllowed(current, recipient, (this.deps.wallNow ?? Date.now)())
      )
        continue;
      const occurrence = await ledger.reserve(
        recipient.deviceHash,
        current,
        (this.deps.wallNow ?? Date.now)(),
      );
      if (occurrence === null) continue;
      let result: ExpoPushResult;
      try {
        result = await this.send([
          assistantPushMessage(recipient, current, this.deps.environmentId),
        ]);
      } catch (error) {
        // The outcome is unknown, so the reservation stays fenced (no replay); other reminders go on.
        if (error instanceof ExpoPushError) {
          await this.settle(error.partial);
          if (error.unreachable) this.recordExpo(false);
        }
        hostWarnDeduped(
          "Assistant push delivery was not confirmed; reminder is retained without replay.",
        );
        continue;
      }
      this.recordExpo(true);
      for (const token of result.unregistered) await this.deps.store.forgetToken(token);
      if (result.failed === 0 && result.unregistered.length === 0)
        await ledger.accept(send.deviceHash, send.id, occurrence);
      else
        hostWarnDeduped(
          "Assistant push delivery was not confirmed; reminder is retained without replay.",
        );
    }
  }

  /** One Assistant profile read and one recipient read; their timestamp starts the recheck age. */
  private async readAssistantView(
    assistant: AssistantPushSource,
    knownRecipients?: PushRecipient[],
  ): Promise<AssistantView> {
    const [pending, phones] = knownRecipients
      ? [await assistant(), knownRecipients]
      : await Promise.all([assistant(), this.deps.store.recipients()]);
    return {
      readAt: this.now(),
      pending: new Map(pending.map((item) => [item.id, item])),
      phones: new Map(phones.map((phone) => [phone.deviceHash, phone])),
    };
  }

  /**
   * The event kinds at least one registered phone receives from this Host. The desktop leaves those
   * to the Host instead of also reporting them to the account, which would push the same phone twice.
   */
  async ownedEvents(): Promise<PushEventKind[]> {
    // Read the fingerprint before the rows: a change in between leaves a stale key, so the next beat recomputes.
    const key = await this.deps.store.recipientsFingerprint();
    if (this.ownedCache?.key === key) return this.ownedCache.kinds;
    const recipients = await this.deps.store.recipients();
    const kinds = PUSH_EVENT_KINDS.filter((kind) =>
      recipients.some((recipient) => recipient.events[kind]),
    );
    this.ownedCache = { key, kinds };
    return kinds;
  }

  /**
   * Conversation reminders that fell due: every phone that takes conversation events hears about
   * them while nobody uses the desktop (a used desktop shows its own banner). The reminder row is
   * already marked fired, so a push Expo refuses is not retried. At most MAX_PER_TICK go out. The
   * owner chose the time, so a reminder counts as urgent in quiet hours. The session title is sent
   * only for a project known to be visible; otherwise the phone's own wording stands in for it.
   */
  async remind(
    reminders: readonly { sessionId: string; projectId: string; title: string }[],
  ): Promise<void> {
    if (reminders.length === 0 || (await this.atComputer())) return;
    const recipients = (await this.deps.store.recipients()).filter(
      (recipient) =>
        (recipient.events.finished || recipient.events.input || recipient.events.failed) &&
        !this.quiet(recipient, true),
    );
    const resolveProject = this.deps.canonicalProjectId;
    const normalized = await Promise.all(
      reminders.slice(0, MAX_PER_TICK).map(async (item) => ({
        ...item,
        projectId: resolveProject ? await resolveProject(item.projectId) : item.projectId,
        named: await this.projectNamed(item.projectId),
      })),
    );
    const messages = recipients.flatMap((recipient) =>
      normalized.map((item): ExpoPushMessage => ({
        to: recipient.pushToken,
        title: recipient.title,
        body:
          (item.named && recipient.showDetails !== false && item.title.trim()) ||
          (recipient.texts.reminder ?? REMINDER_PUSH_TEXT),
        data: {
          kind: "reminder",
          sessionId: item.sessionId,
          projectId: item.projectId,
          environmentId: this.deps.environmentId,
        },
        sound: "default",
        channelId: pushChannel(recipient, "needs-you"),
        priority: "high",
      })),
    );
    await this.attempt(messages);
  }

  /**
   * An external MCP client waits for owner consent: every phone that takes approval pushes hears
   * about it at once, whether or not the desktop is in use (the request expires in two minutes).
   * The message names no client; the phone reads the request from the Host. Never retried.
   */
  async mcpConsent(consentId: string): Promise<void> {
    const recipients = (await this.deps.store.recipients()).filter(
      (recipient) => recipient.events.approvals && !this.quiet(recipient, true),
    );
    await this.attempt(
      recipients.map((recipient): ExpoPushMessage => ({
        to: recipient.pushToken,
        title: recipient.title,
        body: recipient.texts.approvals,
        data: { kind: "mcp-consent", consentId, environmentId: this.deps.environmentId },
        sound: "default",
        channelId: pushChannel(recipient, "needs-you"),
        priority: "high",
        ttl: 120,
      })),
    );
  }

  /**
   * A session needs an MCP connection signed in: every phone that takes approval pushes hears at
   * once (the request lasts five minutes). The message names neither the connection nor its
   * address; the phone lists and claims the request on the Host. Never retried.
   */
  async mcpSignIn(signInId: string): Promise<void> {
    const recipients = (await this.deps.store.recipients()).filter(
      (recipient) => recipient.events.approvals && !this.quiet(recipient, true),
    );
    await this.attempt(
      recipients.map((recipient): ExpoPushMessage => ({
        to: recipient.pushToken,
        title: recipient.title,
        body: recipient.texts.approvals,
        data: { kind: "mcp-signin", signInId, environmentId: this.deps.environmentId },
        sound: "default",
        channelId: pushChannel(recipient, "needs-you"),
        priority: "high",
        ttl: 300,
      })),
    );
  }

  /**
   * Sends a sample to the calling phone, bypassing presence and event choices, then reads its receipt
   * for a few seconds. Throws a PushDeliveryError when APNs or FCM refused it; a receipt that is not
   * ready in time leaves the answer as sent and the background check reports it later.
   */
  async test(deviceHash: string, body: string): Promise<boolean> {
    const [recipient] = await this.deps.store.recipients(deviceHash);
    if (!recipient || !this.expoOpen()) return false;
    const message = this.message(recipient, { kind: "finished", sessionId: "", projectId: "" });
    const result = await this.deliverResult([{ ...message, body, data: { kind: "test" } }]);
    const ticket = result.tickets?.find((entry) => entry.to === recipient.pushToken);
    const receipt = ticket ? await this.awaitReceipt(ticket.id) : undefined;
    if (receipt?.status === "error")
      throw new PushDeliveryError(
        receipt.error,
        receipt.reason,
        receipt.platform ?? recipient.platform,
      );
    return true;
  }

  /**
   * Polls one ticket's receipt with short pauses. The ticket leaves the background set while polled
   * and returns to it when no receipt arrived, so it is handled exactly once either way.
   */
  private async awaitReceipt(id: string): Promise<ExpoReceipt | undefined> {
    const pending = this.pendingReceipts.get(id);
    if (!pending) return undefined;
    this.pendingReceipts.delete(id);
    const started = this.now();
    for (const delay of this.deps.testReceiptDelaysMs ?? TEST_RECEIPT_DELAYS_MS) {
      const left = TEST_RECEIPT_BUDGET_MS - elapsedSince(started, this.now()) - delay;
      if (left < MIN_RECEIPT_READ_MS) break;
      await (this.deps.sleep ?? sleep)(delay);
      const read = await this.receipts([id], undefined, left);
      const receipt = read.receipts.get(id);
      if (receipt) {
        await this.handleReceipt(receipt, pending.to);
        return receipt;
      }
    }
    this.trackReceipt(id, pending);
    return undefined;
  }

  /** Fails closed: a project whose lock state cannot be read is not named. */
  private async projectNamed(projectId: string): Promise<boolean> {
    return (await this.deps.projectVisible?.(projectId).catch(() => false)) === true;
  }

  private message(recipient: PushRecipient, event: PushEvent, visible = false): ExpoPushMessage {
    const named = visible && recipient.showDetails !== false;
    const inputText =
      event.inputKind === "approval"
        ? recipient.texts.sessionApproval
        : event.inputKind === "question"
          ? recipient.texts.question
          : undefined;
    const status = inputText ?? recipient.texts[event.kind];
    return {
      to: recipient.pushToken,
      title:
        named && event.projectName ? `${event.projectName} · ${recipient.title}` : recipient.title,
      body: named && event.sessionTitle ? `${event.sessionTitle}\n${status}` : status,
      data: {
        kind: event.kind,
        ...(event.inputKind ? { inputKind: event.inputKind } : {}),
        sessionId: event.sessionId,
        projectId: event.projectId,
        environmentId: this.deps.environmentId,
      },
      sound: "default",
      channelId: pushChannel(recipient, event.kind === "input" ? "needs-you" : "finished"),
      priority: "high",
    };
  }

  /**
   * Sends, forgets dead tokens and returns the messages Expo did not take that may be sent again. Throws on a refused request.
   * While Expo is in outage backoff nothing is sent and every message is returned as still owed.
   */
  private async deliver(messages: ExpoPushMessage[]): Promise<ExpoPushMessage[]> {
    return (await this.deliverResult(messages)).retry ?? [];
  }

  /** `deliver` with Expo's full result; while in backoff every message is returned in `retry`. */
  private async deliverResult(messages: ExpoPushMessage[]): Promise<ExpoPushResult> {
    if (messages.length === 0) return { unregistered: [], failed: 0 };
    if (!this.expoOpen()) return { unregistered: [], failed: 0, retry: messages };
    let result: ExpoPushResult;
    try {
      result = await this.send(messages);
    } catch (error) {
      // Earlier batches of this request were accepted; their dead tokens are still forgotten.
      if (error instanceof ExpoPushError) {
        await this.settle(error.partial);
        if (error.unreachable) this.recordExpo(false);
      }
      throw error;
    }
    this.recordExpo(true);
    await this.settle(result);
    return result;
  }

  /** False while an unreachable Expo is in backoff; sends are skipped and their messages stay owed. */
  private expoOpen(): boolean {
    return this.expoRetryAt === undefined || this.now() >= this.expoRetryAt;
  }

  /** Starts a backoff after an unreachable Expo, doubling per consecutive failure; any success resets it. */
  private recordExpo(reachable: boolean): void {
    if (reachable) {
      this.expoFailures = 0;
      this.expoRetryAt = undefined;
      return;
    }
    this.expoFailures++;
    const delay = Math.min(
      EXPO_BACKOFF_CAP_MS,
      EXPO_BACKOFF_BASE_MS * 2 ** (this.expoFailures - 1),
    );
    this.expoRetryAt = this.now() + delay;
    hostWarnDeduped("Push notifications: Expo is unreachable; sends pause with backoff.");
  }

  private async settle(result: ExpoPushResult): Promise<void> {
    // One failed store write must not keep the other dead tokens of this result: a token left behind is reported again by Expo.
    for (const token of result.unregistered)
      await this.deps.store
        .forgetToken(token)
        .catch(() =>
          hostWarnDeduped("Push notifications: a dead push token could not be forgotten."),
        );
    if (result.failed > 0)
      hostWarnDeduped(`Push notifications: Expo refused ${result.failed} message(s)`);
    const now = this.now();
    for (const ticket of result.tickets ?? [])
      this.trackReceipt(ticket.id, {
        to: ticket.to,
        sentAt: now,
        dueAt: now + (this.deps.receiptCheckMs ?? RECEIPT_CHECK_MS),
        attempts: 0,
      });
  }

  /** Adds a ticket to the bounded receipt set and makes sure a check is scheduled. */
  private trackReceipt(id: string, pending: PendingReceipt): void {
    this.pendingReceipts.delete(id);
    this.pendingReceipts.set(id, pending);
    if (this.pendingReceipts.size > MAX_PENDING_RECEIPTS) {
      const drop = this.pendingReceipts.size - MAX_PENDING_RECEIPTS;
      for (const key of [...this.pendingReceipts.keys()].slice(0, drop))
        this.pendingReceipts.delete(key);
      hostWarnDeduped(
        "Push notifications: delivery receipts were skipped; too many pushes await their receipt.",
      );
    }
    this.scheduleReceipts();
  }

  /** One unref'd timer for the earliest due receipt; nothing runs before `start` or after `stop`. */
  private scheduleReceipts(): void {
    if (this.stopped || this.receiptTimer || this.receiptCheck || this.pendingReceipts.size === 0)
      return;
    const now = this.now();
    let due = Infinity;
    for (const pending of this.pendingReceipts.values()) due = Math.min(due, pending.dueAt);
    this.receiptTimer = setTimeout(
      () => {
        this.receiptTimer = undefined;
        this.checkReceipts().catch((error: unknown) =>
          hostWarnDeduped(
            `Push notifications: delivery receipts could not be checked: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      },
      Math.max(1_000, due - now),
    );
    this.receiptTimer.unref?.();
  }

  /**
   * Reads the receipts that are due. A refused delivery is logged, a dead token is forgotten, and a
   * ticket without a receipt is asked about again later, a bounded number of times. Never throws.
   */
  async checkReceipts(): Promise<void> {
    if (this.receiptCheck) return this.receiptCheck;
    this.receiptCheck = this.readDueReceipts()
      .catch((error: unknown) =>
        hostWarnDeduped(
          `Push notifications: delivery receipts could not be checked: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      .finally(() => {
        this.receiptCheck = undefined;
        this.scheduleReceipts();
      });
    return this.receiptCheck;
  }

  private async readDueReceipts(): Promise<void> {
    const now = this.now();
    const due: [string, PendingReceipt][] = [];
    for (const [id, pending] of this.pendingReceipts) {
      if (elapsedSince(pending.sentAt, now) > RECEIPT_MAX_AGE_MS) this.pendingReceipts.delete(id);
      else if (pending.dueAt <= now) due.push([id, pending]);
    }
    if (due.length === 0) return;
    const read = await this.receipts(due.map(([id]) => id));
    if (read.failure)
      hostWarnDeduped(`Push notifications: delivery receipts unavailable: ${read.failure}`);
    for (const [id, pending] of due) {
      // A ticket polled by a test push meanwhile was already handled there.
      if (this.pendingReceipts.get(id) !== pending) continue;
      const receipt = read.receipts.get(id);
      if (receipt) {
        this.pendingReceipts.delete(id);
        await this.handleReceipt(receipt, pending.to);
        continue;
      }
      pending.attempts++;
      if (pending.attempts >= RECEIPT_ATTEMPTS) {
        this.pendingReceipts.delete(id);
        continue;
      }
      pending.dueAt =
        this.now() + (this.deps.receiptCheckMs ?? RECEIPT_CHECK_MS) * 2 ** pending.attempts;
    }
  }

  /** A refused delivery is logged with its platform; a token APNs or FCM no longer knows is forgotten. */
  private async handleReceipt(receipt: ExpoReceipt, to: string): Promise<void> {
    if (receipt.status === "ok") return;
    if (receipt.error === "DeviceNotRegistered") {
      await this.deps.store
        .forgetToken(to)
        .catch(() =>
          hostWarnDeduped("Push notifications: a dead push token could not be forgotten."),
        );
      return;
    }
    let platform = receipt.platform;
    if (!platform)
      platform = await this.deps.store.recipients().then(
        (recipients) => recipients.find((recipient) => recipient.pushToken === to)?.platform,
        () => undefined,
      );
    hostWarnDeduped(
      `Push notifications: ${new PushDeliveryError(receipt.error, receipt.reason, platform).message}`,
    );
  }

  /**
   * Like `deliver`, but a failed request never throws: it returns only the messages Expo certainly did
   * not take (explicit throttle, batches never sent). An unexpected error from the sender has an unknown
   * outcome, so it returns nothing and the messages are never replayed.
   */
  private async attempt(messages: ExpoPushMessage[]): Promise<ExpoPushMessage[]> {
    try {
      return await this.deliver(messages);
    } catch (error) {
      hostWarnDeduped(
        `Push notifications: ${error instanceof Error ? error.message : String(error)}`,
      );
      return error instanceof ExpoPushError ? (error.partial.retry ?? []) : [];
    }
  }
}
