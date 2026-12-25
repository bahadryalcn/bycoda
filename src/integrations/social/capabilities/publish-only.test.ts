import { describe, expect, it } from "vitest";
import {
  SOCIAL_API_ACCOUNT_TYPES,
  SOCIAL_BROWSER_ACCOUNT_TYPES,
  type SocialAccount,
  type SocialJob,
  type SocialOperation,
} from "../../../features/social/model/social";
import { accountCapabilities, platformRequirements } from "../capabilities";
import { contentSupport } from "../content-support";
import {
  FIRST_COMMENT_LENGTH,
  FIRST_COMMENT_UNSUPPORTED,
  firstCommentIssue,
} from "../first-comment";

const PLATFORMS = ["threads", "bluesky", "pinterest"] as const;
type Platform = (typeof PLATFORMS)[number];

const account = (platform: Platform, scopes?: string[]): SocialAccount => ({
  id: "account",
  platform,
  platformId: "1",
  name: "Account",
  accountType: "member",
  connection: platform === "bluesky" ? "token" : "oauth",
  scopes: scopes ?? [
    ...new Set(
      Object.values(platformRequirements(platform, "member")).flatMap((item) => item.scopes),
    ),
  ],
  accessApproved: true,
  connected: true,
  paused: false,
  executorId: "host",
  grants: {},
  createdAt: 1,
});
const status = (value: SocialAccount, operation: SocialOperation) =>
  accountCapabilities(value).find((item) => item.operation === operation)!;

describe.each(PLATFORMS)("%s publishes and nothing more", (platform) => {
  it("offers its API account and no browser connection", () => {
    expect(SOCIAL_API_ACCOUNT_TYPES[platform]).toEqual(["member"]);
    expect(SOCIAL_BROWSER_ACCOUNT_TYPES[platform]).toEqual([]);
  });

  it("has publishing, media and analytics with every scope granted", () => {
    for (const operation of ["publish", "media", "analytics"] as const)
      expect(status(account(platform), operation).status, operation).toBe("available");
    expect(status(account(platform, []), "publish").status).not.toBe("available");
  });

  it("reports inbox, messages, search and audience work as unsupported", () => {
    for (const operation of [
      "comments.read",
      "reply",
      "inbox.read",
      "message.reply",
      "message.start",
      "search",
      "webhook",
      "poll",
      "audience.collect",
      "delete",
    ] as const) {
      const row = status(account(platform), operation);
      expect(row.status, operation).toBe("unsupported");
      expect(row.reasonCode, operation).toMatch(/^unsupported\./);
    }
  });

  it("refuses a message or a reply as content", () => {
    for (const kind of ["message", "reply"] as const)
      expect(
        contentSupport(account(platform), {
          kind,
          payload: { text: "Merhaba", media: [] },
        } as Pick<SocialJob, "kind" | "payload">),
        kind,
      ).toBeTruthy();
  });
});

describe("first comments", () => {
  const issue = (platform: Platform, firstComment: string) =>
    firstCommentIssue(account(platform), { firstComment });

  it("follow a Threads or Bluesky post within the platform's own length", () => {
    expect(issue("threads", "ş".repeat(500))).toBeUndefined();
    expect(issue("threads", "ş".repeat(501))).toBe(FIRST_COMMENT_LENGTH);
    expect(issue("bluesky", "👩‍👩‍👧".repeat(300))).toBeUndefined();
    expect(issue("bluesky", "ş".repeat(301))).toBe(FIRST_COMMENT_LENGTH);
  });

  it("are not offered on Pinterest", () => {
    expect(issue("pinterest", "Merhaba")).toBe(FIRST_COMMENT_UNSUPPORTED);
  });
});
