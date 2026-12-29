// @vitest-environment happy-dom
import { readPages, readPlatformRequests } from "./useOverviewData";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialCampaign, SocialDraft, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { OverviewScreen } from "./OverviewScreen";

let element: HTMLDivElement;
let root: Root;

const account = (id: string, patch: Partial<SocialAccount> = {}): SocialAccount => ({
  id,
  platform: "x",
  platformId: `pid-${id}`,
  name: `Account ${id}`,
  accountType: "member",
  scopes: [],
  accessApproved: true,
  connected: true,
  paused: false,
  executorId: "exec-1",
  grants: { p1: ["read", "draft", "publish"] },
  createdAt: 1,
  ...patch,
});

const job = (id: string, patch: Partial<SocialJob> = {}): SocialJob => ({
  id,
  operationId: `op-${id}`,
  dedupeKey: `dk-${id}`,
  accountId: "a1",
  projectIds: ["p1"],
  provider: "x",
  kind: "publish",
  payload: { text: `Post ${id}`, media: [] },
  status: "queued",
  scheduledAt: Date.now() + 3_600_000,
  attempts: 1,
  createdAt: Date.now() - 60_000,
  actorId: "owner",
  ...patch,
});

const draft = (id: string, patch: Partial<SocialDraft> = {}): SocialDraft => ({
  id,
  accountId: "a1",
  projectId: "p1",
  kind: "reply",
  threadId: "t1",
  contactId: "c1",
  inboundEventId: `ev-${id}`,
  text: "Here is how annual billing works.",
  factIds: ["f1"],
  createdAt: Date.now() - 30_000,
  ...patch,
});

function buttonWithText(
  text: string,
  container: ParentNode = element,
): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

async function click(button: HTMLButtonElement | undefined) {
  expect(button).toBeDefined();
  await act(async () => {
    button!.click();
  });
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

it("lets the setup card ask for the account, and hold the only filled button, while steps remain", async () => {
  const onNavigate = vi.fn();
  let accounts: SocialAccount[] = [];
  const client = {
    sectionSnapshot: vi.fn(async () => ({
      snapshot: { accounts, capabilities: {}, jobs: [], campaigns: [], drafts: [], contacts: [] },
    })),
    browser: { needsHuman: { list: vi.fn(async () => ({ items: [] })) } },
    accountRequests: { list: vi.fn(async () => ({ items: [] })) },
    ai: { actions: vi.fn(async () => ({ items: [] })) },
    request: vi.fn(async () => ({})),
  } as unknown as SocialClient;
  const show = async (key: string, hasAccount: boolean) => {
    act(() =>
      root.render(
        createElement(OverviewScreen, {
          key,
          client,
          machineId: "setup-host",
          shellState: { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: false },
          setup: { hasAccount, aiModelChosen: false },
          active: true,
          onNavigate,
        }),
      ),
    );
    await settle();
  };
  const filled = () =>
    [...element.querySelectorAll('button[class*="primary"]')].map((button) =>
      button.textContent?.trim(),
    );
  await show("none", false);
  expect(element.textContent).toContain("Set up Social");
  expect(element.textContent).not.toContain("No social accounts yet");
  expect(filled()).toEqual(["Connect"]);
  accounts = [account("a1")];
  await show("one", true);
  expect(buttonWithText("New post")).toBeDefined();
  expect(filled()).toEqual(["Choose"]);
});

it("shows a single zero-account onboarding state with Connect account and Ask AI, keeping Activity available", async () => {
  const onNavigate = vi.fn();
  const openChat = vi.fn();
  const client = {
    sectionSnapshot: vi.fn(async () => ({
      snapshot: {
        accounts: [],
        capabilities: {},
        jobs: [],
        campaigns: [],
        drafts: [],
        contacts: [],
      },
    })),
    browser: { needsHuman: { list: vi.fn(async () => ({ items: [] })) } },
    accountRequests: { list: vi.fn(async () => ({ items: [] })) },
    ai: { actions: vi.fn(async () => ({ items: [] })) },
    request: vi.fn(async () => ({})),
  } as unknown as SocialClient;

  act(() =>
    root.render(
      createElement(OverviewScreen, {
        client,
        machineId: "m1",
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        active: true,
        onNavigate,
        openChat,
      }),
    ),
  );
  await settle();

  expect(element.textContent).toContain("No social accounts yet");
  expect(element.querySelector('section[aria-label="Next posts"]')).toBeNull();
  expect(element.querySelector('section[aria-label="Activity"]')).not.toBeNull();
  expect(element.querySelector('section[aria-label="Needs you"]')).toBeNull();

  await click(buttonWithText("Connect account"));
  expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });

  await click(buttonWithText("Ask AI"));
  expect(openChat).toHaveBeenCalledTimes(1);
});

