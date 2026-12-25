import { expect, it } from "vitest";
import type { SocialAccount, SocialJob } from "../../model/social";
import { postsNeedingThisHost } from "./OfflineRiskNotice";

const now = new Date(2026, 10, 11, 10).getTime();
const DAY = 86_400_000;
const accounts = [
  { id: "x1", platform: "x", connection: "oauth", executorId: "here" },
  { id: "yt1", platform: "youtube", connection: "oauth", executorId: "here" },
  { id: "x2", platform: "x", connection: "oauth", executorId: "always-on" },
] as unknown as SocialAccount[];
const job = (campaignId: string, patch: Partial<SocialJob> = {}) =>
  ({
    id: `${campaignId}-${patch.accountId ?? "x1"}`,
    kind: "publish",
    status: "queued",
    campaignId,
    accountId: "x1",
    scheduledAt: now + DAY,
    payload: { text: "", media: [] },
    ...patch,
  }) as SocialJob;

it("counts each post of the next 7 days that only this computer can send, once", () => {
  const jobs = [
    job("a"),
    job("a", { accountId: "yt1" }),
    job("b", { scheduledAt: now + 6 * DAY }),
    job("next-week", { scheduledAt: now + 8 * DAY }),
    job("sent", { status: "succeeded" }),
    job("other-computer", { accountId: "x2" }),
    job("held-by-youtube", {
      accountId: "yt1",
      payload: { text: "", media: [], youtube: { publishAt: now + DAY } } as never,
    }),
  ];
  expect(postsNeedingThisHost(jobs, accounts, "here", now)).toBe(2);
  expect(postsNeedingThisHost(jobs.slice(3), accounts, "here", now)).toBe(0);
});
