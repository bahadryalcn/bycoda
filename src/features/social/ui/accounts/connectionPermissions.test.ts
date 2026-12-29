import { describe, expect, it } from "vitest";
import { OAUTH_PLATFORMS } from "../../../../../host/social/oauth/registry";
import { accountCapabilities } from "../../../../integrations/social/capabilities";
import {
  SOCIAL_API_ACCOUNT_TYPES,
  SOCIAL_PLATFORMS,
  TOKEN_PLATFORMS,
  type SocialAccount,
  type SocialPlatform,
} from "../../model/social";
import {
  addedOperations,
  automaticScopes,
  everydayOperations,
  heldOperations,
  signInOperations,
} from "./connectionPermissions";

const account = (patch: Partial<SocialAccount>) =>
  ({
    id: "a1",
    platform: "facebook",
    accountType: "page",
    connection: "oauth",
    connected: true,
    accessApproved: true,
    scopes: [],
    grants: {},
    ...patch,
  }) as unknown as SocialAccount;

/** The Host refuses a request with more operations than this (host/social/social-oauth.ts). */
const hostLimit = (platform: SocialPlatform) =>
  platform === "youtube" ? Number.POSITIVE_INFINITY : platform === "x" ? 19 : 11;

const scopesOf = (source: SocialAccount, operations: readonly string[]) =>
  new Set(
    accountCapabilities(source)
      .filter((row) => operations.includes(row.operation))
      .flatMap((row) => row.scopes),
  );

describe("sign-in permissions", () => {
  it("asks for only the chosen operations on a first connection", () => {
    const first = account({ connected: false });
    expect(signInOperations(first, accountCapabilities(first), ["publish"])).toEqual(["publish"]);
  });

  it("keeps every permission a connected account already has, within the Host's limit", () => {
    for (const platform of SOCIAL_PLATFORMS) {
      if (TOKEN_PLATFORMS.includes(platform)) continue;
      for (const accountType of SOCIAL_API_ACCOUNT_TYPES[platform]) {
        const base = account({
          platform,
          accountType,
          ...(platform === "x" ? { xApiProduct: "enterprise" } : {}),
        });
        const rows = accountCapabilities(base).filter((row) => row.status !== "unsupported");
        const everything = [...new Set(rows.flatMap((row) => row.scopes))];
        const full = { ...base, scopes: everything };
        const asked = signInOperations(full, accountCapabilities(full), ["publish"]);
        const label = `${platform} ${accountType}`;
        expect(asked.length, label).toBeLessThanOrEqual(hostLimit(platform));
        const covered = scopesOf(full, asked);
        expect(
          everything.filter(
            (scope) => !covered.has(scope) && !automaticScopes(full).includes(scope),
          ),
          label,
        ).toEqual([]);
      }
    }
  });

  it("does not ask a publish-only account for more than it has", () => {
    const base = account({ connected: false });
    const publish = accountCapabilities(base).find((row) => row.operation === "publish")!;
    const connected = account({ scopes: publish.scopes });
    const asked = signInOperations(connected, accountCapabilities(connected), ["publish"]);
    expect([...scopesOf(connected, asked)].sort()).toEqual([...publish.scopes].sort());
  });

  it("does not add an operation for a permission every sign-in already asks for", () => {
    const connected = account({
      scopes: ["pages_manage_posts", "pages_read_engagement", "pages_show_list"],
    });
    const asked = signInOperations(connected, accountCapabilities(connected), ["publish"]);
    expect(asked).toEqual(["publish"]);
    expect(addedOperations(connected, accountCapabilities(connected), [])).toEqual([]);
  });

  it("knows the permissions the Host adds to every sign-in", () => {
    for (const [platform, definition] of Object.entries(OAUTH_PLATFORMS))
      for (const accountType of SOCIAL_API_ACCOUNT_TYPES[platform as SocialPlatform])
        expect(
          [...automaticScopes({ platform: platform as SocialPlatform, accountType })].sort(),
          `${platform} ${accountType}`,
        ).toEqual([...definition.extraScopes(accountType, [])].sort());
  });

  it("can always sign an account in again without a new choice", () => {
    const reddit = account({ platform: "reddit", accountType: "member" });
    const connected = { ...reddit, scopes: [...automaticScopes(reddit)] };
    expect(signInOperations(connected, accountCapabilities(connected), [])).toHaveLength(1);
  });

  it("names an operation that comes along only because the platform bundles it", () => {
    const connected = account({ scopes: ["pages_manage_posts", "publish_video", "read_insights"] });
    const capabilities = accountCapabilities(connected);
    // Insights are only given together with reading engagement, which this account does not hold.
    expect(addedOperations(connected, capabilities, [])).toEqual(["analytics"]);
    expect(addedOperations(connected, capabilities, ["analytics"])).toEqual([]);
  });

  it("adds the chosen operation without losing the ones already allowed", () => {
    const base = account({ platform: "linkedin", accountType: "member" });
    const measured = accountCapabilities(base).filter((row) =>
      ["publish", "analytics"].includes(row.operation),
    );
    const connected = { ...base, scopes: measured.flatMap((row) => row.scopes) };
    const capabilities = accountCapabilities(connected);
    const asked = signInOperations(connected, capabilities, ["publish"]);
    expect(scopesOf(connected, asked)).toContain("r_member_postAnalytics");
    expect(heldOperations(connected, capabilities)).toContain("analytics");
  });

  it("keeps the X block permission an enterprise account holds", () => {
    const connected = account({
      platform: "x",
      accountType: "member",
      xApiProduct: "enterprise",
      scopes: ["tweet.read", "tweet.write", "users.read", "block.write"],
    });
    // The Host adds block.write only to a request that contains the relationships operation.
    expect(signInOperations(connected, accountCapabilities(connected), ["publish"])).toContain(
      "x.relationships",
    );
  });

  it("offers posting, answering and measuring as one choice, without unsupported operations", () => {
    const base = account({ connected: false });
    const capabilities = accountCapabilities(base);
    const everyday = everydayOperations(capabilities);
    expect(everyday).toContain("publish");
    expect(everyday).toContain("reply");
    expect(everyday).toContain("analytics");
    const unsupported = capabilities
      .filter((row) => row.status === "unsupported")
      .map((row) => row.operation);
    expect(everyday.filter((operation) => unsupported.includes(operation))).toEqual([]);
    expect(everyday.length).toBeLessThanOrEqual(11);
  });
});