it("shows a recoverable FailureState instead of zero-account empty text when the first accounts read fails", async () => {
  const sectionSnapshot = vi
    .fn()
    .mockRejectedValueOnce(new Error("Host read error"))
    .mockResolvedValue({
      snapshot: {
        accounts: [],
        capabilities: {},
        jobs: [],
        campaigns: [],
        drafts: [],
        contacts: [],
      },
    });
  const client = {
    sectionSnapshot,
    browser: { needsHuman: { list: vi.fn(async () => ({ items: [] })) } },
    accountRequests: { list: vi.fn(async () => ({ items: [] })) },
    ai: { actions: vi.fn(async () => ({ items: [] })) },
    request: vi.fn(async () => ({})),
  } as unknown as SocialClient;

  act(() =>
    root.render(
      createElement(OverviewScreen, {
        client,
        machineId: "m1",
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        active: true,
        onNavigate: vi.fn(),
      }),
    ),
  );
  await settle();

  expect(element.textContent).toContain("Could not read the accounts");
  expect(element.textContent).not.toContain("No social accounts yet");
  await click(buttonWithText("Try again"));
  expect(sectionSnapshot.mock.calls.filter(([input]) => input.section === "accounts")).toHaveLength(
    2,
  );
  expect(element.textContent).toContain("No social accounts yet");
});

it.each([
  ["before it opened", false],
  ["while it was being read", true],
])(
  "reads Activity once more when the computer is back, if it went offline %s",
  async (_when, onlineFirst) => {
    let fail: ((reason: Error) => void) | undefined;
    let broken = true;
    const history = vi.fn(() =>
      broken
        ? new Promise<never>((_resolve, reject) => {
            fail = reject;
          })
        : Promise.resolve({ snapshot: { jobs: [job("late", { status: "succeeded" })] } }),
    );
    const client = {
      sectionSnapshot: vi.fn(({ section, limit }: { section?: string; limit?: number }) =>
        // Needs you reads the same section in larger pages.
        section === "history" && limit === 20
          ? history()
          : Promise.resolve({
              snapshot: { accounts: [account("a1")], capabilities: {}, jobs: [], campaigns: [] },
            }),
      ),
      ai: { actions: vi.fn(async () => ({ items: [] })) },
      request: vi.fn(async () => ({})),
    } as unknown as SocialClient;
    const show = async (hostOnline: boolean) => {
      act(() =>
        root.render(
          createElement(OverviewScreen, {
            client,
            machineId: "m1",
            shellState: { hostOnline, unreachable: !hostOnline, aiStopped: false },
            active: true,
            onNavigate: vi.fn(),
          }),
        ),
      );
      await settle();
      await settle();
    };
    const failRead = async () => {
      fail!(new Error("connection lost"));
      await settle();
    };
    const problem = "The activity could not be read.";

    if (onlineFirst) await show(true);
    await show(false);
    await failRead();
    expect(element.textContent).toContain(problem);
    expect(history).toHaveBeenCalledTimes(1);

    // Back, but this read fails as well: it is not repeated by itself while the computer stays on.
    await show(true);
    expect(history).toHaveBeenCalledTimes(2);
    await failRead();
    await show(true);
    expect(element.textContent).toContain(problem);
    expect(history).toHaveBeenCalledTimes(2);

    broken = false;
    await show(false);
    expect(history).toHaveBeenCalledTimes(2);
    await show(true);
    expect(history).toHaveBeenCalledTimes(3);
    expect(element.textContent).toContain("Post late");
    expect(element.textContent).not.toContain(problem);

    // A read that worked stays as it is.
    await show(false);
    await show(true);
    expect(history).toHaveBeenCalledTimes(3);
  },
);

describe("an account the list does not hold", () => {
  const view = (failing: { accounts: boolean }) => {
    const client = {
      sectionSnapshot: vi.fn(async ({ section }: { section?: string }) => {
        if (section === "accounts" && failing.accounts) throw new Error("Host read error");
        return {
          snapshot: {
            accounts: section === "accounts" ? [account("a1", { name: "Studio" })] : [],
            capabilities: {},
            jobs:
              section === "history"
                ? [
                    job("known", { status: "succeeded" }),
                    job("gone", { status: "succeeded", accountId: "a2" }),
                  ]
                : [],
            campaigns: [],
            drafts: [],
            contacts: [],
          },
        };
      }),
      browser: {
        needsHuman: {
          list: vi.fn(async () => ({
            items: ["a1", "a2"].map((accountId) => ({
              id: `check-${accountId}`,
              accountId,
              platform: "instagram",
              reason: "login",
              at: 1,
            })),
          })),
        },
      },
      accountRequests: { list: vi.fn(async () => ({ items: [] })) },
      ai: { actions: vi.fn(async () => ({ items: [] })) },
      request: vi.fn(async () => ({})),
    } as unknown as SocialClient;
    return async (hostOnline: boolean) => {
      act(() =>
        root.render(
          createElement(OverviewScreen, {
            client,
            machineId: "m1",
            shellState: { hostOnline, unreachable: false, aiStopped: false },
            active: true,
            onNavigate: vi.fn(),
          }),
        ),
      );
      await settle();
      await settle();
    };
  };
  const activity = () => element.querySelector('section[aria-label="Activity"]')!.textContent;

  it("is called removed in Activity only once the accounts were read, not when opened offline", async () => {
    const show = view({ accounts: false });
    await show(false);
    expect(activity()).toContain("Post known");
    expect(element.textContent).not.toContain("Removed account");
    expect(activity()).not.toContain("Publishing,");

    await show(true);
    expect(activity()).toContain("Publishing, Studio");
    expect(activity()).toContain("Publishing, Removed account");

    await show(false);
    expect(activity()).toContain("Publishing, Studio");
    expect(activity()).toContain("Publishing, Removed account");
  });

  it("leaves only the platform on a browser check while the accounts cannot be read", async () => {
    const failing = { accounts: true };
    await view(failing)(true);
    expect(element.textContent).toContain("Could not read the accounts");
    expect(buttonWithText("Open live view")).toBeDefined();
    expect(element.textContent).toContain("Instagram");
    expect(element.textContent).not.toContain("Removed account");
    expect(element.textContent).not.toContain("· Instagram");

    failing.accounts = false;
    await click(buttonWithText("Try again"));
    await settle();
    expect(element.textContent).toContain("Studio · Instagram");
    expect(element.textContent).toContain("Removed account · Instagram");
  });
});

