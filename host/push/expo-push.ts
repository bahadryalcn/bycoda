/** Expo's push service relays to APNs and FCM; it needs no account key for sending. */
export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
/** Delivery outcomes from APNs and FCM, readable for about a day after a ticket was issued. */
export const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
const BATCH = 100;
/** Expo reads at most this many receipt ids per request. */
const RECEIPT_BATCH = 1000;
const DEADLINE_MS = 15_000;

/** Android channels: "bycoda" always exists on a phone, the others only on one that says so. */
export type PushChannel = "bycoda" | "needs-you" | "finished" | "assistant";

export type ExpoPushMessage = {
  to: string;
  title?: string;
  body?: string;
  data: Record<string, string>;
  sound?: "default";
  channelId?: PushChannel;
  /** "normal" lets Android Doze batch a data-only message and maps to apns-priority 5 on iOS. */
  priority: "high" | "normal";
  _contentAvailable?: boolean;
  collapseId?: string;
  ttl?: number;
};

export type ExpoPushResult = {
  /** Tokens Expo reports as no longer registered: the app was removed or the token rotated. */
  unregistered: string[];
  /** Messages Expo did not accept for another reason. */
  failed: number;
  /**
   * Ticket ids of the messages Expo accepted, with the token each was sent to. Acceptance is not
   * delivery: the receipt for the id says whether APNs or FCM took the message. Absent from older or
   * test senders, which then skip the receipt check.
   */
  tickets?: ExpoPushTicket[];
  /**
   * Messages Expo explicitly refused before processing (request or message throttled) and batches that
   * were never sent. Messages with an unknown outcome (network error, deadline, 5xx, unreadable reply)
   * are never listed: Expo may have accepted them, so a retry could repeat a delivered push.
   * Absent means nothing to retry.
   */
  retry?: ExpoPushMessage[];
};

/**
 * A batch was not accepted. `partial` keeps what earlier batches already reported. `unreachable` marks a
 * transport outage (network, deadline, 5xx, throttle, unreadable reply) rather than a request Expo called
 * invalid, so the push service backs off before it sends again.
 */
export class ExpoPushError extends Error {
  constructor(
    message: string,
    readonly partial: ExpoPushResult,
    readonly unreachable = false,
  ) {
    super(message);
    this.name = "ExpoPushError";
  }
}

/** An accepted message. `to` stays inside the Host: it is a push token and is never logged. */
export type ExpoPushTicket = { id: string; to: string };

type Ticket = { id?: unknown; status?: unknown; details?: { error?: unknown } };

/** Expo ticket and receipt ids are UUIDs; anything else is not sent back to Expo. */
const ticketId = (value: unknown): string | undefined =>
  typeof value === "string" && /^[\w-]{1,100}$/.test(value) ? value : undefined;

/**
 * Only an explicit throttle proves Expo refused the request before processing it. A 5xx does not:
 * Expo documents no guarantee that a failing request delivered nothing, so it stays unknown.
 */
const definitelyRefusedStatus = (status: number): boolean => status === 429;

/**
 * Sends in batches of 100 with a deadline per request. Throws an ExpoPushError when a batch is not
 * accepted: its `partial` result lists the batches already accepted and, in `retry`, only the messages
 * that are safe to send again (an explicitly throttled batch and the batches never sent). A batch with an
 * unknown outcome is not in `retry`.
 */
export async function sendExpoPush(
  messages: readonly ExpoPushMessage[],
  fetchImpl: typeof fetch = fetch,
): Promise<ExpoPushResult> {
  const result: ExpoPushResult = { unregistered: [], failed: 0 };
  const retry: ExpoPushMessage[] = [];
  for (let start = 0; start < messages.length; start += BATCH) {
    const batch = messages.slice(start, start + BATCH);
    let reason: string | undefined;
    let refused = false;
    let unreachable = false;
    let tickets: Ticket[] = [];
    try {
      const response = await fetchImpl(EXPO_PUSH_URL, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(DEADLINE_MS),
      });
      if (!response.ok) {
        reason = `Expo push rejected the request (${response.status})`;
        refused = definitelyRefusedStatus(response.status);
        // A throttle or server error means Expo cannot take traffic now; other 4xx mean our request is invalid.
        unreachable = response.status === 429 || response.status >= 500;
      } else {
        try {
          const payload = (await response.json()) as { data?: unknown };
          if (Array.isArray(payload.data)) tickets = payload.data as Ticket[];
        } catch {
          // Accepted but unreadable: the outcome is unknown, so it is not retried.
          reason = "Expo push returned an unreadable response";
          unreachable = true;
        }
      }
    } catch (error) {
      // Network failure or deadline: the request may have reached Expo and been accepted, so unknown.
      reason = error instanceof Error ? error.message : String(error);
      unreachable = true;
    }
    if (reason !== undefined) {
      // Later batches were never sent; they are still owed. This batch only if Expo refused it outright.
      retry.push(...(refused ? batch : []), ...messages.slice(start + BATCH));
      throw new ExpoPushError(reason, { ...result, retry }, unreachable);
    }
    batch.forEach((message, index) => {
      const ticket = tickets[index];
      if (ticket?.status === "ok") {
        const id = ticketId(ticket.id);
        if (id) (result.tickets ??= []).push({ id, to: message.to });
        return;
      }
      const error = ticket?.details?.error;
      if (error === "DeviceNotRegistered") result.unregistered.push(message.to);
      else {
        result.failed++;
        if (error === "MessageRateExceeded") retry.push(message);
      }
    });
  }
  if (retry.length > 0) result.retry = retry;
  return result;
}

