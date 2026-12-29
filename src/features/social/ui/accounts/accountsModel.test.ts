import { afterEach, describe, expect, it } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../../shared/i18n";
import { DEFAULT_AUTONOMY } from "../../model/autonomy";
import type { SocialAccount } from "../../model/social";
import {
  accountModeText,
  accountHealth,
  accountNeedsYou,
  accountProblemText,
  aiLevelsSummary,
  levelText,
  parseCharacterLimit,
  parseDailyLimit,
  platformCapabilities,
  postingTimesSummary,
  workingHoursError,
} from "./accountsModel";

const account = (patch: Partial<SocialAccount> = {}) =>
  ({
    id: "a1",
    platform: "x",
    name: "Studio",
    connected: true,
    paused: false,
    grants: {},
    connection: "browser",
    ...patch,
  }) as SocialAccount;

const NOW = Date.UTC(2026, 10, 7);

describe("accountHealth", () => {
  it("is ok for a connected account with no expired access or pending capability", () => {
    const health = accountHealth({
      account: account(),
      capabilities: [{ status: "available" }],
      needsHuman: false,
      now: NOW,
    });
    expect(health.status).toBe("ok");
  });

  it("is an error when access has expired", () => {
    expect(
      accountHealth({
        account: account({ expiresAt: NOW - 1 }),
        capabilities: [],
        needsHuman: false,
        now: NOW,
      }).status,
    ).toBe("error");
    expect(
      accountHealth({
        account: account(),
        capabilities: [{ status: "expired" }],
        needsHuman: false,
        now: NOW,
      }).status,
    ).toBe("error");
  });

  it("stays ok when a working API account only lacks an optional permission", () => {
    // Facebook, Instagram and X always report their webhook as pending, and a publish-only
    // connection has every other operation pending. Neither needs the owner.
    for (const connected of [
      account({ platform: "facebook", accountType: "page", scopes: ["pages_manage_posts"] }),
      account({ platform: "instagram", accountType: "professional" }),
    ]) {
      const capabilities = [
        { status: "available" },
        { status: "pending" },
        { status: "unsupported" },
      ] as const;
      expect(
        accountHealth({ account: connected, capabilities, needsHuman: false, now: NOW }),
      ).toEqual({ status: "ok", text: "Connected" });
    }
  });

  it("does not turn an unreadable waiting list into a warning", () => {
    expect(
      accountHealth({
        account: account(),
        capabilities: [{ status: "available" }],
        needsHuman: undefined,
        now: NOW,
      }).status,
    ).toBe("ok");
  });

  it("is a warning while nothing is permitted yet or a screen waits for the owner", () => {
    expect(
      accountHealth({
        account: account(),
        capabilities: [{ status: "pending" }],
        needsHuman: false,
        now: NOW,
      }).status,
    ).toBe("warn");
    expect(
      accountHealth({
        account: account(),
        capabilities: [],
        needsHuman: true,
        now: NOW,
      }).status,
    ).toBe("warn");
  });

  it("is a warning with plain text for an account that is not connected yet", () => {
    const health = accountHealth({
      account: account({ connected: false }),
      capabilities: [],
      needsHuman: false,
      now: NOW,
    });
    expect(health).toEqual({ status: "warn", text: "Not connected" });
  });
});

describe("accountNeedsYou", () => {
  const needs = (
    patch: Partial<SocialAccount>,
    statuses: ("available" | "pending" | "expired" | "unsupported")[] = ["available"],
    needsHuman: boolean | undefined = false,
  ) =>
    accountNeedsYou({
      account: account(patch),
      capabilities: statuses.map((status) => ({ status })),
      needsHuman,
      now: NOW,
    });

  it("counts expired access, a waiting screen and a connection that may do nothing", () => {
    expect(needs({ expiresAt: NOW - 1 })).toBe(true);
    expect(needs({}, ["expired"])).toBe(true);
    expect(needs({}, ["available"], true)).toBe(true);
    expect(needs({}, ["pending", "unsupported"])).toBe(true);
  });

  it("leaves out healthy, paused and unconnected accounts", () => {
    expect(needs({}, ["available", "pending"])).toBe(false);
    expect(needs({}, ["available"], undefined)).toBe(false);
    expect(needs({ paused: true })).toBe(false);
    // Never connected, or its connection was removed: it is set aside, not broken.
    expect(needs({ connected: false }, ["pending"])).toBe(false);
    // A half-finished browser sign-in still has a page open that only the owner can finish.
    expect(needs({ connected: false }, ["pending"], true)).toBe(true);
  });
});

describe("account labels", () => {
  it("shows Browser only for browser connections; an account without a connection is API", () => {
    expect(accountModeText(account({ connection: "browser" }))).toBe("Browser");
    expect(accountModeText(account({ connection: undefined }))).toBe("API");
    expect(accountModeText(account({ connection: "oauth" }))).toBe("API");
  });

  it("names every autonomy level in plain words", () => {
    expect(levelText("suggest")).toBe("Only prepares");
    expect(levelText("approve")).toBe("Asks me");
    expect(levelText("autonomous")).toBe("By itself");
  });
});