it("renders every waiting item in Needs you with badge count strictly equal to rows and working actions", async () => {
  const onNavigate = vi.fn();
  const scheduledAt = Date.now() + 7_200_000;
  const accounts = [
    account("a1", { name: "Studio X", platform: "x" }),
    account("a2", { name: "Expired FB", platform: "facebook", expiresAt: 1 }),
  ];
  const heldPost = job("j-held", {
    accountId: "a1",
    campaignId: "c1",
    status: "review",
    reviewReason: "awaiting_approval",
    payload: { text: "Launch day post", media: [] },
  });
  const failedDm = job("j-fail", {
    accountId: "a1",
    kind: "message",
    status: "failed",
    error: "Platform rejected the request. Check content and account access.",
    payload: { text: "Follow-up DM", media: [], threadId: "t-dm" },
  });
  const uncertainPost = job("j-uncertain", {
    accountId: "a1",
    campaignId: "c2",
    status: "review",
    reviewReason: "retry_exhausted",
    payload: { text: "Uncertain post", media: [] },
  });
  const openDraft = draft("d1", {
    accountId: "a1",
    text: "First line\n" + "x".repeat(160) + "\nFinal sentence.",
  });
  let attempts = 0;
  const request = vi.fn(async (action: string) => {
    if (action === "drafts.read") return openDraft;
    if (action === "drafts.approve") return { ...openDraft, approvedAt: 45 };
    if (action === "jobs.forDraft") return { jobs: [] };
    if (action === "thread.read")
      return {
        id: "t1",
        kind: "message",
        accountId: "a1",
        projectId: "p1",
        contactId: "c1",
        events: [{ id: "ev-d1", direction: "inbound", text: "What is included?" }],
      };
    if (action === "replies.send") {
      if (!attempts++) throw Error("disconnected");
      return { id: "sent", accountId: "a1", draftId: "d1", status: "queued" };
    }
    if (action === "jobs.status") return { jobs: [], page: { offset: 0, limit: 100, total: 0 } };
    if (action === "campaigns.preview") {
      return {
        campaign: {
          id: "c1",
          revision: 4,
          variants: [{ accountId: "a1", text: "Launch day post" }],
        } as unknown as SocialCampaign,
      };
    }
    if (action === "facebook.management.list") {
      return {
        requests: [{ id: "fb-1", status: "pending", summary: "Update Page bio", createdAt: 100 }],
      };
    }
    return {};
  });
  const resolveHuman = vi.fn(async () => undefined);
  const client = {
    sectionSnapshot: vi.fn(async (input: { section?: string }) => {
      if (input.section === "accounts") {
        return { snapshot: { accounts, capabilities: {} } };
      }
      if (input.section === "campaigns") {
        return {
          snapshot: {
            accounts,
            campaigns: [
              {
                id: "c-next",
                name: "Next",
                variants: [],
                revision: 1,
                paused: false,
                createdAt: 1,
                projectIds: [],
              },
            ],
            jobs: [
              job("j-next", {
                campaignId: "c-next",
                scheduledAt,
                payload: { text: "Tomorrow update", media: [] },
              }),
            ],
          },
        };
      }
      if (input.section === "history") {
        return { snapshot: { jobs: [heldPost, failedDm, uncertainPost] } };
      }
      if (input.section === "inbox") {
        return {
          snapshot: {
            drafts: [openDraft],
            contacts: [
              {
                id: "c1",
                name: "Ana",
                accountId: "a1",
                platformId: "ana",
                projectIds: [],
                createdAt: 1,
              },
            ],
          },
        };
      }
      return { snapshot: {} };
    }),
    browser: {
      needsHuman: {
        list: vi.fn(async () => ({
          items: [{ id: "nh-1", accountId: "a1", platform: "x", reason: "challenge", at: 200 }],
        })),
        resolve: resolveHuman,
      },
    },
    accountRequests: {
      list: vi.fn(async () => ({
        items: [
          {
            id: "ar-1",
            projectId: "p1",
            projectName: "Demo project",
            platform: "linkedin",
            accountType: "organization",
            suggestedName: "Demo Labs",
            reason: "Need a company Page",
            requestedBy: { provider: "codex", actorId: "s1" },
            status: "pending",
            createdAt: 50,
            updatedAt: 50,
          },
        ],
      })),
      approve: vi.fn(),
      dismiss: vi.fn(async () => ({})),
    },
    browserViewFrame: vi.fn(async () => null),
    browserViewInput: vi.fn(async () => undefined),
    ai: { actions: vi.fn(async () => ({ items: [] })), undo: vi.fn() },
    request,
  } as unknown as SocialClient;

  act(() =>
    root.render(
      createElement(OverviewScreen, {
        client,
        machineId: "m1",
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        active: true,
        onNavigate,
      }),
    ),
  );
  await settle();

  const needsSection = element.querySelector('section[aria-label="Needs you"]');
  expect(needsSection).not.toBeNull();
  const rows = needsSection!.querySelectorAll("li");
  // 1 browser check + 1 failed + 1 uncertain + 1 held post + 1 reply draft + 1 account request + 1 platform request + 1 expired account = 8
  expect(rows).toHaveLength(8);
  expect(needsSection!.querySelector('[aria-label="8 waiting for you"]')?.textContent).toBe("8");

  // Translated failure reason is immediately visible, and suggested name is inline (no InfoPopover).
  expect(needsSection!.textContent).toContain(
    "The platform rejected the send. Check the content and account access.",
  );
  expect(needsSection!.textContent).toContain("Demo project · Demo Labs");
  expect(needsSection!.textContent).toContain("Update Page bio");

  // Uncertain send has Review (never a blind Retry); only the failed send has Retry.
  const retryButtons = [...needsSection!.querySelectorAll("button")].filter(
    (b) => b.textContent?.trim() === "Retry",
  );
  expect(retryButtons).toHaveLength(1);
  await click(retryButtons[0]);
  expect(request).toHaveBeenCalledWith("jobs.retry", { id: "j-fail" });

  expect(buttonWithText("Approve", needsSection!)).toBeUndefined();
  const reviews = () =>
    [...needsSection!.querySelectorAll("button")].filter(
      (b) => b.textContent === "Review" && b.getAttribute("aria-label")?.includes("Studio X"),
    );
  await click(reviews().find((b) => b.closest("li")?.textContent?.includes("Launch day post")));
  expect(onNavigate).toHaveBeenCalledWith("posts", {
    view: "calendar",
    campaignId: "c1",
    accountId: "a1",
    review: true,
  });
  await click(reviews().find((b) => b.closest("li")?.textContent?.includes("First line")));
  expect(document.body.textContent).toContain(openDraft.text);
  const preview = document.querySelector('[role="dialog"]')!;
  expect(preview.textContent).toContain("Private");
  expect(preview.textContent).toContain("Ana");
  expect(preview.textContent).toContain("@ana");
  expect(preview.querySelector("blockquote")?.textContent).toContain("What is included?");
  expect(preview.textContent).not.toMatch(/Account a1|Contact c1|Conversation · t1/);
  expect(buttonWithText("Edit in Inbox", preview)).toBeDefined();
  expect(request).not.toHaveBeenCalledWith("drafts.approve", expect.anything(), expect.anything());
  await click(buttonWithText("Approve and send", document));
  expect(document.body.textContent).toContain("Approved, sending unconfirmed");
  await click(buttonWithText("Retry same reply", document));
  expect(request).toHaveBeenCalledWith(
    "drafts.approve",
    { id: "d1", reviewedDraft: openDraft, reviewedCancellations: [] },
    expect.any(String),
  );
  const calls = request.mock.calls as unknown as [string, unknown, string][];
  expect(calls.filter(([a]) => a === "drafts.approve")).toHaveLength(1);
  const sends = calls.filter(([a]) => a === "replies.send");
  expect(sends).toHaveLength(2);
  expect(sends[0][2]).not.toBe(sends[1][2]);
  expect(sends[1][1]).toEqual({ id: "d1", retryApprovedAt: 45 });

  // Open live view opens Sheet in document.body with account name.
  await click(buttonWithText("Open live view", needsSection!));
  expect(document.body.querySelector('section[aria-label="Live browser view"]')).not.toBeNull();
  expect(document.body.textContent).toContain("Studio X · X");

  // Next posts row opens Posts calendar with campaignId + at.
  const nextSection = element.querySelector('section[aria-label="Next posts"]');
  expect(nextSection?.textContent).toContain("Tomorrow update");
  await click(nextSection?.querySelector<HTMLButtonElement>("li button") ?? undefined);
  expect(onNavigate).toHaveBeenCalledWith("posts", {
    view: "calendar",
    campaignId: "c-next",
    at: scheduledAt,
  });
});

