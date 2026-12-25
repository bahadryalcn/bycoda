import { expect, it, vi } from "vitest";
import type { SocialCampaign, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { CalendarEntry } from "./calendarModel";
import { campaignMove, entryMove, movePost } from "./postMoves";

const NINE = new Date(2026, 10, 12, 9).getTime();
const TEN = new Date(2026, 10, 12, 10).getTime();
const campaign: SocialCampaign = {
  id: "c1",
  name: "Launch",
  projectIds: ["p1"],
  revision: 3,
  paused: false,
  createdAt: 1,
  variants: [
    { accountId: "x1", text: "Hello", media: [], scheduledAt: NINE, factIds: [] },
    { accountId: "li1", text: "Hello all", media: [], scheduledAt: TEN, factIds: [] },
  ],
};
const job = (accountId: string, scheduledAt: number, patch: Partial<SocialJob> = {}) =>
  ({
    id: `j-${accountId}`,
    kind: "publish",
    status: "queued",
    campaignId: "c1",
    accountId,
    scheduledAt,
    ...patch,
  }) as SocialJob;
const chip = (at: number, kind: "post" | "draft" = "post") =>
  ({
    kind,
    id: "chip",
    campaignId: "c1",
    at,
    accountIds: [],
    platforms: [],
  }) as unknown as CalendarEntry;

it("moves only the targets the chip stands for, and the whole post from the inspector", () => {
  const jobs = [
    job("x1", NINE),
    job("li1", TEN),
    job("ig1", NINE, { status: "succeeded" }),
    job("x1", NINE, { kind: "comment" }),
  ];
  expect(entryMove(chip(NINE), campaign, jobs)).toMatchObject({
    kind: "queued",
    targets: [{ accountId: "x1", at: NINE }],
  });
  expect(entryMove(chip(TEN, "draft"), campaign, [])).toMatchObject({
    kind: "draft",
    targets: [{ accountId: "li1", at: TEN }],
  });
  expect(campaignMove(campaign, jobs, true)).toMatchObject({
    kind: "queued",
    targets: [{ accountId: "x1" }, { accountId: "li1" }],
  });
});

it("offers no move for a post that was sent, or that the Host locks for jobs that are not loaded", () => {
  expect(campaignMove(campaign, [job("x1", NINE, { status: "succeeded" })], true)).toBeUndefined();
  const failed = (revision: number) =>
    job("x1", NINE, { status: "failed", dedupeKey: `campaign:c1:${revision}:x1` });
  expect(campaignMove(campaign, [failed(3)], false)).toBeUndefined();
  // Edited after it failed, the post is a draft again and moves as one.
  expect(campaignMove(campaign, [failed(2)], false)).toMatchObject({ kind: "draft" });
  expect(entryMove(chip(NINE, "draft"), campaign, [failed(2)])).toMatchObject({ kind: "draft" });
  expect(campaignMove(campaign, [], true)).toBeUndefined();
  expect(campaignMove(campaign, [], false)).toMatchObject({ kind: "draft" });
});

it("takes every target back to its own time when a move of the whole post is undone", async () => {
  let revision = 3;
  const request = vi.fn(async () => ({
    campaign: { ...campaign, revision: ++revision },
    jobs: [],
  }));
  const client = { request } as unknown as SocialClient;
  const subject = campaignMove(campaign, [job("x1", NINE), job("li1", TEN)], true)!;
  const later = TEN + 86_400_000;
  const moved = await movePost(client, subject, later);
  expect(moved).toMatchObject({ at: later, previousAt: NINE });
  await moved.revert();
  expect(request.mock.calls.map((call: unknown[]) => call[1])).toEqual([
    { campaignId: "c1", expectedRevision: 3, scheduledAt: later, accountIds: ["x1", "li1"] },
    { campaignId: "c1", expectedRevision: 4, scheduledAt: NINE, accountIds: ["x1"] },
    { campaignId: "c1", expectedRevision: 5, scheduledAt: TEN, accountIds: ["li1"] },
  ]);
});
