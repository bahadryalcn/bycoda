import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialCampaign } from "../../model/social";
import { duplicateDraft } from "./contentDuplicate";

const now = new Date(2026, 10, 11, 10).getTime();
const accounts = [
  { id: "x1", platform: "x", name: "X" },
  { id: "li1", platform: "linkedin", name: "LinkedIn" },
] as unknown as SocialAccount[];
const post = (scheduledAt: number): SocialCampaign => ({
  id: "c1",
  name: "Launch",
  projectIds: ["p1"],
  revision: 3,
  paused: false,
  createdAt: 1,
  variants: [
    { accountId: "x1", text: "Short", media: [], scheduledAt, factIds: ["f1"] },
    { accountId: "li1", text: "A longer text", media: [], scheduledAt, factIds: ["f1"] },
  ],
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

it("copies the texts of every account but not the identity of the original", () => {
  const copy = duplicateDraft(post(now + 3_600_000), accounts);
  expect(copy).not.toHaveProperty("campaignId");
  expect(copy).not.toHaveProperty("revision");
  expect(copy).not.toHaveProperty("saved");
  // The owner may pick another project for the copy.
  expect(copy).not.toHaveProperty("projectIds");
  expect(copy.accountIds).toEqual(["x1", "li1"]);
  expect([copy.text, ...Object.values(copy.overrides).map((item) => item?.text)]).toEqual(
    expect.arrayContaining(["Short", "A longer text"]),
  );
  expect(copy).toMatchObject({ when: "later", scheduledAt: "2026-11-11T11:00" });
});

it("drops a time that has passed", () => {
  expect(duplicateDraft(post(now - 3_600_000), accounts)).toMatchObject({
    when: "now",
    scheduledAt: "",
  });
});