it("hides Activity filter in 5-row preview and reveals filter after clicking Show all, and makes New post secondary while setup has open steps", async () => {
  localStorage.clear();
  const manyJobs = Array.from({ length: 7 }, (_, i) =>
    job(`j-${i}`, {
      accountId: "a1",
      status: "succeeded",
      createdAt: Date.now() - (i + 1) * 60_000,
    }),
  );
  const client = {
    sectionSnapshot: vi.fn(async (input: { section?: string }) => {
      if (input.section === "accounts") {
        return { snapshot: { accounts: [account("a1")], capabilities: {} } };
      }
      if (input.section === "history") {
        return { snapshot: { jobs: manyJobs } };
      }
      return { snapshot: { jobs: [], campaigns: [], drafts: [], contacts: [] } };
    }),
    browser: { needsHuman: { list: vi.fn(async () => ({ items: [] })) } },
    accountRequests: { list: vi.fn(async () => ({ items: [] })) },
    ai: { actions: vi.fn(async () => ({ items: [] })), undo: vi.fn() },
    request: vi.fn(async () => ({})),
  } as unknown as SocialClient;

  act(() =>
    root.render(
      createElement(OverviewScreen, {
        client,
        machineId: "m-setup",
        shellState: { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: false },
        setup: { hasAccount: true, aiModelChosen: false },
        active: true,
        onNavigate: vi.fn(),
        turnOnSending: vi.fn(async () => undefined),
      }),
    ),
  );
  await settle();

  // Setup card is mounted inside Overview and holds the one primary button; New post is secondary.
  expect(element.textContent).toContain("Set up Social");
  expect(buttonWithText("New post")?.getAttribute("data-button-variant")).toBe("secondary");

  // Overview Activity preview shows 5 rows, no filter bar, and Show all.
  const activity = element.querySelector('section[aria-label="Activity"]')!;
  expect(activity.querySelector('[role="radiogroup"]')).toBeNull();
  expect(activity.querySelectorAll(".social-activity-row")).toHaveLength(5);

  await click(buttonWithText("Show all", activity));
  expect(activity.querySelector('[role="radiogroup"]')).not.toBeNull();
  expect(activity.querySelectorAll(".social-activity-row")).toHaveLength(7);
});

