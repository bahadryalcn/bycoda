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
    accountIds: ["x1", "li1"],
    platforms: [],
  }) as unknown as CalendarEntry;

it("keeps filtered same-minute targets out of both reschedule and Undo", async () => {
  const jobs = [job("x1", NINE), job("li1", NINE)];
  const subject = entryMove({ ...chip(NINE), accountIds: ["li1"] }, campaign, jobs)!;
  const request = vi.fn(async () => ({ campaign: { ...campaign, revision: 4 } }));
  const moved = await movePost({ request } as unknown as SocialClient, subject, TEN);
  await moved.revert();
  expect(request.mock.calls.map((call: unknown[]) => call[1])).toEqual([
    { campaignId: "c1", expectedRevision: 3, scheduledAt: TEN, accountIds: ["li1"] },
    { campaignId: "c1", expectedRevision: 4, scheduledAt: NINE, accountIds: ["li1"] },
  ]);
});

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

it("uses the accepted occurrence revision for Undo and reports the actual slot", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      program: { approval: { mode: "automatic", steps: [] } },
      occurrences: [{ id: "o", revision: 8, scheduledAt: TEN + 10 }],
    })
    .mockResolvedValueOnce({
      program: { approval: { mode: "automatic", steps: [] } },
      occurrences: [{ id: "o", revision: 9, scheduledAt: NINE + 20 }],
    });
  const moved = await movePost(
    { request } as unknown as SocialClient,
    {
      kind: "occurrence",
      programId: "p",
      occurrenceId: "o",
      revision: 5,
      accountIds: ["a"],
      at: NINE,
    },
    TEN,
  );
  expect(moved.at).toBe(TEN + 10);
  expect(await moved.revert()).toBe(NINE + 20);
  expect(request.mock.calls.map(([, input]) => input.expectedRevision)).toEqual([5, 8]);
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
