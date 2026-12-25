// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withQueryClient } from "../../../../../tests/browser/support/queryTest";
import type { CaptureRule, SocialList } from "../../model/audience";
import type { BoostRule } from "../../model/publishingKit";
import type {
  Capability,
  SocialAccount,
  SocialJob,
  SocialProjectProfile,
  SocialRule,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AutomationsView } from "./AutomationsView";

const Component = withQueryClient(AutomationsView);
let element: HTMLDivElement, root: Root;

const makeAccount = (
  patch: Partial<SocialAccount> & Pick<SocialAccount, "id" | "name">,
): SocialAccount =>
  ({
    platform: "instagram",
    platformId: `p-${patch.id}`,
    accountType: "professional",
    scopes: [],
    accessApproved: true,
    connected: true,
    paused: false,
    executorId: "ex1",
    grants: {},
    createdAt: 1,
    ...patch,
  }) as SocialAccount;

const makeReplyRule = (patch: Partial<SocialRule> = {}): SocialRule => ({
  id: "r1",
  name: "Pricing replies",
  accountId: "a1",
  projectId: "proj1",
  mode: "automatic",
  trigger: "comment",
  topics: ["pricing"],
  dailyLimit: 10,
  enabled: false,
  stopWords: [],
  answers: [{ keyword: "cost", factId: "f1" }],
  ...patch,
});

const makeCaptureRule = (patch: Partial<CaptureRule> = {}): CaptureRule => ({
  id: "c1",
  name: "Capture warm leads",
  enabled: true,
  source: { kind: "own_post_comments", accountId: "a2" },
  filter: { keywords: ["demo"] },
  targetListId: "list1",
  action: { kind: "tag", tag: "lead" },
  createdAt: 1,
  ...patch,
});

