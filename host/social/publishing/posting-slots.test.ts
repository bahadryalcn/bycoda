import { afterEach, describe, expect, it } from "vitest";
import type {
  PostingSlots,
  SlotsNextResult,
} from "../../../src/features/social/model/publishingKit";
import type { SocialAccount } from "../../../src/features/social/model/social";
import { fixture, runCleanups } from "../social-test-support";

afterEach(runCleanups);

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const at = (iso: string) => Date.parse(iso);

async function kit() {
  const s = await fixture();
  // Saturday 10 October 2026, 09:00 UTC.
  const save = (account: SocialAccount, timeZone: string, times: string[], days = EVERY_DAY) =>
    s.call<PostingSlots>("slots.save", {
      accountId: account.id,
      timeZone,
      slots: times.map((time) => ({ days, time })),
    });
  const next = async (accounts: SocialAccount[], input: Record<string, unknown> = {}) =>
    (
      await s.call<SlotsNextResult>("slots.next", {
        accountIds: accounts.map((account) => account.id),
        ...input,
      })
    ).slots;
  const queue = async (account: SocialAccount, scheduledAt: number) => {
    const campaign = await s.call<{ id: string }>("campaigns.create", {
      name: "Queued",
      projectIds: [s.a.id],
      variants: [{ accountId: account.id, text: "Text", scheduledAt, media: [], factIds: [] }],
    });
    await s.call("campaigns.approve", { id: campaign.id });
    await s.call("campaigns.schedule", { id: campaign.id });
  };
  return { ...s, save, next, queue };
}

