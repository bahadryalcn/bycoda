// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../../connections/model/protocol";
import { useSocialWorkspace } from "./useSocialWorkspace";
import { SocialShell, type SocialHeaderProps, type SocialShellProps } from "./SocialShell";
import { remoteProjectFor } from "../../../connections/public/remoteProjects";
import { requestSocialScreen } from "../../model/socialNavigation";

// The screens, the first-run offer and the app header are stubbed: this test covers the shell.
// Keep the real platform constants (IS_WIN and friends) that the settings chain reads at load.
vi.mock("../../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/tauri/platform")>()),
  IS_MAC: true,
}));
vi.mock("./SocialFirstRun", () => ({ SocialFirstRun: () => null }));
vi.mock("../../../sessions/public/SessionDiscussionPanel", () => ({
  SessionDiscussionPanel: ({ onOpen }: { onOpen(): Promise<string> }) =>
    createElement(
      "button",
      {
        onClick: () => {
          void onOpen();
        },
      },
      "Open session fixture",
    ),
}));
vi.mock("./SocialChatLiveView", () => ({ SocialChatLiveView: () => null }));
vi.mock("./useSocialWorkspace", () => ({ useSocialWorkspace: vi.fn() }));
vi.mock("../../model/socialClient", () => ({ socialClient: vi.fn(() => ({})) }));
vi.mock("../command/CommandScreen", () => ({
  CommandScreen: () => createElement("div", { "data-screen": "command" }),
}));
vi.mock("../content/ContentScreen", () => ({
  ContentScreen: ({ target }: { target?: unknown }) =>
    createElement("div", {
      "data-screen": "content",
      "data-target": target ? JSON.stringify(target) : "",
    }),
}));
vi.mock("../analytics/AnalyticsScreen", () => ({
  AnalyticsScreen: () => createElement("div", { "data-screen": "analytics" }),
}));
vi.mock("../studio/StudioScreen", () => ({
  StudioScreen: () => createElement("div", { "data-screen": "studio" }),
}));
vi.mock("../audience/AudienceScreen", () => ({
  AudienceScreen: () => createElement("div", { "data-screen": "audience" }),
}));
vi.mock("../inbox/InboxScreen", () => ({
  InboxScreen: () => createElement("div", { "data-screen": "inbox" }),
}));
vi.mock("../accounts/AccountsScreen", () => ({
  AccountsScreen: () => createElement("div", { "data-screen": "accounts" }),
}));

let element: HTMLDivElement, root: Root;
const stop = vi.fn(async () => ({ aiStopped: true }));
const resume = vi.fn(async () => ({ aiStopped: false }));
const client = { ai: { stop, resume } };
const machines = [
  { id: "m1", name: "Studio", endpoint: "", environmentId: "e" },
  { id: "m2", name: "Laptop", endpoint: "", environmentId: "e" },
] as unknown as RemoteMachine[];
const selectWorkspace = vi.fn();
const selectHost = vi.fn();
const setAiStopped = vi.fn();
const retry = vi.fn();

type Workspace = ReturnType<typeof useSocialWorkspace>;

function workspace(patch: Partial<Workspace> = {}): Workspace {
  const shell = { hostOnline: true, unreachable: false, aiStopped: false };
  return {
    machines,
    machineId: "m1",
    projects: [],
    projectId: undefined,
    client: client as unknown as Workspace["client"],
    shell,
    loaded: true,
    problem: "",
    selectWorkspace,
    selectHost,
    setAiStopped,
    retry,
    shellFor: () => shell,
    projectFor: () => undefined,
    projectsFor: () => [],
    ...patch,
  };
}

/** Stands in for the app's header chrome; records the props the shell hands it. */
const headerSpy = vi.fn((props: SocialHeaderProps) =>
  createElement("header", { "data-header": "" }, props.children),
);

function render(patch: Partial<Workspace> = {}, props: Partial<SocialShellProps> = {}) {
  vi.mocked(useSocialWorkspace).mockReturnValue(workspace(patch));
  act(() =>
    root.render(
      createElement(SocialShell, {
        cwd: "/work/brand",
        onClose: vi.fn(),
        header: headerSpy,
        ...props,
      }),
    ),
  );
}

