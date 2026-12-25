import {
  DEFAULT_POSTING_TIMES,
  type PostingSlot,
  type PostingSlots,
  type SlotsNextResult,
} from "../../../src/features/social/model/publishingKit";
import type { ProgramSchedule } from "../../../src/features/social/model/socialProgram";
import { array, exact, finite, str } from "../core/social-helpers";
import type {
  SocialActionContext,
  SocialActionModule,
  SocialActionSpec,
} from "../core/social-actions";
import { nextProgramSlot, parseProgramSchedule } from "../social-program-schedule";
import { KIT_ACCOUNT_LIMIT } from "./kit-scope";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LEAD = 15 * MINUTE;
/** Two posts of one account keep this distance; a post exactly this far away does not conflict. */
const SPACING = 30 * MINUTE;
const SHARED_DAYS = 14;
/** How far one account's own next free slot is searched when no shared time is left. */
const SINGLE_DAYS = 60;
const MAX_SLOTS = 24;
const MAX_AFTER = 366 * DAY;

/** One weekly schedule for the shared, DST-aware slot search. Validates zone, days and times. */
function weekly(timeZone: string, days: number[], times: string[]): ProgramSchedule {
  try {
    return parseProgramSchedule({
      mode: "times",
      timeZone,
      startsAt: 0,
      days,
      startTime: "00:00",
      endTime: "00:00",
      times,
      minIntervalMinutes: 1,
      maxIntervalMinutes: 1,
      frequency: 1,
      period: "day",
    });
  } catch (error) {
    if (error instanceof RangeError) throw new Error("Choose a valid IANA timezone.");
    throw error;
  }
}

function defaults(accountId: string): PostingSlots {
  return {
    accountId,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    slots: DEFAULT_POSTING_TIMES.map((time) => ({ days: [1, 2, 3, 4, 5, 6, 7], time })),
    isDefault: true,
  };
}

async function slotsOf(ctx: SocialActionContext, accountId: string): Promise<PostingSlots> {
  return (await ctx.store.getRecord("posting-slots", accountId)) ?? defaults(accountId);
}

/** Sorted by time; days given twice for one time are merged. */
function parseSlots(timeZone: string, raw: unknown): PostingSlot[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_SLOTS)
    throw new Error(`Choose 1 to ${MAX_SLOTS} posting times.`);
  const byTime = new Map<string, Set<number>>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error("Invalid posting time.");
    const slot = item as Record<string, unknown>;
    exact(slot, ["days", "time"]);
    const schedule = weekly(timeZone, slot.days as number[], [slot.time as string]);
    const days = byTime.get(schedule.times[0]) ?? new Set<number>();
    for (const day of schedule.days) days.add(day);
    byTime.set(schedule.times[0], days);
  }
  return [...byTime]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, days]) => ({ days: [...days].sort((a, b) => a - b), time }));
}

/** Slot instants in order. Times that share their days are searched as one schedule. */
function* slotTimes(slots: PostingSlots, from: number, to: number): Generator<number> {
  const byDays = new Map<string, PostingSlot[]>();
  for (const slot of slots.slots) {
    const key = slot.days.join();
    byDays.set(key, [...(byDays.get(key) ?? []), slot]);
  }
  const heads = [...byDays.values()].map((group) => {
    const schedule = weekly(
      slots.timeZone,
      group[0].days,
      group.map((slot) => slot.time),
    );
    return { schedule, at: nextProgramSlot(schedule, from) };
  });
  let previous: number | undefined;
  for (;;) {
    const head = heads.reduce<(typeof heads)[number] | undefined>(
      (first, item) =>
        item.at !== undefined && (first?.at === undefined || item.at < first.at) ? item : first,
      undefined,
    );
    if (head?.at === undefined || head.at > to) return;
    // Two local times can meet at one instant when the clock moves forward.
    if (head.at !== previous) yield head.at;
    previous = head.at;
    head.at = nextProgramSlot(head.schedule, head.at + MINUTE);
  }
}