describe("posting slots", () => {
  it("fills in the built-in times and returns to them after a reset", async () => {
    const s = await kit();
    const account = await s.account();
    const [initial] = await s.call<PostingSlots[]>("slots.list");
    expect(initial).toMatchObject({ accountId: account.id, isDefault: true });
    expect(initial.slots.map((slot) => slot.time)).toEqual(["09:00", "13:00", "18:00"]);
    expect(initial.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);

    await s.save(account, "Europe/Berlin", ["10:15", "08:00", "10:15"], [2, 1, 2]);
    const [saved] = await s.call<PostingSlots[]>("slots.list", { accountIds: [account.id] });
    expect(saved).toMatchObject({
      isDefault: false,
      timeZone: "Europe/Berlin",
      slots: [
        { days: [1, 2], time: "08:00" },
        { days: [1, 2], time: "10:15" },
      ],
    });
    expect(await s.call("slots.reset", { accountId: account.id })).toEqual(initial);
    expect(await s.call("slots.list")).toEqual([initial]);
  });

  it("refuses unusable times, days and time zones", async () => {
    const s = await kit();
    const account = await s.account();
    await expect(s.save(account, "Mars/Base", ["09:00"])).rejects.toThrow("IANA");
    await expect(s.save(account, "UTC", ["24:00"])).rejects.toThrow("HH:mm");
    await expect(s.save(account, "UTC", ["09:00"], [0])).rejects.toThrow("days");
    await expect(s.save(account, "UTC", [])).rejects.toThrow("posting times");
  });

  it("keeps the local time across both clock changes", async () => {
    const s = await kit();
    const account = await s.account();
    await s.save(account, "America/New_York", ["09:00"]);
    // Clocks go back on 1 November 2026.
    expect(await s.next([account], { after: at("2026-10-31T00:00:00Z"), count: 3 })).toEqual([
      { at: at("2026-10-31T13:00:00Z"), shared: true },
      { at: at("2026-11-01T14:00:00Z"), shared: true },
      { at: at("2026-11-02T14:00:00Z"), shared: true },
    ]);
    // 02:30 does not exist on 14 March 2027; the first valid minute is 03:00.
    await s.save(account, "America/New_York", ["02:30"]);
    expect(await s.next([account], { after: at("2027-03-14T00:00:00Z"), count: 2 })).toEqual([
      { at: at("2027-03-14T07:00:00Z"), shared: true },
      { at: at("2027-03-15T06:30:00Z"), shared: true },
    ]);
  });

  it("is at least 15 minutes ahead and only avoids this account's own queued posts", async () => {
    const s = await kit();
    const account = await s.account();
    const other = await s.account("linkedin");
    for (const item of [account, other])
      await s.save(item, "UTC", ["09:14", "09:15", "10:00", "10:30", "11:00"]);
    expect(await s.next([account])).toEqual([{ at: at("2026-10-10T09:15:00Z"), shared: true }]);

    await s.queue(account, at("2026-10-10T09:31:00Z"));
    // 09:15 and 10:00 are closer than 30 minutes to the queued post; 10:30 is not.
    expect(await s.next([account])).toEqual([{ at: at("2026-10-10T10:30:00Z"), shared: true }]);
    expect(await s.next([other])).toEqual([{ at: at("2026-10-10T09:15:00Z"), shared: true }]);
  });

  it("sees an account's post behind a long queue of another account, without an audit entry", async () => {
    const s = await kit();
    const account = await s.account();
    const busy = await s.account("linkedin");
    await s.save(account, "UTC", ["10:00", "12:00"]);
    await s.queue(account, at("2026-10-10T10:00:00Z"));
    await s.store.db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1000)
         INSERT INTO social_jobs SELECT 'busy-'||i,'busy-'||i,?,status,scheduled_at+60000*i,
           json_set(value,'$.id','busy-'||i,'$.accountId',?,'$.scheduledAt',scheduled_at+60000*i)
         FROM social_jobs,n`,
      )
      .run(busy.id, busy.id);
    const audits = async () =>
      (await s.store.db.prepare("SELECT count(*) AS total FROM social_audit").get())?.total;
    const before = await audits();
    expect(await s.next([account])).toEqual([{ at: at("2026-10-10T12:00:00Z"), shared: true }]);
    expect(await audits()).toBe(before);
  });

  it("sees a post another project queued on the same account", async () => {
    const s = await kit();
    const account = await s.account("x", [s.a.id, s.b.id]);
    await s.save(account, "UTC", ["10:00", "12:00"]);
    await s.queue(account, at("2026-10-10T10:00:00Z"));
    const { principal } = await s.session(s.b.id);
    const result = await s.call<SlotsNextResult>(
      "slots.next",
      { accountIds: [account.id] },
      principal,
    );
    expect(result.slots).toEqual([{ at: at("2026-10-10T12:00:00Z"), shared: true }]);
  });

  it("prefers a later shared time to an earlier time of the first account", async () => {
    const s = await kit();
    const first = await s.account();
    const second = await s.account("linkedin");
    await s.save(first, "UTC", ["10:00", "16:00"]);
    await s.save(second, "America/New_York", ["12:00"]);
    expect(await s.next([first, second], { count: 3 })).toEqual([
      { at: at("2026-10-10T16:00:00Z"), shared: true },
      { at: at("2026-10-11T16:00:00Z"), shared: true },
      { at: at("2026-10-12T16:00:00Z"), shared: true },
    ]);
    // A conflict on either account blocks the shared time.
    await s.queue(second, at("2026-10-10T16:10:00Z"));
    expect(await s.next([first, second])).toEqual([
      { at: at("2026-10-11T16:00:00Z"), shared: true },
    ]);
  });

  it("falls back to the first account's own time when nothing is shared", async () => {
    const s = await kit();
    const first = await s.account();
    const second = await s.account("linkedin");
    await s.save(first, "UTC", ["10:00"], [1]);
    await s.save(second, "UTC", ["11:00"]);
    expect(await s.next([first, second])).toEqual([
      { at: at("2026-10-12T10:00:00Z"), shared: false },
    ]);
  });

  it("lets a session read only its own accounts and change nothing", async () => {
    const s = await kit();
    const own = await s.account();
    const foreign = await s.account("linkedin", [s.b.id]);
    const { principal } = await s.session();
    const visible = await s.call<PostingSlots[]>("slots.list", {}, principal);
    expect(visible.map((slots) => slots.accountId)).toEqual([own.id]);
    await expect(s.call("slots.next", { accountIds: [foreign.id] }, principal)).rejects.toThrow(
      "no permission",
    );
    await expect(s.call("slots.reset", { accountId: own.id }, principal)).rejects.toThrow(
      "Only the account owner",
    );
  });
});