function navButtons(): HTMLButtonElement[] {
  const nav = element.querySelector(".social-shell-nav");
  return [...(nav?.querySelectorAll("button") ?? [])];
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

function confirmButton(text: string): HTMLButtonElement | undefined {
  const matches = [...document.querySelectorAll("button")].filter(
    (button) => button.textContent?.trim() === text,
  );
  return matches.at(-1);
}

function panel(screen: string): HTMLElement | null {
  return element.querySelector(`[data-screen="${screen}"]`)?.parentElement ?? null;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  localStorage.removeItem("bycoda.social.chatOpen");
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  stop.mockClear();
  resume.mockClear();
  selectWorkspace.mockClear();
  selectHost.mockClear();
  setAiStopped.mockClear();
  retry.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("routes a Host notification without replacing the current project selection", () => {
  render({ projectId: "brand" });
  act(() => requestSocialScreen("accounts", { accountId: "example" }, "m1"));
  expect(selectHost).toHaveBeenCalledWith("m1");
  expect(selectWorkspace).not.toHaveBeenCalled();
  expect(panel("accounts")?.hidden).toBe(false);
});

it("opens a post from a notification in all projects, whichever project is selected", () => {
  render({ projectId: "brand" });
  act(() => requestSocialScreen("content", { campaignId: "c1", at: 5 }, "m1"));
  expect(selectWorkspace).toHaveBeenCalledWith({ machineId: "m1" });
  expect(panel("content")?.hidden).toBe(false);
});

it("shows the sections in order", () => {
  render();
  expect(navButtons().map((button) => button.textContent?.trim())).toEqual([
    "Command",
    "Content",
    "Inbox",
    "Analytics",
    "Audience",
    "Studio",
    "Live streaming",
    "Accounts & Settings",
  ]);
});

it("names a local project without repeating the default computer in the scope picker", () => {
  render({
    machineId: "local",
    machines: [
      {
        id: "local",
        name: "This computer (local sync)",
        endpoint: "http://127.0.0.1:5500",
        environmentId: "local-env",
      },
    ] as RemoteMachine[],
    projectId: "brand",
    projects: [{ id: "brand", name: "Demo project", cwd: "/work/brand" }],
  });
  const header = element.querySelector("[data-header]");
  expect(header?.textContent).toContain("Demo project");
  expect(header?.textContent).not.toContain("This computer");
});

it("rejects a remote main-workspace folder as the local Host's all-projects fallback", async () => {
  const open = vi.fn(async (_scope: { cwd: string }) => "social-session");
  render(
    {
      machineId: "local",
      machines: [
        {
          id: "local",
          name: "This computer (local sync)",
          endpoint: "http://127.0.0.1:5500",
          environmentId: "local-env",
        },
      ] as RemoteMachine[],
    },
    { cwd: "remote://other-host/project", onOpenSession: open, onSessionMount: vi.fn() },
  );
  await act(async () => buttonWithText("AI chat")!.click());
  await act(async () => buttonWithText("Open session fixture")!.click());
  expect(open.mock.calls[0]?.[0]).toMatchObject({ cwd: "" });
});

it("registers the selected remote project before opening its Social conversation", async () => {
  const open = vi.fn(async (scope: { cwd: string }) => {
    expect(remoteProjectFor(scope.cwd)?.projectId).toBe("social-only-project");
    return "social-session";
  });
  render(
    {
      projectId: "social-only-project",
      projects: [{ id: "social-only-project", name: "Social only", cwd: "/social-only" }],
      machines: [
        {
          id: "m1",
          name: "Remote",
          endpoint: "https://host.test",
          environmentId: "remote-social-test",
        },
      ] as RemoteMachine[],
    },
    { onOpenSession: open, onSessionMount: vi.fn() },
  );
  await act(async () => buttonWithText("AI chat")!.click());
  await act(async () => buttonWithText("Open session fixture")!.click());
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ cwd: "remote://remote-social-test/social-only" }),
  );
});

it("marks the open section and keeps an opened section mounted but hidden", () => {
  render();
  const inbox = navButtons().find((button) => button.textContent?.trim() === "Inbox");
  act(() => inbox?.click());
  expect(inbox?.getAttribute("aria-selected")).toBe("true");
  expect(navButtons()[0]?.getAttribute("aria-selected")).toBe("false");
  expect(panel("inbox")?.hidden).toBe(false);
  expect(panel("command")?.hidden).toBe(true);
  act(() => navButtons()[0]?.click());
  expect(panel("inbox")?.hidden).toBe(true);
  expect(panel("command")?.hidden).toBe(false);
});