function fakeClient(
  options: {
    rules?: SocialRule[];
    captureRules?: CaptureRule[];
    followUps?: BoostRule[];
    jobs?: Partial<SocialJob>[];
    profiles?: SocialProjectProfile[];
    lists?: SocialList[];
    handlers?: Record<string, (input?: Record<string, unknown>) => unknown>;
  } = {},
) {
  const calls: { action: string; input?: Record<string, unknown> }[] = [];
  const request = vi.fn(async (action: string, input?: Record<string, unknown>) => {
    calls.push({ action, input });
    if (options.handlers?.[action]) return options.handlers[action](input);
    if (action === "captureRules.list") return { items: options.captureRules ?? [] };
    if (action === "boosts.list") return options.followUps ?? [];
    if (action === "captureRules.setEnabled")
      return {
        ...(options.captureRules?.find((item) => item.id === input?.id) ?? makeCaptureRule()),
        enabled: input?.enabled,
      };
    if (action === "lists.list") return { items: options.lists ?? [] };
    if (action === "automations.activate" || action === "automations.pause") return {};
    throw new Error(`Unexpected ${action}`);
  });
  const sectionSnapshot = vi.fn(async (input: Record<string, unknown>) => {
    if (input.section !== "rules") throw new Error(`Unexpected section ${String(input.section)}`);
    return {
      cursor: "c1",
      unchanged: false,
      snapshot: {
        rules: options.rules ?? [],
        jobs: options.jobs ?? [],
        drafts: [],
        profiles: options.profiles ?? [],
        accounts: [],
        capabilities: {},
      },
    };
  });
  return {
    client: { request, sectionSnapshot } as unknown as SocialClient,
    calls,
    request,
    sectionSnapshot,
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

async function flush() {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function mount(
  client: SocialClient,
  overrides: {
    accounts?: SocialAccount[];
    capabilities?: Record<string, Capability[]>;
    projectId?: string;
    onBack?: () => void;
    onNavigate?: (screen: string, target?: unknown) => void;
  } = {},
) {
  await act(async () =>
    root.render(
      createElement(Component, {
        client,
        accounts: overrides.accounts ?? [
          makeAccount({ id: "a1", name: "Main IG", platform: "instagram" }),
          makeAccount({ id: "a2", name: "Studio X", platform: "x" }),
        ],
        capabilities: overrides.capabilities ?? {},
        projectId: overrides.projectId,
        projects: [{ id: "proj1", name: "Bycoda" }] as never,
        onBack: overrides.onBack ?? vi.fn(),
        onNavigate: (overrides.onNavigate ?? vi.fn()) as never,
      }),
    ),
  );
  await flush();
}

const switchOf = (name: string) =>
  element.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${name}"]`);

const button = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (candidate) => candidate.textContent?.trim() === label,
  );

it("renders reply rules and capture rules together in one unified table", async () => {
  const fake = fakeClient({
    rules: [makeReplyRule({ enabled: true, mode: "approval" })],
    captureRules: [makeCaptureRule()],
  });
  await mount(fake.client);

  expect(fake.sectionSnapshot).toHaveBeenCalledWith({ section: "rules" });
  expect(fake.request).toHaveBeenCalledWith("captureRules.list");
  expect(element.textContent).toContain("Pricing replies");
  expect(element.textContent).toContain("Reply rule");
  expect(element.textContent).toContain("Main IG");
  expect(element.textContent).toContain("Comments");
  expect(element.textContent).toContain("Ask me first");
  expect(element.textContent).toContain("pricing");
  expect(element.textContent).toContain("cost");

  expect(element.textContent).toContain("Capture warm leads");
  expect(element.textContent).toContain("Capture rule");
  expect(element.textContent).toContain("Studio X");
  expect(element.textContent).toContain("People who commented on my posts");
  expect(element.textContent).toContain("Adds tag lead");
  expect(element.textContent).toContain("demo");
});

it("requires confirmation before enabling an automatic reply rule and sends ENABLE_AUTOMATIC_REPLIES", async () => {
  const fake = fakeClient({
    rules: [makeReplyRule({ mode: "automatic", enabled: false })],
    captureRules: [makeCaptureRule({ enabled: true })],
  });
  await mount(fake.client);

  // Clicking an automatic rule opens the confirmation dialog instead of activating immediately.
  await act(async () => switchOf("Pricing replies")!.click());
  await flush();
  expect(fake.calls.filter((call) => call.action === "automations.activate")).toEqual([]);
  expect(document.body.textContent).toContain("This rule sends replies without asking you first.");

  // Cancel keeps it off.
  await act(async () => button("Cancel")!.click());
  await flush();
  expect(fake.calls.filter((call) => call.action === "automations.activate")).toEqual([]);
  expect(switchOf("Pricing replies")!.getAttribute("aria-checked")).toBe("false");

  // Confirming activates with explicit confirm token.
  await act(async () => switchOf("Pricing replies")!.click());
  await flush();
  await act(async () => button("Turn on rule")!.click());
  await flush();
  expect(fake.calls.filter((call) => call.action === "automations.activate")).toEqual([
    {
      action: "automations.activate",
      input: { id: "r1", confirm: "ENABLE_AUTOMATIC_REPLIES" },
    },
  ]);
  expect(switchOf("Pricing replies")!.getAttribute("aria-checked")).toBe("true");

  // Toggling a capture rule sends captureRules.setEnabled directly.
  await act(async () => switchOf("Capture warm leads")!.click());
  await flush();
  expect(fake.calls.filter((call) => call.action === "captureRules.setEnabled")).toEqual([
    {
      action: "captureRules.setEnabled",
      input: { id: "c1", enabled: false },
    },
  ]);
});

it("shows inline detail banners with Manage account actions for disconnected and paused accounts", async () => {
  const onNavigate = vi.fn();
  const fake = fakeClient({
    rules: [makeReplyRule({ id: "r1", accountId: "a1", name: "IG auto reply", enabled: true })],
    captureRules: [
      makeCaptureRule({
        id: "c1",
        name: "X commenter capture",
        source: { kind: "own_post_comments", accountId: "a2" },
        enabled: true,
      }),
    ],
  });
  await mount(fake.client, {
    accounts: [
      makeAccount({ id: "a1", name: "Main IG", connected: false }),
      makeAccount({ id: "a2", name: "Studio X", platform: "x", connected: true, paused: true }),
    ],
    onNavigate,
  });

  expect(element.textContent).toContain(
    "Main IG is disconnected, so this automation cannot run right now.",
  );
  expect(element.textContent).toContain(
    "Studio X is paused, so this automation cannot run right now.",
  );
  expect(element.textContent).toContain("Attention");

  const manageButtons = Array.from(element.querySelectorAll<HTMLButtonElement>("button")).filter(
    (candidate) => candidate.textContent?.trim() === "Manage account",
  );
  expect(manageButtons).toHaveLength(2);

  await act(async () => manageButtons[0].click());
  expect(onNavigate).toHaveBeenCalledWith("accounts", { accountId: "a1" });
  await act(async () => manageButtons[1].click());
  expect(onNavigate).toHaveBeenCalledWith("accounts", { accountId: "a2" });
});

it("shows an empty state with shortcuts to Audience and Command when there are no automations", async () => {
  const onNavigate = vi.fn();
  const fake = fakeClient({ rules: [], captureRules: [] });
  await mount(fake.client, { onNavigate });

  expect(element.textContent).toContain("No automations yet");
  await act(async () => button("Open Audience")!.click());
  expect(onNavigate).toHaveBeenCalledWith("audience");
  await act(async () => button("Open Command")!.click());
  expect(onNavigate).toHaveBeenCalledWith("command");
});

const typeInto = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("shows Activity counts from matched rule jobs and capture collectedCount, or an em dash when none", async () => {
  const fake = fakeClient({
    rules: [
      makeReplyRule({ id: "r1", accountId: "a1", name: "Pricing replies" }),
      makeReplyRule({ id: "r2", accountId: "a1", name: "Idle rule" }),
    ],
    captureRules: [
      {
        ...makeCaptureRule({ id: "c1", name: "Lead collector" }),
        collectedCount: 14,
      } as CaptureRule,
    ],
    jobs: [
      { id: "j1", ruleId: "r1", accountId: "a1", status: "succeeded" },
      { id: "j2", ruleId: "r1", accountId: "a1", status: "queued" },
      { id: "j3", ruleId: "r1", accountId: "a1", status: "cancelled" },
    ],
  });
  await mount(fake.client);

  expect(element.textContent).toContain("Activity");
  const cells = Array.from(element.querySelectorAll(".inbox-automation-activity")).map((node) =>
    node.textContent?.trim(),
  );
  expect(cells).toEqual(["2", "—", "14"]);
});

it("creates a paused capture rule from the New automation dialog via captureRules.save", async () => {
  const fake = fakeClient({
    lists: [
      {
        id: "list1",
        name: "Warm leads",
        kind: "static",
        projectIds: ["proj1"],
        createdAt: 1,
      },
    ],
    handlers: {
      "captureRules.save": (input) => ({
        id: "c-new",
        name: input?.name,
        enabled: false,
        source: input?.source,
        filter: input?.filter,
        targetListId: input?.targetListId,
        action: input?.action,
        createdAt: 2,
      }),
    },
  });
  await mount(fake.client);

  await act(async () => button("New automation")!.click());
  await flush();
  expect(fake.calls.filter((call) => call.action === "lists.list")).toHaveLength(1);

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const nameInput = dialog.querySelector<HTMLInputElement>(
    'input[type="text"], input:not([type])',
  )!;
  await typeInto(nameInput, "VIP Commenters");

  const keywordInput = dialog.querySelector<HTMLInputElement>('input[placeholder="Add a word"]')!;
  await typeInto(keywordInput, "pricing");
  await act(async () => {
    keywordInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flush();

  await act(async () => button("Save rule")!.click());
  await flush();

  const savedCalls = fake.calls.filter((call) => call.action === "captureRules.save");
  expect(savedCalls).toHaveLength(1);
  expect(savedCalls[0].input).toEqual({
    name: "VIP Commenters",
    source: { kind: "own_post_comments", accountId: "a1", postRef: undefined },
    filter: { keywords: ["pricing"] },
    targetListId: "list1",
    enabled: false,
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(element.textContent).toContain("VIP Commenters");
});

it("creates a paused reply rule from the New automation dialog via automations.create", async () => {
  const fake = fakeClient({
    profiles: [
      {
        projectId: "proj1",
        productName: "Bycoda",
        brandVoice: "Clear and helpful",
        facts: [
          {
            id: "fact-pricing",
            topic: "pricing",
            text: "Plans start at $19/mo",
            source: "docs",
            verifiedAt: 1,
          },
        ],
      },
    ],
    handlers: {
      "automations.create": (input) => ({
        id: "r-new",
        name: input?.name,
        accountId: input?.accountId,
        projectId: input?.projectId,
        trigger: input?.trigger,
        mode: input?.mode,
        topics: input?.topics,
        dailyLimit: input?.dailyLimit,
        stopWords: input?.stopWords,
        answers: input?.answers,
        enabled: false,
      }),
    },
  });
  await mount(fake.client, { projectId: "proj1" });

  await act(async () => button("New automation")!.click());
  await flush();

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const replyRadio = dialog.querySelector<HTMLInputElement>('input[type="radio"][value="reply"]')!;
  await act(async () => replyRadio.click());
  await flush();

  const nameInput = dialog.querySelector<HTMLInputElement>(
    'input[type="text"], input:not([type])',
  )!;
  await typeInto(nameInput, "Pricing FAQ");

  const keywordInput = dialog.querySelector<HTMLInputElement>(
    'input[placeholder="Add a keyword"]',
  )!;
  await typeInto(keywordInput, "Cost");
  await act(async () => {
    keywordInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flush();

  await act(async () => button("Save rule")!.click());
  await flush();

  const createdCalls = fake.calls.filter((call) => call.action === "automations.create");
  expect(createdCalls).toHaveLength(1);
  expect(createdCalls[0].input).toEqual({
    name: "Pricing FAQ",
    accountId: "a1",
    projectId: "proj1",
    trigger: "comment",
    mode: "approval",
    topics: ["pricing"],
    dailyLimit: 10,
    stopWords: [],
    answers: [{ keyword: "cost", factId: "fact-pricing" }],
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(element.textContent).toContain("Pricing FAQ");
  expect(switchOf("Pricing FAQ")?.getAttribute("aria-checked")).toBe("false");
});

const xAccount = (patch: Partial<SocialAccount> = {}) =>
  makeAccount({
    id: "x1",
    name: "Studio X",
    platform: "x",
    connection: "oauth",
    accountType: "member",
    xApiProduct: "payg",
    scopes: ["tweet.read", "tweet.write", "users.read"],
    grants: { proj1: ["publish", "comment"] },
    ...patch,
  } as never);

const makeFollowUp = (patch: Partial<BoostRule> = {}): BoostRule => ({
  id: "b1",
  name: "Popular posts",
  projectId: "proj1",
  accountId: "x1",
  metric: "likes",
  threshold: 100,
  action: { kind: "comment", text: "Read more on our site." },
  windowDays: 7,
  enabled: false,
  fired: 0,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

const labelled = (scope: ParentNode, label: string) => {
  const owner = Array.from(scope.querySelectorAll<HTMLLabelElement>("label")).find(
    (item) => item.textContent?.trim() === label,
  )!;
  return (owner.control ?? document.getElementById(owner.htmlFor)) as HTMLInputElement;
};

it("turns a follow-up rule on only after the owner confirms the automatic send", async () => {
  const fake = fakeClient({
    followUps: [makeFollowUp()],
    handlers: {
      "boosts.setEnabled": (input) => makeFollowUp({ enabled: input?.enabled as boolean }),
    },
  });
  await mount(fake.client, { accounts: [xAccount()] });
  const sent = () => fake.calls.filter((call) => call.action === "boosts.setEnabled");

  await act(async () => switchOf("Popular posts")!.click());
  await flush();
  expect(document.body.textContent).toContain(
    "This rule sends automatically, without another approval from you.",
  );
  expect(document.body.textContent).toContain("Studio X comments: Read more on our site.");
  await act(async () => button("Cancel")!.click());
  await flush();
  expect(sent()).toEqual([]);
  expect(switchOf("Popular posts")!.getAttribute("aria-checked")).toBe("false");

  await act(async () => switchOf("Popular posts")!.click());
  await flush();
  await act(async () => button("Turn on rule")!.click());
  await flush();
  expect(sent().map((call) => call.input)).toEqual([
    { id: "b1", enabled: true, confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS", expectedUpdatedAt: 1 },
  ]);
  expect(switchOf("Popular posts")!.getAttribute("aria-checked")).toBe("true");

  // Turning it off needs no confirmation.
  await act(async () => switchOf("Popular posts")!.click());
  await flush();
  expect(sent()[1].input).toEqual({ id: "b1", enabled: false });
});

it("shows what a follow-up rule did and why it last failed", async () => {
  const fake = fakeClient({
    followUps: [
      makeFollowUp({ enabled: true, fired: 3, lastFiredAt: 1, lastError: "The post is gone." }),
    ],
  });
  await mount(fake.client, { accounts: [xAccount()] });
  expect(element.textContent).toContain("Follow-up rule");
  expect(element.textContent).toContain("When a post reaches 100 (Likes)");
  const activity = element.querySelector(".inbox-automation-activity")!;
  expect(activity.textContent).toMatch(/^3/);
  expect(activity.querySelector("time")).not.toBeNull();
  expect(element.textContent).toContain("This rule could not act on a post.");
});

it("keeps the other automations when follow-up rules cannot be read", async () => {
  const fake = fakeClient({
    rules: [makeReplyRule()],
    handlers: {
      "boosts.list": () => {
        throw new Error("Unsupported social operation: boosts.list");
      },
    },
  });
  await mount(fake.client);
  await vi.waitFor(() =>
    expect(element.textContent).toContain("The follow-up rules could not be loaded."),
  );
  expect(element.textContent).toContain("Pricing replies");
});

it("creates a follow-up rule with the exact input and keeps the form when the save fails", async () => {
  let fail = true;
  const fake = fakeClient({
    handlers: {
      "boosts.save": (input) => {
        if (fail) throw new Error("Busy.");
        return makeFollowUp({ ...input, id: "b2" } as Partial<BoostRule>);
      },
    },
  });
  await mount(fake.client, {
    projectId: "proj1",
    accounts: [
      makeAccount({ id: "browser", name: "Browser only", connection: "browser" } as never),
      xAccount(),
    ],
  });
  await act(async () => button("New automation")!.click());
  await flush();
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await act(async () =>
    dialog.querySelector<HTMLInputElement>('input[type="radio"][value="follow-up"]')!.click(),
  );
  await typeInto(labelled(dialog, "Rule name"), "Popular");
  await typeInto(labelled(dialog, "Number"), "250");
  const text = dialog.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      text,
      "Thank you!",
    );
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Save rule")!.click());
  await flush();

  const input = {
    name: "Popular",
    projectId: "proj1",
    accountId: "x1",
    metric: "likes",
    threshold: 250,
    action: { kind: "comment", text: "Thank you!" },
    windowDays: 7,
  };
  const saves = () =>
    fake.calls.filter((call) => call.action === "boosts.save").map((call) => call.input);
  expect(saves()).toEqual([input]);
  expect(labelled(dialog, "Number").value).toBe("250");
  expect(text.value).toBe("Thank you!");

  fail = false;
  await act(async () => button("Save rule")!.click());
  await flush();
  expect(saves()).toEqual([input, input]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(switchOf("Popular")!.getAttribute("aria-checked")).toBe("false");
});