it("refuses to approve or send a reply draft whose text changed since loading, and hides dismissed or already-sent drafts", async () => {
  const navigateDraft = vi.fn();
  const readyDraft = draft("d-changed", {
    accountId: "a1",
    threadId: "t-changed",
    createdAt: 100,
    text: "Original text the owner saw.",
  });
  const dismissedDraft = draft("d-dismiss", {
    accountId: "a1",
    threadId: "t-dismiss",
    createdAt: 200,
    text: "Owner will dismiss this.",
  });
  const sentDraft = draft("d-sent", {
    accountId: "a1",
    threadId: "t-sent",
    createdAt: 300,
    text: "Already sent reply.",
  });
  const request = vi.fn(async (action: string, input: Record<string, unknown>) => {
    if (action === "drafts.read" && input.id === "d-changed") {
      return { ...readyDraft, text: "Different text edited elsewhere." };
    }
    return {};
  });
  const client = {
    sectionSnapshot: vi.fn(async (input: { section?: string }) => {
      if (input.section === "accounts") {
        return { snapshot: { accounts: [account("a1")], capabilities: {} } };
      }
      if (input.section === "history") {
        return {
          snapshot: {
            jobs: [job("j-sent", { kind: "reply", status: "succeeded", draftId: "d-sent" })],
          },
        };
      }
      if (input.section === "inbox") {
        return {
          snapshot: { drafts: [readyDraft, dismissedDraft, sentDraft], contacts: [], threads: [] },
        };
      }
      return { snapshot: { jobs: [], campaigns: [], drafts: [], contacts: [], threads: [] } };
    }),
    browser: { needsHuman: { list: vi.fn(async () => ({ items: [] })) } },
    accountRequests: { list: vi.fn(async () => ({ items: [] })) },
    ai: { actions: vi.fn(async () => ({ items: [] })), undo: vi.fn() },
    request,
  } as unknown as SocialClient;

  act(() =>
    root.render(
      createElement(OverviewScreen, {
        client,
        machineId: "m-drafts",
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        active: true,
        onNavigate: navigateDraft,
      }),
    ),
  );
  await settle();

  const needsSection = element.querySelector('section[aria-label="Needs you"]')!;
  // Already-sent draft is excluded; only readyDraft + dismissedDraft render (2 rows).
  expect(needsSection.querySelectorAll("li")).toHaveLength(2);
  expect(needsSection.textContent).not.toContain("Already sent reply.");

  // Dismiss hides the dismissed draft immediately and lowers the badge count to 1.
  const row = (text: string) =>
    [...needsSection.querySelectorAll("li")].find((item) => item.textContent?.includes(text))!;
  await click(buttonWithText("Dismiss", row(dismissedDraft.text)));
  expect(needsSection.textContent).toContain(readyDraft.text);
  expect(needsSection.querySelectorAll("li")).toHaveLength(1);
  expect(needsSection.querySelector('[aria-label="1 waiting for you"]')?.textContent).toBe("1");

  await click(buttonWithText("Edit in Inbox", needsSection));
  expect(navigateDraft).not.toHaveBeenCalled();
  expect(needsSection.textContent).toContain("This conversation could not be verified");

  // Approving a draft whose text changed since loading fails and NEVER calls drafts.approve or replies.send.
  await click(buttonWithText("Review", needsSection));
  expect(request).toHaveBeenCalledWith("drafts.read", { id: "d-changed" });
  expect(request).not.toHaveBeenCalledWith("drafts.approve", expect.anything(), expect.anything());
  expect(request).not.toHaveBeenCalledWith("replies.send", expect.anything(), expect.anything());
  expect(document.body.textContent).toContain("This draft changed");
});