export type ExpoPushPlatform = "android" | "ios";

/**
 * What APNs or FCM did with an accepted message. `error` is Expo's error kind (DeviceNotRegistered,
 * DeveloperError, InvalidCredentials, MessageTooBig, ...); `reason` is a short provider summary such as
 * "FCM 403 PERMISSION_DENIED". Neither carries a push token, message text or a raw response.
 */
export type ExpoReceipt =
  | { status: "ok" }
  | { status: "error"; error: string; reason?: string; platform?: ExpoPushPlatform };

export type ExpoReceiptsResult = {
  /** Receipts Expo returned. An id missing here and from `unavailable` has no receipt yet. */
  receipts: Map<string, ExpoReceipt>;
  /** Ids whose request failed (network, deadline, refused, unreadable): their outcome is still unknown. */
  unavailable: string[];
  /** Why the first failed request failed, safe to log. */
  failure?: string;
};

const errorKind = (value: unknown): string =>
  typeof value === "string" && /^[A-Za-z]{1,60}$/.test(value) ? value : "UnknownError";

/** A provider code: an APNs reason ("BadDeviceToken") or an FCM status ("PERMISSION_DENIED"). */
const providerCode = (value: unknown): string | undefined =>
  typeof value === "string" && /^[A-Za-z][A-Za-z_]{1,59}$/.test(value) ? value : undefined;

/** "FCM 403 PERMISSION_DENIED" from `details.fcm`, or "APNs 403 InvalidProviderToken" from `details.apns`. */
function providerReason(label: string, detail: unknown): string | undefined {
  if (typeof detail !== "object" || detail === null) return undefined;
  const fields = detail as Record<string, unknown>;
  const status = [fields.httpStatus, fields.statusCode, fields.status].find(
    (value): value is number =>
      Number.isInteger(value) && (value as number) >= 100 && (value as number) < 600,
  );
  let code = providerCode(fields.reason) ?? providerCode(fields.errorCode);
  if (!code && typeof fields.response === "string") {
    // The raw provider reply can carry identifiers; only its status or reason code is kept.
    const match = /"(?:status|reason)"\s*:\s*"([A-Za-z][A-Za-z_]{1,59})"/.exec(fields.response);
    code = match?.[1];
  }
  if (status === undefined && !code) return undefined;
  return [label, status, code].filter((part) => part !== undefined).join(" ");
}

function readReceipt(value: unknown): ExpoReceipt | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const receipt = value as { status?: unknown; details?: unknown };
  if (receipt.status === "ok") return { status: "ok" };
  if (receipt.status !== "error") return undefined;
  const details = (
    typeof receipt.details === "object" && receipt.details !== null ? receipt.details : {}
  ) as { error?: unknown; fcm?: unknown; apns?: unknown };
  const platform: ExpoPushPlatform | undefined = details.fcm
    ? "android"
    : details.apns
      ? "ios"
      : undefined;
  const reason = details.fcm
    ? providerReason("FCM", details.fcm)
    : details.apns
      ? providerReason("APNs", details.apns)
      : undefined;
  return {
    status: "error",
    error: errorKind(details.error),
    ...(reason ? { reason } : {}),
    ...(platform ? { platform } : {}),
  };
}

/**
 * Reads receipts for accepted tickets in batches of 1000 with a deadline per request. Never throws: a
 * failed request lists its ids in `unavailable`, and the batches after it are still read.
 */
export async function fetchExpoReceipts(
  ids: readonly string[],
  fetchImpl: typeof fetch = fetch,
  deadlineMs = DEADLINE_MS,
): Promise<ExpoReceiptsResult> {
  const result: ExpoReceiptsResult = { receipts: new Map(), unavailable: [] };
  const valid = [...new Set(ids.filter((id) => ticketId(id) !== undefined))];
  for (let start = 0; start < valid.length; start += RECEIPT_BATCH) {
    const batch = valid.slice(start, start + RECEIPT_BATCH);
    let failure: string | undefined;
    try {
      const response = await fetchImpl(EXPO_RECEIPTS_URL, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ ids: batch }),
        signal: AbortSignal.timeout(deadlineMs),
      });
      if (!response.ok) failure = `Expo receipts rejected the request (${response.status})`;
      else {
        let data: unknown;
        try {
          data = ((await response.json()) as { data?: unknown }).data;
        } catch {
          data = undefined;
        }
        if (typeof data !== "object" || data === null || Array.isArray(data))
          failure = "Expo receipts returned an unreadable response";
        else
          for (const id of batch) {
            const receipt = readReceipt((data as Record<string, unknown>)[id]);
            if (receipt) result.receipts.set(id, receipt);
          }
      }
    } catch (error) {
      failure =
        error instanceof Error && error.name === "TimeoutError"
          ? "Expo receipts did not answer in time"
          : "Expo receipts are unreachable";
    }
    if (failure !== undefined) {
      result.unavailable.push(...batch);
      result.failure ??= failure;
    }
  }
  return result;
}
