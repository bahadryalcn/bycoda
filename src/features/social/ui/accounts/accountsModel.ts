/**
 * Pure helpers for the Accounts screen: health, labels, validated numbers and working hours.
 * React-free so they can be tested without rendering.
 */
import { formatDate, formatNumber, t } from "../../../../shared/i18n";
import { dateTimeFormat } from "../../../../shared/lib/intl";
import { formatValue } from "../../../../shared/ui/date-time/values";
import type { AutonomyLevel, AutonomyPolicy } from "../../model/autonomy";
import { SOCIAL_PLATFORM_NAMES, type Capability, type SocialAccount } from "../../model/social";

export type AccountHealth = { status: "ok" | "warn" | "error"; text: string };

export type AccountHealthInput = {
  account: SocialAccount;
  capabilities: readonly (Pick<Capability, "status"> & Partial<Pick<Capability, "reasonCode">>)[];
  /** Undefined while the waiting list is unread or unreadable: unknown is not a problem. */
  needsHuman: boolean | undefined;
  now: number;
};

/**
 * Health of one account as one dot. Expired access is an error; no connection, a page that waits
 * for the owner, or a connection that may do nothing at all is a warning; everything else is ok.
 * A single missing permission is information, not a problem: Facebook, Instagram and X always
 * report their webhook as pending, and a publish-only connection has every other operation pending.
 */
export function accountHealth(input: AccountHealthInput): AccountHealth {
  const { account, capabilities, needsHuman, now } = input;
  const expired = account.connected && account.expiresAt !== undefined && account.expiresAt < now;
  if (expired || capabilities.some((row) => row.status === "expired"))
    return { status: "error", text: t("Connection needed") };
  if (needsHuman) return { status: "warn", text: t("Waiting for you") };
  if (!account.connected) return { status: "warn", text: t("Not connected") };
  if (
    capabilities.some((row) => row.status === "pending") &&
    !capabilities.some((row) => row.status === "available")
  )
    return { status: "warn", text: t("Permission needed") };
  // The connection itself is fine as last verified; only the waiting list could not be read.
  if (needsHuman === undefined) return { status: "ok", text: t("Connection status unknown") };
  return { status: "ok", text: t("Connected") };
}

/**
 * The one rule for "this account needs the owner", shared by the navigation badge, the account list
 * and the Overview. An account that was never connected, or whose connection was removed, is set
 * aside instead: only a page left open for the owner makes it count.
 */
export function accountNeedsYou(input: AccountHealthInput): boolean {
  if (!input.account.connected) return input.needsHuman === true;
  return accountHealth(input).status !== "ok";
}

/** API, Browser or Token. An account without a connection value uses the official API (OAuth). */
export function accountModeText(account: SocialAccount): string {
  if (account.connection === "browser") return t("Browser");
  if (account.connection === "token") return t("Token");
  return t("API");
}

export function matchesAccountQuery(account: SocialAccount, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return (
    account.name.toLocaleLowerCase().includes(needle) ||
    SOCIAL_PLATFORM_NAMES[account.platform].toLocaleLowerCase().includes(needle) ||
    account.platform.toLocaleLowerCase().includes(needle) ||
    accountModeText(account).toLocaleLowerCase().includes(needle) ||
    account.id.toLocaleLowerCase().includes(needle)
  );
}

/** "Post, Reply, DM" from the operations that are available now; empty when none of them is. */
export function capabilitySummary(
  capabilities: readonly Pick<Capability, "operation" | "status">[],
): string {
  const open = new Set(
    capabilities.filter((row) => row.status === "available").map((row) => row.operation),
  );
  const parts: string[] = [];
  if (open.has("publish")) parts.push(t("Post"));
  if (open.has("reply") || open.has("comment")) parts.push(t("Reply"));
  if (open.has("message.reply") || open.has("message.start")) parts.push(t("Messages"));
  return parts.join(", ");
}

/** One plain sentence for why an account needs its owner; undefined when it does not. */
export function accountProblemText(input: AccountHealthInput): string | undefined {
  const { account, capabilities, needsHuman } = input;
  const platform = SOCIAL_PLATFORM_NAMES[account.platform];
  if (needsHuman) return t("{p0} waits for you in the browser", { p0: platform });
  if (!account.connected)
    return account.platformId ? t("The connection was removed") : t("Not signed in yet");
  const { status } = accountHealth(input);
  if (status === "ok") return undefined;
  if (status === "error") return t("Signed out of {p0}", { p0: platform });
  if (capabilities.some((row) => row.reasonCode === "x.api.paid_product"))
    return t("X API billing is off");
  return t("{p0} has not allowed anything for this account yet", { p0: platform });
}