it("reads comment decisions once per account and YouTube operations across cursors and reports failed sources", async () => {
  const accounts = [
    account("ig", { platform: "instagram" }),
    account("yt", { platform: "youtube" }),
    account("broken", { platform: "youtube" }),
  ];
  const request = vi.fn(async (action: string, input: Record<string, unknown>) => {
    if (action === "instagram.comments.requests.list")
      return {
        requests: [
          {
            id: "R",
            accountId: "ig",
            threadId: "T",
            action: "hide",
            status: "pending",
            commentText: "Exact comment",
          },
        ],
      };
    if (action === "youtube.operations.list") {
      if (input.accountId === "broken") throw Error("Offline");
      return input.cursor
        ? {
            items: [
              {
                id: "Y",
                accountId: "yt",
                action: "youtube.video.delete",
                status: "awaiting_approval",
                input: { videoId: "exact-video" },
              },
            ],
          }
        : { items: [], next: "more" };
    }
    return { requests: [] };
  });
  const client = {
    sectionSnapshot: async () => ({
      snapshot: {
        accounts,
        threads: Array.from({ length: 15 }, (_, i) => ({
          id: "T" + i,
          kind: "comment",
          accountId: "ig",
        })),
        jobs: [],
        drafts: [],
        contacts: [],
        campaigns: [],
      },
    }),
    request,
    ai: { actions: async () => ({ items: [] }) },
  } as unknown as SocialClient;
  act(() =>
    root.render(
      createElement(OverviewScreen, {
        client,
        machineId: "host",
        active: true,
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        onNavigate: vi.fn(),
      }),
    ),
  );
  await settle();
  expect(request).toHaveBeenCalledWith("instagram.comments.requests.list", { accountId: "ig" });
  expect(
    request.mock.calls.filter(([action]) => action === "instagram.comments.requests.list"),
  ).toHaveLength(1);
  expect(request).toHaveBeenCalledWith("youtube.operations.list", {
    accountId: "yt",
    cursor: "more",
  });
  expect(element.textContent).toContain("Instagram comment moderation");
  expect(element.textContent).toContain("YouTube");
  expect(element.textContent).toContain("Some review requests could not be loaded.");
  const platformRow = [...element.querySelectorAll("li")].find((row) =>
    row.textContent?.includes("Pending YouTube request"),
  );
  await click(buttonWithText("Review", platformRow));
  expect(document.body.textContent).toContain("exact-video");
  expect(request.mock.calls.some(([a]) => a === "youtube.operation.approve")).toBe(false);
});

it("does not report empty schedules or complete attention before later job pages", async () => {
  const client = {
    sectionSnapshot: async ({
      section,
      offsets,
    }: {
      section: string;
      offsets?: { jobs?: number };
    }) => {
      const second = offsets?.jobs === 1;
      return {
        snapshot: {
          accounts: [account("a1")],
          campaigns: [],
          jobs: !second
            ? [job("old", { status: "succeeded" })]
            : [
                job("later", {
                  status: section === "history" ? "review" : "queued",
                  reviewReason: "awaiting_approval",
                  campaignId: "cmp",
                  payload: { text: "Second page post", media: [] },
                }),
              ],
          pages: { jobs: { offset: +second, limit: 1, total: 2 } },
        },
      };
    },
    ai: { actions: async () => ({ items: [] }) },
  } as unknown as SocialClient;
  act(() =>
    root.render(
      createElement(OverviewScreen, {
        client,
        machineId: "host",
        active: true,
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        onNavigate: vi.fn(),
      }),
    ),
  );
  await settle();
  expect(element.textContent).not.toContain("No posts scheduled");
  expect(element.querySelector('[aria-label="Needs you"]')?.textContent).toContain(
    "Second page post",
  );
  expect(element.querySelector('[aria-label="Next posts"]')?.textContent).toContain(
    "Second page post",
  );
});