describe("number and time validation", () => {
  it("treats an empty character limit as inherit and rejects values outside 1 to 20000", () => {
    expect(parseCharacterLimit("  ")).toEqual({ ok: true, value: undefined });
    expect(parseCharacterLimit("280")).toEqual({ ok: true, value: 280 });
    expect(parseCharacterLimit("0").ok).toBe(false);
    expect(parseCharacterLimit("20001").ok).toBe(false);
    expect(parseCharacterLimit("12.5").ok).toBe(false);
  });

  it("allows zero daily limits and caps them at one million", () => {
    expect(parseDailyLimit("0")).toEqual({ ok: true, value: 0 });
    expect(parseDailyLimit("1000001").ok).toBe(false);
  });

  it("reports working hours problems in plain words", () => {
    const base = {
      timeZone: "Europe/Istanbul",
      days: [1],
      start: "09:00",
      end: "17:00",
    };
    expect(workingHoursError(base)).toBeUndefined();
    expect(workingHoursError({ ...base, days: [] })).toBe("Choose at least one day.");
    expect(workingHoursError({ ...base, start: "9am" })).toBe("Use 24-hour times such as 09:00.");
    expect(workingHoursError({ ...base, timeZone: "Not/AZone" })).toBe("Choose a valid time zone.");
  });
});

it("summarizes only the operations that are available", async () => {
  const { capabilitySummary } = await import("./accountsModel");
  expect(
    capabilitySummary([
      { operation: "publish", status: "available" },
      { operation: "reply", status: "expired" },
      { operation: "message.start", status: "available" },
    ]),
  ).toBe("Post, Messages");
  expect(capabilitySummary([{ operation: "publish", status: "pending" }])).toBe("");
});

describe("one sentence per account", () => {
  const problem = (
    patch: Partial<SocialAccount>,
    capabilities: Parameters<typeof accountProblemText>[0]["capabilities"] = [],
    needsHuman = false,
  ) => accountProblemText({ account: account(patch), capabilities, needsHuman, now: NOW });

  it("says nothing about a working account", () => {
    expect(problem({}, [{ status: "available" }, { status: "pending" }])).toBeUndefined();
  });

  it("names what the owner has to do", () => {
    expect(problem({}, [], true)).toBe("X waits for you in the browser");
    expect(problem({ expiresAt: NOW - 1 })).toBe("Signed out of X");
    expect(problem({ connected: false })).toBe("Not signed in yet");
    expect(problem({ connected: false, platformId: "x-1" })).toBe("The connection was removed");
    expect(problem({}, [{ status: "pending", reasonCode: "x.api.paid_product" }])).toBe(
      "X API billing is off",
    );
    expect(problem({}, [{ status: "pending" }])).toBe(
      "X has not allowed anything for this account yet",
    );
  });
});

describe("current values on the account's rows", () => {
  const language = getLanguagePreference();
  afterEach(() => setLanguagePreference(language));

  it("writes a time the way the time field shows it, also in Turkish", async () => {
    await setLanguagePreference("tr");
    expect(postingTimesSummary([{ days: [1, 2, 3, 4, 5, 6, 7], time: "09:00" }])).toContain(
      "09:00",
    );
  });

  it("joins equal AI levels and tells different ones apart", () => {
    const levels = DEFAULT_AUTONOMY.levels;
    expect(aiLevelsSummary({ ...levels, publish: "approve", reply: "approve" })).toBe(
      "Posts and answers: Asks me",
    );
    expect(aiLevelsSummary({ ...levels, publish: "autonomous", reply: "suggest" })).toBe(
      "Posts: By itself · Answers: Only prepares",
    );
  });

  it("reads out times that repeat every day and counts the others", () => {
    const every = [0, 1, 2, 3, 4, 5, 6];
    expect(postingTimesSummary([])).toBe("No posting times");
    expect(
      postingTimesSummary([
        { days: every, time: "09:00" },
        { days: every, time: "13:00" },
      ]),
    ).toMatch(/^Every day 0?9:00\sAM, 0?1:00\sPM$/);
    expect(postingTimesSummary([{ days: [1], time: "09:00" }])).toBe("Once a week");
    expect(postingTimesSummary([{ days: [1, 3, 5], time: "09:00" }])).toBe("3 times a week");
  });

  it("drops what a platform never has and keeps what another connection would open", () => {
    const rows = [
      { reasonCode: "api.ready" },
      { reasonCode: "unsupported.platform" },
      { reasonCode: "unsupported.not_yet" },
      { reasonCode: "browser.api_required" },
    ] as const;
    expect(platformCapabilities(rows as never)).toEqual([rows[0], rows[3]]);
  });
});

it("does not report a healthy connection when intervention status is unknown", () => {
  expect(
    accountHealth({
      account: account(),
      capabilities: [],
      needsHuman: undefined,
      now: NOW,
    }).text,
  ).toBe("Connection status unknown");
});
