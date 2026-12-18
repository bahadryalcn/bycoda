// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialClient } from "../../model/socialClient";
import { CommandScreen } from "./CommandScreen";

let element: HTMLDivElement;
let root: Root;

const plan = {
  planId: "plan-1",
  steps: [
    {
      id: "s1",
      action: "replies.send",
      input: {},
      summary: "Reply to the pricing question",
      needsApproval: true,
    },
    { id: "s2", action: "lists.list", input: {}, summary: "Show lists", needsApproval: false },
  ],
};

const feed = [
  {
    id: "act-1",
    at: Date.now(),
    actor: "owner",
    action: "lists.addMembers",
    summary: "lists.addMembers · account a1",
    status: "done",
    undo: { action: "lists.removeMembers", input: { listId: "l1", personIds: ["p1"] } },
  },
];

function fakeClient(overrides: { command?: () => Promise<unknown> } = {}) {
  const ai = {
    summary: vi.fn(async () => ({
      sentToday: 3,
      pending: 1,
      newPeople: 2,
      replyRate: 0.5,
      waitingForYou: 0,
    })),
    actions: vi.fn(async () => ({ items: feed })),
    command: vi.fn(overrides.command ?? (async () => plan)),
    runPlan: vi.fn(async () => ({ results: [{ stepId: "s2", status: "done" }] })),
    undo: vi.fn(async () => ({})),
    stop: vi.fn(async () => ({ stopped: true })),
    resume: vi.fn(async () => ({ stopped: false })),
    report: vi.fn(async () => ({ done: [], results: [], suggestions: [] })),
  };
  const client = {
    snapshot: vi.fn(async () => ({ aiStopped: false })),
    request: vi.fn(async () => ({ global: {}, platforms: {} })),
    browser: { needsHuman: { list: vi.fn(async () => ({ items: [] })) } },
    ai,
  };
  return client as unknown as SocialClient & { ai: typeof ai };
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return [...element.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function typeCommand(value: string) {
  const area = element.querySelector("textarea") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(button: HTMLButtonElement | undefined) {
  expect(button).toBeDefined();
  await act(async () => {
    button!.click();
  });
  await settle();
}

function render(client: SocialClient, onNavigate = vi.fn()) {
  act(() =>
    root.render(
      createElement(CommandScreen, {
        client,
        machineId: "m1",
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        active: true,
        onNavigate,
      }),
    ),
  );
  return onNavigate;
}

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

it("sends the typed sentence to ai.command and lists the planned steps", async () => {
  const client = fakeClient();
  render(client);
  await settle();
  await typeCommand("Reply to the pricing questions");
  await click(buttonWithText("Plan"));
  expect(client.ai.command).toHaveBeenCalledWith({ text: "Reply to the pricing questions" });
  expect(element.textContent).toContain("Reply to the pricing question");
  expect(element.textContent).toContain("Needs your approval");
  expect(element.textContent).toContain("Will run automatically");
});

it("runs the plan with only the steps the owner approved", async () => {
  const client = fakeClient();
  render(client);
  await settle();
  await typeCommand("Plan it");
  await click(buttonWithText("Plan"));
  await click(buttonWithText("Approve"));
  await click(buttonWithText("Run plan"));
  expect(client.ai.runPlan).toHaveBeenCalledWith({ planId: "plan-1", approvedStepIds: ["s1"] });
});

it("leaves the global AI stop to the shell bar, not the Command screen", async () => {
  const client = fakeClient();
  render(client);
  await settle();
  expect(buttonWithText("Stop all AI")).toBeUndefined();
  expect(buttonWithText("Resume AI")).toBeUndefined();
  expect(client.ai.stop).not.toHaveBeenCalled();
});

it("undoes an activity row through ai.actions.undo", async () => {
  const client = fakeClient();
  render(client);
  await settle();
  await click(buttonWithText("Undo"));
  expect(client.ai.undo).toHaveBeenCalledWith("act-1");
});

it("shows the four clickable summary cards from ai.summary and navigates on click", async () => {
  const client = fakeClient();
  const onNavigate = render(client);
  await settle();
  const tiles = [...element.querySelectorAll<HTMLButtonElement>("[role=group] > button")];
  const values = tiles.map((tile) => tile.children[1]?.textContent);
  expect(values).toEqual(["1", "3", "2", "50%"]);
  await click(tiles[0]);
  await click(tiles[1]);
  await click(tiles[2]);
  await click(tiles[3]);
  expect(onNavigate.mock.calls).toEqual([["content"], ["analytics"], ["audience"], ["inbox"]]);
});

it("shows a Host failure on the screen instead of hiding it", async () => {
  const client = fakeClient({
    command: async () => {
      throw new Error("Connect a social account before asking AI to plan.");
    },
  });
  render(client);
  await settle();
  await typeCommand("Plan");
  await click(buttonWithText("Plan"));
  expect(element.textContent).toContain("The request could not be completed. Try again.");
  expect(element.textContent).not.toContain("Connect a social account before asking AI to plan.");
  await click(buttonWithText("Details"));
  expect(document.body.querySelector('[aria-label="Error details"]')?.textContent).toBe(
    "Connect a social account before asking AI to plan.",
  );
});

it("keeps a failed Snapchat account refresh recoverable in Command", async () => {
  const client = fakeClient();
  const sectionSnapshot = vi
    .fn()
    .mockRejectedValueOnce(new Error("Account snapshot unavailable."))
    .mockResolvedValue({ snapshot: { accounts: [] } });
  client.sectionSnapshot = sectionSnapshot;
  render(client);
  await settle();
  expect(element.textContent).toContain("Could not read the accounts. Try again.");
  expect(element.textContent).not.toContain("Account snapshot unavailable.");
  await click(buttonWithText("Try again"));
  expect(sectionSnapshot).toHaveBeenCalledTimes(2);
  expect(element.textContent).not.toContain("Could not read the accounts. Try again.");
});

it("renders the Control Room cards for accounts, upcoming posts, and unread inbox", async () => {
  const client = fakeClient();
  const scheduledAt = Date.now() + 3_600_000;
  client.sectionSnapshot = vi.fn(async (input: { section?: string }) => {
    if (input.section === "accounts") {
      return {
        cursor: "c1",
        unchanged: false,
        snapshot: {
          executorId: "exec-1",
          hostOnline: true,
          sendingEnabled: true,
          stopped: false,
          pollingEnabled: true,
          accounts: [
            {
              id: "acc-ok",
              platform: "x",
              platformId: "x1",
              name: "Bycoda X",
              accountType: "member",
              scopes: [],
              accessApproved: true,
              connected: true,
              paused: false,
              executorId: "exec-1",
              grants: {},
              createdAt: 1,
            },
            {
              id: "acc-bad",
              platform: "instagram",
              platformId: "ig1",
              name: "Bycoda IG",
              accountType: "professional",
              scopes: [],
              accessApproved: true,
              connected: false,
              paused: false,
              executorId: "exec-1",
              grants: {},
              createdAt: 2,
            },
          ],
          campaigns: [],
          threads: [],
          contacts: [],
          segments: [],
          rules: [],
          jobs: [],
          drafts: [],
          profiles: [],
          capabilities: {},
        },
      };
    }
    return {
      cursor: "c2",
      unchanged: false,
      snapshot: {
        executorId: "exec-1",
        hostOnline: true,
        sendingEnabled: true,
        stopped: false,
        pollingEnabled: true,
        accounts: [],
        campaigns: [
          {
            id: "camp-1",
            name: "Product launch",
            projectIds: [],
            variants: [
              {
                accountId: "acc-ok",
                text: "Shipping Control Room today!",
                media: [{ kind: "image", url: "https://cdn.example.com/launch.png" }],
                scheduledAt,
                factIds: [],
              },
            ],
            revision: 1,
            paused: false,
            createdAt: 1,
          },
        ],
        threads: [],
        contacts: [],
        segments: [],
        rules: [],
        jobs: [
          {
            id: "job-1",
            operationId: "op-1",
            dedupeKey: "dk-1",
            accountId: "acc-ok",
            projectIds: [],
            provider: "x",
            campaignId: "camp-1",
            kind: "publish",
            payload: { text: "Shipping Control Room today!", media: [] },
            status: "queued",
            scheduledAt,
            attempts: 0,
            createdAt: 1,
            actorId: "owner",
          },
          {
            id: "job-2",
            operationId: "op-2",
            dedupeKey: "dk-2",
            accountId: "acc-bad",
            projectIds: [],
            provider: "instagram",
            campaignId: "camp-1",
            kind: "publish",
            payload: { text: "Shipping Control Room today!", media: [] },
            status: "queued",
            scheduledAt,
            attempts: 0,
            createdAt: 1,
            actorId: "owner",
          },
        ],
        drafts: [],
        profiles: [],
        capabilities: {},
      },
    };
  }) as unknown as SocialClient["sectionSnapshot"];
  (client as unknown as { inbox: { unified: ReturnType<typeof vi.fn> } }).inbox = {
    unified: vi.fn(async () => ({
      items: [{ threadId: "t1" }, { threadId: "t2" }, { threadId: "t3" }],
      unreadable: [],
    })),
  };

  const onNavigate = render(client);
  await settle();
  await settle();

  const tiles = [...element.querySelectorAll<HTMLButtonElement>("[role=group] > button")];
  expect(
    tiles.map((tile) => [tile.children[0]?.textContent, tile.children[1]?.textContent]),
  ).toEqual([
    ["Scheduled", "1"],
    ["Sent today", "3"],
    ["Unread", "3"],
    ["Needs attention", "1"],
  ]);
  expect(element.textContent).toContain("Next posts");
  expect(element.textContent).toContain("Shipping Control Room today!");
  expect(element.textContent).toContain("Bycoda IG");

  const nextPostsSection = element.querySelector('section[aria-label="Next posts"]');
  expect(nextPostsSection?.querySelectorAll("li")).toHaveLength(1);
  await click(nextPostsSection?.querySelector("li button") as HTMLButtonElement);
  expect(onNavigate).toHaveBeenCalledWith("content", { campaignId: "camp-1" });

  await click(buttonWithText("Reconnect"));
  expect(onNavigate).toHaveBeenCalledWith("accounts", { accountId: "acc-bad" });
});