it("recovers only the latest approved unsent answer from a fresh Host and does not approve twice", async () => {
  const answer = draft("restore", { approvedAt: 500, createdAt: 360 });
  const thread = {
    id: "t1",
    kind: "message",
    accountId: "a1",
    projectId: "p1",
    contactId: "c1",
    events: [{ id: answer.inboundEventId, direction: "inbound", text: "How much?" }],
  };
  const sent = job("past", { kind: "reply", draftId: answer.id, status: "cancelled" });
  let jobs: SocialJob[] = [];
  let drafts = [answer];
  let more = false;
  let currentThread = thread;
  let replyLookup = false;
  const request = vi.fn(async (action: string) => {
    if (action === "drafts.read") return answer;
    if (action === "thread.read") return currentThread;
    if (action === "jobs.forDraft") {
      replyLookup = true;
      return { jobs, currentDraft: true };
    }
    if (action === "replies.send") return { ...sent, status: "queued" };
    return {};
  });
  const show = async (key: string) => {
    const client = {
      request,
      sectionSnapshot: vi.fn(async ({ section, offsets }) => ({
        snapshot: {
          accounts: [account("a1")],
          capabilities: {},
          campaigns: [],
          contacts: [],
          drafts: section === "inbox" ? drafts : [],
          threads: [currentThread],
          jobs: more ? [job("other")] : jobs,
          pages: {
            jobs: { offset: offsets?.jobs ?? 0, limit: 1, total: more ? 8 : jobs.length },
            drafts: { offset: 0, total: drafts.length, limit: 100 },
          },
        },
      })),
      ai: { actions: vi.fn(async () => ({ items: [] })) },
    } as unknown as SocialClient;
    act(() =>
      root.render(
        createElement(OverviewScreen, {
          key,
          client,
          machineId: key,
          active: true,
          onNavigate: vi.fn(),
          shellState: { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true },
        }),
      ),
    );
    await settle();
  };
  jobs = [sent];
  await show("cancelled");
  expect(element.textContent).not.toContain("Approved, not sent");
  jobs = [{ ...sent, draftId: "different", dedupeKey: "reply:t1:ev-restore", status: "succeeded" }];
  await show("other-delivery");
  expect(element.textContent).not.toContain("Approved, not sent");
  jobs = [];
  more = true;
  await show("partial");
  expect(element.textContent).not.toContain("Approved, not sent");
  more = false;
  drafts = [answer, { ...answer, id: "new", approvedAt: undefined, createdAt: 365 }];
  await show("superseded");
  expect(element.textContent).not.toContain("Approved, not sent");
  drafts = [answer, { ...answer, id: "private", createdAt: 365, instagramPrivateReply: true }];
  await show("another-channel");
  expect(element.textContent).toContain("Approved, not sent");
  drafts = [answer];
  currentThread = { ...thread, events: [{ ...thread.events[0], id: "new-question" }] };
  await show("changed");
  expect(element.textContent).not.toContain("Approved, not sent");
  currentThread = thread;
  await show("restarted");
  expect(element.textContent).toContain("Approved, not sent");
  const needs = () => element.querySelector('section[aria-label="Needs you"]')!;
  await click(buttonWithText("Review", needs()));
  expect(document.body.textContent).toContain(answer.text);
  jobs = [sent];
  await click(buttonWithText("Send approved reply", document));
  expect(request.mock.calls.some(([action]) => action === "replies.send")).toBe(false);
  jobs = [];
  await show("second-restart");
  await click(buttonWithText("Review", needs()));
  await click(buttonWithText("Send approved reply", document));
  expect(replyLookup).toBe(true);
  expect(request.mock.calls.filter(([action]) => action === "drafts.approve")).toHaveLength(0);
  expect(request.mock.calls.filter(([action]) => action === "replies.send")).toHaveLength(1);
});

it("keeps an unconfirmed reply in its own project without blocking another draft", async () => {
  const first = draft("first", { text: "Unconfirmed first" }),
    second = draft("second", { threadId: "t2", text: "Another draft" });
  let drafts = [first, second];
  const client = {
    sectionSnapshot: vi.fn(async ({ section }) => ({
      snapshot: {
        accounts: [account("a1")],
        capabilities: {},
        jobs: [],
        campaigns: [],
        threads: [],
        contacts: [],
        drafts: section === "inbox" ? drafts : [],
      },
    })),
    request: vi.fn(async (a, input) => {
      if (a === "jobs.forDraft") return { jobs: [] };
      if (a === "drafts.approve") return { ...first, approvedAt: 45 };
      if (a === "drafts.read") return input.id === first.id ? first : second;
      if (a === "thread.read")
        return {
          id: input.id,
          kind: "message",
          accountId: "a1",
          projectId: "p1",
          contactId: "c1",
          events: [
            {
              direction: "inbound",
              id:
                input.id === "t1"
                  ? drafts.length === 1
                    ? "new-inbound"
                    : first.inboundEventId
                  : second.inboundEventId,
            },
          ],
        };
      if (a === "replies.send") throw Error("Lost");
      return {};
    }),
    ai: { actions: vi.fn(async () => ({ items: [] })) },
  } as unknown as SocialClient;
  const show = async (projectId: string) => {
    await act(async () =>
      root.render(
        createElement(OverviewScreen, {
          client,
          projectId,
          machineId: "host",
          active: true,
          onNavigate: vi.fn(),
          shellState: { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true },
        }),
      ),
    );
    await settle();
  };
  await show("p1");
  const row = (text: string) =>
    [...element.querySelectorAll("li")].find((li) => li.textContent?.includes(text))!;
  await click(buttonWithText("Review", row(first.text)));
  await click(buttonWithText("Approve and send", document));
  const close = async () => {
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await settle();
  };
  await close();
  await click(buttonWithText("Review", row(second.text)));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(second.text);
  await close();
  drafts = [second];
  await show("p2");
  expect(element.textContent).not.toContain("Approved, sending unconfirmed");
  await show("p1");
  expect(element.querySelector('[aria-label="Needs you"]')?.textContent).toContain(
    "Approved, sending unconfirmed",
  );
  await click(buttonWithText("Approved, sending unconfirmed"));
  await click(buttonWithText("Retry same reply", document));
  expect(document.body.textContent).toContain("A newer message arrived");
  expect(buttonWithText("Retry same reply", document)).toBeUndefined();
});