/**
 * The capabilities that say something about this account: what works, what is missing, and what
 * another way of connecting would open. Operations the platform never has are left out.
 */
export function platformCapabilities<T extends Pick<Capability, "reasonCode">>(
  capabilities: readonly T[],
): T[] {
  return capabilities.filter(
    (row) => row.reasonCode !== "unsupported.platform" && row.reasonCode !== "unsupported.not_yet",
  );
}

/** "Posts: Asks me · Answers: Only prepares" from the two levels people ask about first. */
export function aiLevelsSummary(levels: AutonomyPolicy["levels"]): string {
  return levels.publish === levels.reply
    ? t("Posts and answers: {p0}", { p0: levelText(levels.publish) })
    : t("Posts: {p0} · Answers: {p1}", {
        p0: levelText(levels.publish),
        p1: levelText(levels.reply),
      });
}

/** A stored "09:00" exactly as the time field of the posting times editor shows it. */
export const clockText = (time: string) => formatValue(time, "time", formatDate);

/** "Every day 9:00 AM, 1:00 PM" when all times share their days, otherwise how many a week. */
export function postingTimesSummary(slots: readonly { days: number[]; time: string }[]): string {
  if (!slots.length) return t("No posting times");
  if (slots.every((slot) => new Set(slot.days).size === 7))
    return t("Every day {p0}", { p0: slots.map((slot) => clockText(slot.time)).join(", ") });
  const count = slots.reduce((sum, slot) => sum + slot.days.length, 0);
  return count === 1 ? t("Once a week") : t("{p0} times a week", { p0: formatNumber(count) });
}

export function levelText(level: AutonomyLevel): string {
  switch (level) {
    case "suggest":
      return t("Only prepares");
    case "approve":
      return t("Asks me");
    case "autonomous":
      return t("By itself");
  }
}

export type WholeNumberResult = { ok: true; value?: number } | { ok: false; message: string };

/**
 * Parses an optional whole number. An empty field means "inherit" (value undefined). Anything
 * else must be a whole number inside [min, max]; the Host would refuse it, so the form does first.
 */
export function parseWholeNumber(
  raw: string,
  min: number,
  max: number,
  rangeMessage: string,
): WholeNumberResult {
  const text = raw.trim();
  if (!text) return { ok: true, value: undefined };
  if (!/^\d+$/.test(text)) return { ok: false, message: t("Enter a whole number.") };
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    return { ok: false, message: rangeMessage };
  return { ok: true, value };
}

export function parseCharacterLimit(raw: string): WholeNumberResult {
  return parseWholeNumber(
    raw,
    1,
    20000,
    t("Character limits must be whole numbers between 1 and 20000; omit to inherit."),
  );
}

export function parseDailyLimit(raw: string): WholeNumberResult {
  return parseWholeNumber(
    raw,
    0,
    1000000,
    t("Daily limits must be whole numbers from 0 to 1000000."),
  );
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone.trim()) return false;
  try {
    dateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Plain sentence for an invalid working-hours form, or undefined when it can be saved. */
export function workingHoursError(hours: {
  timeZone: string;
  days: readonly number[];
  start: string;
  end: string;
}): string | undefined {
  if (!isValidTimeZone(hours.timeZone)) return t("Choose a valid time zone.");
  if (!hours.days.length) return t("Choose at least one day.");
  if (!TIME.test(hours.start) || !TIME.test(hours.end))
    return t("Use 24-hour times such as 09:00.");
  return undefined;
}

/** Local time zone for a new working-hours block, with a safe fallback. */
export function defaultTimeZone(): string {
  try {
    return dateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Day names for the working-hours checkboxes, Sunday first (0 to 6 as the Host stores them). */
export function weekdayLabels(locale?: string): { day: number; label: string }[] {
  const formatter = dateTimeFormat(locale, {
    weekday: "short",
    timeZone: "UTC",
  });
  // 2026-11-01 is a Sunday.
  return Array.from({ length: 7 }, (_, day) => ({
    day,
    label: formatter.format(new Date(Date.UTC(2026, 10, 1 + day))),
  }));
}