const clear = (at: number, taken: number[]) =>
  taken.every((other) => Math.abs(other - at) >= SPACING);

function take(
  times: Iterable<number>,
  taken: number[],
  chosen: SlotsNextResult["slots"],
  count: number,
  shared: boolean,
): void {
  for (const at of times) {
    if (chosen.length >= count) return;
    if (
      clear(at, taken) &&
      clear(
        at,
        chosen.map((slot) => slot.at),
      )
    )
      chosen.push({ at, shared });
  }
}

async function next(
  ctx: SocialActionContext,
  input: Record<string, unknown>,
): Promise<SlotsNextResult> {
  exact(input, ["accountIds", "after", "count"]);
  const accountIds = array(input.accountIds, "accounts", KIT_ACCOUNT_LIMIT);
  if (!accountIds.length) throw new Error("Choose at least one account.");
  const count = input.count === undefined ? 1 : finite(input.count, "slot count", 1, 20);
  if (!Number.isInteger(count)) throw new Error("Invalid slot count. Expected a whole number.");
  const now = ctx.now();
  const after =
    input.after === undefined ? now : finite(input.after, "start time", 0, now + MAX_AFTER);
  const from = Math.max(after, now + LEAD);
  for (const id of accountIds) await ctx.service.access(ctx.principal, id, "read");
  const taken = new Map<string, number[]>();
  for (const accountId of accountIds)
    taken.set(
      accountId,
      await ctx.service.pendingPostTimes({
        accountId,
        from: from - SPACING,
        to: from + SINGLE_DAYS * DAY + SPACING,
      }),
    );
  const settings: PostingSlots[] = [];
  for (const id of accountIds) settings.push(await slotsOf(ctx, id));

  const [first, ...others] = settings;
  const sharedUntil = from + SHARED_DAYS * DAY;
  let shared = [...slotTimes(first, from, sharedUntil)];
  for (const other of others) {
    if (!shared.length) break;
    // Other Host work runs between accounts.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const times = new Set(slotTimes(other, from, sharedUntil));
    shared = shared.filter((at) => times.has(at));
  }
  const slots: SlotsNextResult["slots"] = [];
  take(shared, [...taken.values()].flat(), slots, count, true);
  // One account is always "shared"; it only continues past the two weeks here.
  if (slots.length < count)
    take(
      slotTimes(first, from, from + SINGLE_DAYS * DAY),
      taken.get(first.accountId) ?? [],
      slots,
      count,
      !others.length,
    );
  return { slots };
}

const save: SocialActionSpec["run"] = async (ctx, input) => {
  exact(input, ["accountId", "timeZone", "slots"]);
  const accountId = str(input.accountId, "account", 300);
  await ctx.service.access(ctx.principal, accountId, "read");
  const timeZone = str(input.timeZone, "timezone", 100);
  return await ctx.store.putRecord("posting-slots", accountId, {
    accountId,
    timeZone,
    slots: parseSlots(timeZone, input.slots),
    isDefault: false,
    updatedAt: ctx.now(),
  });
};

export const postingSlotActions: SocialActionModule = {
  "slots.list": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input) => {
      exact(input, ["accountIds"]);
      let ids: string[];
      if (input.accountIds === undefined)
        ids = (await ctx.service.accounts(ctx.principal)).map((account) => account.id);
      else {
        ids = array(input.accountIds, "accounts");
        for (const id of ids) await ctx.service.access(ctx.principal, id, "read");
      }
      const result: PostingSlots[] = [];
      for (const id of ids) result.push(await slotsOf(ctx, id));
      return result;
    },
  },
  "slots.next": { readOnly: true, ownerOnly: false, tool: true, run: next },
  "slots.save": { readOnly: false, ownerOnly: true, run: save },
  "slots.reset": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["accountId"]);
      const accountId = str(input.accountId, "account", 300);
      await ctx.service.access(ctx.principal, accountId, "read");
      await ctx.store.deleteRecord("posting-slots", accountId);
      return defaults(accountId);
    },
  },
};