it("restores each computer's own section when the workspace changes back", () => {
  render();
  const audienceIndex = navButtons().findIndex(
    (button) => button.textContent?.trim() === "Audience",
  );
  expect(audienceIndex).toBeGreaterThan(0);
  act(() => navButtons()[audienceIndex]?.click());
  render({ machineId: "m2" });
  expect(navButtons()[0]?.getAttribute("aria-selected")).toBe("true");
  render({ machineId: "m1" });
  expect(navButtons()[audienceIndex]?.getAttribute("aria-selected")).toBe("true");
});

it("stops all AI only after the owner confirms, then records the new state", async () => {
  render();
  expect(buttonWithText("Stop all AI")).toBeUndefined();
  act(() => buttonWithText("AI active")?.click());
  await flush();
  expect(stop).not.toHaveBeenCalled();
  act(() => confirmButton("Stop all AI")?.click());
  await flush();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(setAiStopped).toHaveBeenCalledWith(true);
});

it("offers Resume AI while AI is stopped and resumes only after confirmation", async () => {
  render({ shell: { hostOnline: true, unreachable: false, aiStopped: true } });
  expect(buttonWithText("AI stopped")).toBeTruthy();
  act(() => buttonWithText("AI stopped")?.click());
  await flush();
  expect(resume).not.toHaveBeenCalled();
  act(() => confirmButton("Resume AI")?.click());
  await flush();
  expect(resume).toHaveBeenCalledTimes(1);
  expect(setAiStopped).toHaveBeenCalledWith(false);
});

it("warns when the Host is offline and offers a retry", () => {
  render({ shell: { hostOnline: false, unreachable: false, aiStopped: false }, loaded: true });
  expect(element.textContent).toContain("Scheduling is offline");
  expect(element.textContent).not.toContain("AI active");
  expect(buttonWithText("bycoda offline")?.getAttribute("aria-disabled")).toBe("true");
  act(() => buttonWithText("Try again")?.click());
  expect(retry).toHaveBeenCalledTimes(1);
});

it("does not show the offline warning before the first snapshot is read", () => {
  render({ shell: { hostOnline: false, unreachable: false, aiStopped: false }, loaded: false });
  expect(element.textContent).not.toContain("Scheduling is offline");
});

it("shows the connection error with a retry when no Host is available", () => {
  render({
    machineId: "",
    client: null,
    problem: "Connect a computer running bycoda for Social Media.",
  });
  expect(element.textContent).toContain("Connect a computer running bycoda for Social Media.");
  act(() => buttonWithText("Try again")?.click());
  expect(retry).toHaveBeenCalledTimes(1);
});

it("blocks the AI status and says why when no Host client exists", () => {
  render({ machineId: "", client: null });
  const status = buttonWithText("AI active");
  expect(status?.getAttribute("aria-disabled")).toBe("true");
  expect(status?.getAttribute("aria-description")).toBe("Connect a computer running bycoda first.");
});

it("hands the app header the rail state and the close action", () => {
  const onClose = vi.fn();
  headerSpy.mockClear();
  render({}, { onClose, besideRail: true, compactRail: true });
  const props = headerSpy.mock.lastCall?.[0];
  expect(props?.besideRail).toBe(true);
  expect(props?.compactRail).toBe(true);
  expect(props?.onClose).toBe(onClose);
  expect(element.querySelector("[data-header]")?.textContent).toContain("Social Media");
});

