import { describe, expect, it } from "vitest";
import type { SocialAccount, SocialCampaign, SocialJob } from "../../model/social";
import {
  calendarEntries,
  dayKey,
  entriesByDay,
  isToday,
  monthCells,
  nextQueueSlot,
  shiftMonth,
  shiftWeek,
  splitMonthEntries,
  visibleRange,
  startOfDay,
  weekDays,
} from "./calendarModel";

const local = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h).getTime();

describe("calendar ranges", () => {
  it("starts the week on Monday by default and covers seven days", () => {
    const days = weekDays(local(2026, 11, 11)); // a Wednesday
    expect(days).toHaveLength(7);
    expect(dayKey(days[0]!)).toBe("2026-11-09");
    expect(dayKey(days[6]!)).toBe("2026-11-15");
  });

  it("starts on Sunday when asked", () => {
    expect(dayKey(weekDays(local(2026, 11, 11), 0)[0]!)).toBe("2026-11-08");
  });

  it("builds six full weeks for a month, starting on the week day before the 1st", () => {
    const cells = monthCells(local(2026, 11, 7));
    expect(cells).toHaveLength(42);
    expect(dayKey(cells[0]!)).toBe("2026-10-26");
    expect(cells.map(dayKey)).toContain("2026-11-30");
  });

  it("moves a month without overflowing into the next one", () => {
    expect(dayKey(shiftMonth(local(2026, 1, 31), 1))).toBe("2026-02-28");
    expect(dayKey(shiftMonth(local(2026, 3, 31), -1))).toBe("2026-02-28");
  });

  it("returns local midnight for the day of a timestamp", () => {
    expect(startOfDay(local(2026, 11, 7, 17))).toBe(local(2026, 11, 7, 0));
  });
});

