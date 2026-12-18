// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CaptureRule } from "../../model/audience";
import type { Capability, SocialAccount, SocialRule } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AutomationsView } from "./AutomationsView";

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
    handlers?: Record<string, (input?: Record<string, unknown>) => unknown>;
  } = {},
) {
  const calls: { action: string; input?: Record<string, unknown> }[] = [];
  const request = vi.fn(async (action: string, input?: Record<string, unknown>) => {
    calls.push({ action, input });
    if (options.handlers?.[action]) return options.handlers[action](input);
    if (action === "captureRules.list") return { items: options.captureRules ?? [] };
    if (action === "captureRules.setEnabled")
      return {
        ...(options.captureRules?.find((item) => item.id === input?.id) ?? makeCaptureRule()),
        enabled: input?.enabled,
      };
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
    onBack?: () => void;
    onNavigate?: (screen: string, target?: unknown) => void;
  } = {},
) {
  await act(async () =>
    root.render(
      createElement(AutomationsView, {
        client,
        accounts: overrides.accounts ?? [
          makeAccount({ id: "a1", name: "Main IG", platform: "instagram" }),
          makeAccount({ id: "a2", name: "Studio X", platform: "x" }),
        ],
        capabilities: overrides.capabilities ?? {},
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