it("opens the quick-jump dialog from Search and Cmd/Ctrl+K, filters items, and navigates to screens and actions", async () => {
  const sectionSnapshot = vi.fn(async ({ section }: { section: string }) => {
    if (section === "accounts") {
      return {
        cursor: "c1",
        unchanged: false,
        snapshot: {
          accounts: [
            {
              id: "acc-1",
              platform: "x",
              platformId: "x-1",
              name: "Brand X",
              accountType: "member",
              scopes: [],
              accessApproved: true,
              connected: false,
              paused: false,
              executorId: "m1",
              grants: {},
              createdAt: 1,
            },
          ],
          capabilities: {},
        },
      };
    }
    return {
      cursor: "c2",
      unchanged: false,
      snapshot: {
        campaigns: [
          {
            id: "camp-1",
            name: "Spring Launch",
            projectIds: [],
            variants: [],
            revision: 1,
            paused: false,
            createdAt: 1,
          },
        ],
      },
    };
  });
  const request = vi.fn(async (action: string) => {
    if (action === "inbox.unified")
      return { items: [{ threadId: "t1" }, { threadId: "t2" }], unreadable: [] };
    return { items: [] };
  });
  render({
    client: { ai: { stop, resume }, sectionSnapshot, request } as unknown as Workspace["client"],
  });
  await flush();

  // Shell badges render unread inbox count and accounts needing attention.
  const inboxTab = navButtons().find((button) => button.dataset.tabValue === "inbox");
  const accountsTab = navButtons().find((button) => button.dataset.tabValue === "accounts");
  expect(inboxTab?.textContent).toContain("2");
  expect(accountsTab?.textContent).toContain("1");

  // Open via the Search trigger in the shell bar and navigate to New post.
  const trigger = element.querySelector<HTMLButtonElement>("[data-social-search-trigger]");
  expect(trigger).toBeTruthy();
  act(() => trigger?.click());
  await flush();

  const dialog = document.querySelector("[data-social-command-dialog]");
  expect(dialog).toBeTruthy();
  expect(dialog?.textContent).toContain("Brand X");
  expect(dialog?.textContent).toContain("Spring Launch");

  const newPostRow = [...dialog!.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("New post"),
  );
  expect(newPostRow).toBeTruthy();
  act(() => newPostRow?.click());
  await flush();

  expect(document.querySelector("[data-social-command-dialog]")).toBeNull();
  expect(panel("content")?.hidden).toBe(false);
  expect(element.querySelector('[data-screen="content"]')?.getAttribute("data-target")).toBe(
    JSON.stringify({ openNew: true }),
  );

  // Open via Cmd/Ctrl+K and jump to Analytics.
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
  });
  await flush();
  const reopened = document.querySelector("[data-social-command-dialog]");
  expect(reopened).toBeTruthy();
  const analyticsRow = [...reopened!.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("View Analytics"),
  );
  expect(analyticsRow).toBeTruthy();
  act(() => analyticsRow?.click());
  await flush();
  expect(panel("analytics")?.hidden).toBe(false);
});

it("refreshes navigation badges periodically in the foreground and stops timers cleanly on unmount", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);

  let unreadCount = 1;
  let connected = true;
  const sectionSnapshot = vi.fn(async ({ section }: { section: string }) => {
    if (section !== "accounts") return { cursor: "c0", unchanged: false, snapshot: {} };
    return {
      cursor: "c1",
      unchanged: false,
      snapshot: {
        accounts: [
          {
            id: "acc-1",
            platform: "x",
            platformId: "x-1",
            name: "Brand X",
            accountType: "member",
            scopes: [],
            accessApproved: true,
            connected,
            paused: false,
            executorId: "m1",
            grants: {},
            createdAt: 1,
          },
        ],
        capabilities: {},
      },
    };
  });
  const request = vi.fn(async (action: string) => {
    if (action === "inbox.unified") {
      return {
        items: Array.from({ length: unreadCount }, (_, index) => ({ threadId: `t-${index}` })),
        unreadable: [],
      };
    }
    return { items: [] };
  });
  const pollingClient = {
    ai: { stop, resume },
    sectionSnapshot,
    request,
  } as unknown as Workspace["client"];

  render({ client: pollingClient });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  const inboxTab = () => navButtons().find((button) => button.dataset.tabValue === "inbox");
  const accountsTab = () => navButtons().find((button) => button.dataset.tabValue === "accounts");
  expect(inboxTab()?.textContent).toContain("1");
  expect(accountsTab()?.textContent).not.toContain("1");
  expect(sectionSnapshot).toHaveBeenCalledTimes(1);

  // Foreground poll refreshes live badge counts every 30s.
  unreadCount = 3;
  connected = false;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(sectionSnapshot).toHaveBeenCalledTimes(2);
  expect(inboxTab()?.textContent).toContain("3");
  expect(accountsTab()?.textContent).toContain("1");

  // Going offline stops polling immediately.
  render({
    client: pollingClient,
    shell: { hostOnline: false, unreachable: false, aiStopped: false },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(sectionSnapshot).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);

  // Coming back online resumes polling, and unmounting leaves no leaked timers.
  render({
    client: pollingClient,
    shell: { hostOnline: true, unreachable: false, aiStopped: false },
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(sectionSnapshot).toHaveBeenCalledTimes(3);

  act(() => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(sectionSnapshot).toHaveBeenCalledTimes(3);
});