describe("calendar entries", () => {
  const accounts = [{ id: "x1", platform: "x" }] as SocialAccount[];
  const job = (patch: Partial<SocialJob>): SocialJob =>
    ({
      id: "j1",
      operationId: "o",
      dedupeKey: "d",
      accountId: "x1",
      projectIds: ["p1"],
      provider: "x",
      campaignId: "c1",
      kind: "publish",
      payload: { text: "Hello", media: [] },
      status: "queued",
      scheduledAt: local(2026, 11, 8, 10),
      attempts: 0,
      createdAt: 1,
      actorId: "a",
      ...patch,
    }) as SocialJob;

  it("keeps only publish jobs that belong to a campaign, in time order", () => {
    const entries = calendarEntries(
      [
        job({ id: "late", scheduledAt: local(2026, 11, 9, 10) }),
        job({ id: "early", scheduledAt: local(2026, 11, 8, 10), status: "succeeded" }),
        job({ id: "reply", kind: "reply" }),
        job({ id: "loose", campaignId: undefined }),
      ],
      accounts,
    );
    expect(entries.map((entry) => entry.id)).toEqual(["early", "late"]);
    expect(entries[0]!.platform).toBe("x");
    expect(entries[0]!.status).toBe("succeeded");
  });

  it("groups entries by their local day", () => {
    const entries = calendarEntries(
      [
        job({ id: "a", scheduledAt: local(2026, 11, 8, 8) }),
        job({ id: "b", scheduledAt: local(2026, 11, 8, 20) }),
      ],
      accounts,
    );
    const byDay = entriesByDay(entries);
    expect(byDay.get("2026-11-08")?.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("groups multi-channel jobs for the same campaign and minute with worst status and thumbnail", () => {
    const multiAccounts = [
      { id: "x1", platform: "x" },
      { id: "ig1", platform: "instagram" },
      { id: "li1", platform: "linkedin" },
    ] as SocialAccount[];
    const at = local(2026, 11, 8, 10);
    const campaigns: SocialCampaign[] = [
      {
        id: "c1",
        name: "Launch",
        projectIds: ["p1"],
        revision: 1,
        paused: false,
        createdAt: 1,
        variants: [
          {
            accountId: "ig1",
            text: "Launch day!",
            media: [{ kind: "image", url: "https://cdn.example.test/hero.png" }],
            scheduledAt: at,
            factIds: [],
          },
        ],
      },
    ];
    const entries = calendarEntries(
      [
        job({ id: "j-x", accountId: "x1", scheduledAt: at, status: "succeeded" }),
        job({ id: "j-ig", accountId: "ig1", scheduledAt: at + 15_000, status: "failed" }),
        job({ id: "j-li", accountId: "li1", scheduledAt: at + 30_000, status: "queued" }),
        // Different minute stays a separate calendar entry.
        job({ id: "j-later", accountId: "x1", scheduledAt: at + 120_000, status: "queued" }),
      ],
      multiAccounts,
      campaigns,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      campaignId: "c1",
      platform: "x",
      platforms: ["x", "instagram", "linkedin"],
      status: "failed",
      targetCount: 3,
      thumbnailUrl: "https://cdn.example.test/hero.png",
    });
    expect(entries[1]!.id).toBe("j-later");
  });
});

describe("isToday", () => {
  it("matches any time on the same local date only", () => {
    const now = local(2026, 11, 7, 15);
    expect(isToday(local(2026, 11, 7, 0), now)).toBe(true);
    expect(isToday(local(2026, 11, 8, 0), now)).toBe(false);
  });
});

describe("splitMonthEntries", () => {
  it("keeps the first entries and counts the rest", () => {
    expect(splitMonthEntries([1, 2, 3, 4, 5], 3)).toEqual({ shown: [1, 2, 3], more: 2 });
    expect(splitMonthEntries([1], 3)).toEqual({ shown: [1], more: 0 });
  });
});

describe("visible range", () => {
  it("covers the seven week days from the first local midnight to the midnight after the last", () => {
    const { from, to } = visibleRange("week", local(2026, 11, 11)); // a Wednesday
    expect(from).toBe(new Date(2026, 10, 9).getTime());
    expect(to).toBe(new Date(2026, 10, 16).getTime());
  });

  it("covers all 42 month cells, including the days of the neighbouring months it draws", () => {
    const { from, to } = visibleRange("month", local(2026, 11, 7));
    expect(from).toBe(new Date(2026, 9, 26).getTime());
    expect(to).toBe(new Date(2026, 11, 7).getTime());
    for (const day of monthCells(local(2026, 11, 7))) {
      expect(day >= from && day < to).toBe(true);
    }
  });

  it("includes a post one millisecond before the end and excludes the next midnight", () => {
    const { from, to } = visibleRange("week", local(2026, 11, 11));
    const entry = (at: number) => ({ at });
    const inside = [entry(from), entry(to - 1), entry(to), entry(from - 1)].filter(
      (item) => item.at >= from && item.at < to,
    );
    expect(inside.map((item) => item.at)).toEqual([from, to - 1]);
  });

  it("follows local calendar days across a daylight-saving change instead of fixed 24 h steps", () => {
    // The week of 26 Oct - 1 Nov 2026 holds a clock change in many zones; its end is still local midnight.
    const { from, to } = visibleRange("week", local(2026, 10, 28));
    expect(from).toBe(new Date(2026, 9, 26).getTime());
    expect(to).toBe(new Date(2026, 10, 2).getTime());
    expect(dayKey(to)).toBe("2026-11-02");
  });

  it("honours a Sunday week start", () => {
    const { from, to } = visibleRange("week", local(2026, 11, 11), 0);
    expect(dayKey(from)).toBe("2026-11-08");
    expect(dayKey(to)).toBe("2026-11-15");
  });

  it("moves with the shifted anchor so the next week asks for the next window", () => {
    const anchor = local(2026, 11, 11);
    expect(visibleRange("week", shiftWeek(anchor, 1)).from).toBe(visibleRange("week", anchor).to);
    expect(visibleRange("week", shiftWeek(anchor, -1)).to).toBe(visibleRange("week", anchor).from);
  });
});

describe("nextQueueSlot", () => {
  const at = (y: number, m: number, d: number, h: number, min = 0) =>
    new Date(y, m - 1, d, h, min, 0, 0).getTime();
  const queuedJob = (scheduledAt: number, status: SocialJob["status"] = "queued"): SocialJob =>
    ({
      id: `j-${scheduledAt}`,
      kind: "publish",
      status,
      scheduledAt,
    }) as SocialJob;

  it("picks the next 09:00, 13:00, or 18:00 local slot at least 15 minutes away", () => {
    expect(nextQueueSlot([], at(2026, 11, 10, 8, 30))).toBe(at(2026, 11, 10, 9, 0));
    expect(nextQueueSlot([], at(2026, 11, 10, 8, 50))).toBe(at(2026, 11, 10, 13, 0));
    expect(nextQueueSlot([], at(2026, 11, 10, 13, 0))).toBe(at(2026, 11, 10, 18, 0));
    expect(nextQueueSlot([], at(2026, 11, 10, 17, 50))).toBe(at(2026, 11, 11, 9, 0));
  });

  it("skips slots with a queued publish job within 30 minutes and ignores non-queued jobs", () => {
    const now = at(2026, 11, 10, 8, 0);
    const jobs = [
      queuedJob(at(2026, 11, 10, 9, 25), "queued"),
      queuedJob(at(2026, 11, 10, 12, 30), "queued"),
      queuedJob(at(2026, 11, 10, 18, 0), "failed"),
      queuedJob(at(2026, 11, 10, 18, 35), "queued"),
    ];
    expect(nextQueueSlot(jobs, now)).toBe(at(2026, 11, 10, 18, 0));
  });
});