it("keeps older pages and waits until a slow poll settles before the next refresh", async () => {
  vi.useFakeTimers();
  try {
    let finish!: () => void;
    const blocked = new Promise<void>((r) => {
      finish = r;
    });
    const sections = vi.fn(async ({ section, offsets }) => {
      if (section === "accounts") await blocked;
      const offset = offsets?.jobs ?? 0;
      return {
        snapshot: {
          accounts: [account("a1")],
          campaigns: [],
          drafts: [],
          threads: [],
          jobs:
            section === "history"
              ? [
                  job("id" + offset, {
                    status: "review",
                    reviewReason: "awaiting_approval",
                    payload: { text: "Review " + offset, media: [] },
                  }),
                ]
              : [],
          pages: section === "history" ? { jobs: { offset, total: 3, limit: 1 } } : {},
        },
      };
    });
    const client = {
      sectionSnapshot: sections,
      ai: { actions: async () => ({ items: [] }) },
    } as unknown as SocialClient;
    await act(async () =>
      root.render(
        createElement(OverviewScreen, {
          client,
          machineId: "host",
          active: true,
          onNavigate: vi.fn(),
          shellState: { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true },
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(31000));
    expect(sections.mock.calls.filter(([q]) => q.section === "accounts")).toHaveLength(1);
    finish();
    await settle();
    await click(buttonWithText("Partial results · Load more"));
    expect(element.textContent).toContain("Review 2");
    sections.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(31000));
    expect(
      sections.mock.calls.filter(([q]) => q.section === "history" && q.offsets?.jobs),
    ).toHaveLength(0);
    expect(element.textContent).toContain("Review 2");
  } finally {
    vi.useRealTimers();
  }
});

it("discards stale schedule offsets on day change, order change and revision", async () => {
  let revision = "1",
    ids = ["first", "second", "third", "fourth"];
  const sectionSnapshot = vi.fn(async ({ offsets }) => {
    const offset = offsets?.jobs ?? 0;
    return {
      cursor: revision,
      snapshot: {
        jobs: ids.slice(offset, offset + 2).map((id) => job(id)),
        pages: { jobs: { offset, total: ids.length, limit: 2 } },
      },
    };
  });
  const client = { sectionSnapshot } as unknown as SocialClient,
    cache = new Map();
  const read = (day: number, expand = false) =>
    readPages(
      client,
      { section: "campaigns", filters: { jobs: { scheduledFrom: day } } },
      1,
      () => true,
      cache,
      expand,
    );
  await read(1);
  expect((await read(1, true)).more).toBe(false);
  sectionSnapshot.mockClear();
  expect((await read(1)).snapshot?.jobs).toHaveLength(4);
  expect(sectionSnapshot).toHaveBeenCalledTimes(1);
  expect((await read(2)).more).toBe(true);
  await read(2, true);
  ids = ["second", "first", "third", "fourth"];
  expect((await read(2)).more).toBe(true);
  await read(2, true);
  revision = "2";
  expect((await read(2)).more).toBe(true);
});

it.each(["youtube", "instagram"] as const)(
  "drops the %s cursor suffix on head changes",
  async (platform) => {
    const channel = { ...account("a1"), platform, connected: true };
    let ids = ["a", "b"],
      next = "old";
    const request = vi.fn(async (action, { cursor, before }) => {
      if (action === "instagram.management.list") return { requests: [] };
      const after = cursor ?? before;
      const rows = (after ? [after] : ids).map((id) => ({
        id,
        threadId: "thread",
        accountId: channel.id,
        status: platform === "youtube" ? "awaiting_approval" : "pending",
        action: "hide",
        createdAt: 15,
      }));
      return { requests: rows, items: rows, next: after ? undefined : next };
    });
    const client = { request } as unknown as SocialClient,
      cache = new Map();
    const read = (expand = false) =>
      readPlatformRequests(client, [channel], 1, () => true, cache, expand);
    await read();
    expect((await read(true)).more).toBe(false);
    ids = ["b", "a"];
    expect((await read()).more).toBe(true);
    await read(true);
    next = "updated";
    expect((await read()).more).toBe(true);
    expect((await read(true)).items.map((item) => item.id).sort()).toEqual(["a", "b", "updated"]);
  },
);
