// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../../connections/model/protocol";
import { useSocialWorkspace } from "./useSocialWorkspace";
import { withQueryClient } from "../../../../../tests/browser/support/queryTest";
import type { SocialScreenProps } from "./screens";
import {
  SocialShell as RawSocialShell,
  type SocialHeaderProps,
  type SocialShellProps,
} from "./SocialShell";
import { getComposerDraft, setComposerDraft } from "../../../sessions/public/draftCache";
import { remoteProjectFor } from "../../../connections/public/remoteProjects";
import { requestSocialScreen, type SocialNotificationScreen } from "../../model/socialNavigation";

// The screens and the app header are stubbed: this test covers the shell.
// Keep the real platform constants (IS_WIN and friends) that the settings chain reads at load.
vi.mock("../../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/tauri/platform")>()),
  IS_MAC: true,
}));
vi.mock("../../../sessions/public/SessionDiscussionPanel", () => ({
  SessionDiscussionPanel: ({ onOpen, notice }: { onOpen(): Promise<string>; notice?: ReactNode }) =>
    createElement(
      "div",
      { "data-chat": "" },
      notice,
      createElement(
        "button",
        {
          onClick: () => {
            void onOpen();
          },
        },
        "Open session fixture",
      ),
    ),
}));
vi.mock("./SocialChatLiveView", () => ({ SocialChatLiveView: () => null }));
vi.mock("./useSocialWorkspace", () => ({ useSocialWorkspace: vi.fn() }));
vi.mock("../../model/socialClient", () => ({ socialClient: vi.fn(() => ({})) }));
vi.mock("../overview/OverviewScreen", async () => {
  const { useSocialSetup } = await import("./SocialSetup");
  return {
    OverviewScreen: (props: SocialScreenProps) =>
      createElement(
        "div",
        {
          "data-screen": "overview",
          "data-target": props.target ? JSON.stringify(props.target) : "",
        },
        useSocialSetup(props),
        createElement(
          "button",
          { onClick: () => props.openChat?.("Plan this week") },
          "Plan with AI",
        ),
      ),
  };
});
vi.mock("../posts/PostsScreen", () => ({
  PostsScreen: ({ target, thisComputer }: SocialScreenProps) =>
    createElement(
      "div",
      { "data-screen": "posts", "data-target": target ? JSON.stringify(target) : "" },
      thisComputer?.open
        ? createElement(
            "button",
            { onClick: () => thisComputer.open!("accounts", { connect: true }) },
            "Connect streaming account",
          )
        : null,
    ),
}));
vi.mock("../live/LiveScreen", () => ({
  LiveScreen: () => createElement("div", { "data-screen": "live" }),
}));
vi.mock("../audience/AudienceScreen", () => ({
  AudienceScreen: ({ target }: { target?: unknown }) =>
    createElement("div", {
      "data-screen": "people",
      "data-target": target ? JSON.stringify(target) : "",
    }),
}));
vi.mock("../rules/RulesScreen", () => ({
  RulesScreen: ({ target, onNavigate }: SocialScreenProps) =>
    createElement(
      "div",
      { "data-screen": "rules", "data-target": target ? JSON.stringify(target) : "" },
      createElement(
        "button",
        { onClick: () => onNavigate("posts", { draft: { projectIds: ["shop", "brand"] } }) },
        "Edit repeating post",
      ),
    ),
}));
vi.mock("../inbox/InboxScreen", () => ({
  InboxScreen: ({ target, onNavigate }: SocialScreenProps) =>
    createElement(
      "div",
      { "data-screen": "inbox", "data-target": target ? JSON.stringify(target) : "" },
      createElement(
        "button",
        { onClick: () => onNavigate("overview", { jobId: "j1", projectId: "shop" }) },
        "Failed reply",
      ),
    ),
}));
vi.mock("../accounts/AccountsScreen", () => ({
  AccountsScreen: ({ target }: { target?: unknown }) =>
    createElement("div", {
      "data-screen": "accounts",
      "data-target": target ? JSON.stringify(target) : "",
    }),
}));
const SocialShell = withQueryClient(RawSocialShell);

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
const setSending = vi.fn(async () => {});
const retry = vi.fn();

type Workspace = ReturnType<typeof useSocialWorkspace>;

function workspace(patch: Partial<Workspace> = {}): Workspace {
  const shell = { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true };
  return {
    machines,
    machineId: "m1",
    projects: [],
    projectId: undefined,
    client: client as unknown as Workspace["client"],
    shell,
    loaded: true,
    checking: false,
    problem: "",
    selectWorkspace,
    selectHost,
    setAiStopped,
    setSending,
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

const statusButton = () => element.querySelector<HTMLButtonElement>("[data-social-status]");
const switchNamed = (name: string) =>
  document.querySelector<HTMLElement>(`[role="switch"][aria-label="${name}"]`);

function panel(screen: string): HTMLElement | null {
  return element.querySelector(`[data-screen="${screen}"]`)?.parentElement ?? null;
}

/** The target a section holds. The computer on screen comes first, then the ones left before. */
function shownTarget(screen: string, computer = 0): unknown {
  const node = element.querySelectorAll(`[data-screen="${screen}"]`)[computer];
  const text = node!.getAttribute("data-target");
  return text ? JSON.parse(text) : undefined;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  stop.mockClear();
  resume.mockClear();
  selectWorkspace.mockClear();
  selectHost.mockClear();
  setAiStopped.mockClear();
  setSending.mockClear();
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
  act(() => requestSocialScreen("posts", { campaignId: "c1", at: 5 }, "m1"));
  expect(selectWorkspace).toHaveBeenCalledWith({ machineId: "m1" });
  expect(panel("posts")?.hidden).toBe(false);
});

it("opens a post from a notification that names no computer in all projects too", () => {
  render({ projectId: "brand" });
  act(() => requestSocialScreen("posts", { campaignId: "c1", at: 5 }));
  expect(selectWorkspace).toHaveBeenCalledExactlyOnceWith({ machineId: "m1" });
  expect(shownTarget("posts")).toEqual({ campaignId: "c1", at: 5 });
});

const TARGETS = [
  ["overview", { view: "activity", jobId: "j1" }],
  ["posts", { campaignId: "c1" }],
  ["inbox", { threadId: "t1" }],
  ["people", { listId: "l1" }],
  ["rules", { ruleId: "r1" }],
  ["accounts", { accountId: "a1" }],
] as const;
/** Every screen follows the same rule, also the ones no notification opens yet. */
const openTarget = (screen: (typeof TARGETS)[number][0], target: unknown, machineId: string) =>
  requestSocialScreen(screen as SocialNotificationScreen, target, machineId);

it.each(TARGETS)("drops the target of %s when the project changes", (screen, target) => {
  render({ projectId: "brand" });
  act(() => openTarget(screen, target, "m1"));
  expect(shownTarget(screen)).toEqual(target);
  // Any other change of the workspace keeps it.
  render({ projectId: "brand", loaded: false });
  expect(shownTarget(screen)).toEqual(target);
  render({ projectId: "shop" });
  expect(panel(screen)?.hidden).toBe(false);
  expect(shownTarget(screen)).toBeUndefined();
  render({ projectId: "brand" });
  expect(shownTarget(screen)).toBeUndefined();
});

it.each(TARGETS)("drops the target of %s when the computer changes", (screen, target) => {
  render();
  act(() => openTarget(screen, target, "m1"));
  render({ machineId: "m2" });
  render({ machineId: "m1" });
  expect(panel(screen)?.hidden).toBe(false);
  expect(shownTarget(screen)).toBeUndefined();
});

it.each(TARGETS)("keeps the target of %s when its own link changed the scope", (screen, target) => {
  render({ projectId: "brand" });
  act(() => {
    vi.mocked(useSocialWorkspace).mockReturnValue(workspace({ projectId: "shop" }));
    openTarget(screen, target, "m1");
  });
  expect(shownTarget(screen)).toEqual(target);
  act(() => {
    vi.mocked(useSocialWorkspace).mockReturnValue(workspace({ machineId: "m2" }));
    openTarget(screen, target, "m2");
  });
  expect(shownTarget(screen)).toEqual(target);
  expect(shownTarget(screen, 1)).toBeUndefined();
});

it("shows the project of a link's item first, unless the item is already in view", () => {
  render({ projectId: "news" });
  act(() => navButtons()[2]?.click());
  act(() => buttonWithText("Failed reply")!.click());
  expect(selectWorkspace).toHaveBeenLastCalledWith({ machineId: "m1", projectId: "shop" });
  act(() => navButtons()[4]?.click());
  act(() => buttonWithText("Edit repeating post")!.click());
  expect(selectWorkspace).toHaveBeenCalledTimes(2);
  expect(selectWorkspace).toHaveBeenLastCalledWith({ machineId: "m1", projectId: "shop" });
  selectWorkspace.mockClear();
  // The second project of the post is on screen, or no project narrows the lists.
  for (const projectId of ["brand", undefined]) {
    render({ projectId });
    act(() => buttonWithText("Edit repeating post")!.click());
  }
  expect(selectWorkspace).not.toHaveBeenCalled();
});

it("shows the sections in order", () => {
  render();
  expect(navButtons().map((button) => button.textContent?.trim())).toEqual([
    "Overview",
    "Posts",
    "Inbox",
    "People",
    "Rules",
    "Accounts",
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
  const row = element.querySelector(".social-shell-nav-actions");
  expect(row?.textContent).toContain("Demo project");
  expect(row?.textContent).not.toContain("This computer");
});

it("keeps every control when the app's tool tabs own the header row", () => {
  // The app renders its own tabs in the header and drops what the feature passes there.
  render(
    { projects: [{ id: "brand", name: "Demo project", cwd: "/work/brand" }], projectId: "brand" },
    {
      header: () => createElement("header"),
      onOpenSession: vi.fn(async () => "s"),
      onSessionMount: vi.fn(),
    },
  );
  expect(element.textContent).toContain("Demo project");
  expect(statusButton()?.textContent).toContain("Running");
  expect(element.querySelector("[data-social-search-trigger]")).toBeTruthy();
  expect(buttonWithText("Ask AI")).toBeTruthy();
});

it("asks which project the chat is for when Social was opened from no folder of this computer", async () => {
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
      projects: [{ id: "brand", name: "Demo project", cwd: "/work/brand" }],
    },
    { cwd: "remote://other-host/project", onOpenSession: open, onSessionMount: vi.fn() },
  );
  await act(async () => buttonWithText("Ask AI")!.click());
  expect(buttonWithText("Open session fixture")).toBeUndefined();
  const choice = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes("Demo project"),
  );
  await act(async () => choice!.click());
  await act(async () => buttonWithText("Open session fixture")!.click());
  expect(open.mock.calls[0]?.[0]).toMatchObject({ cwd: "/work/brand" });
  // The chat's project does not narrow the lists.
  expect(selectWorkspace).not.toHaveBeenCalled();
});

it("hands a screen's prompt to the chat unsent, and never replaces a message being written", async () => {
  setComposerDraft("empty-chat", "");
  setComposerDraft("busy-chat", "Half a thought");
  const open = vi.fn(async () => "empty-chat");
  const local = {
    machineId: "local",
    machines: [
      {
        id: "local",
        name: "This computer (local sync)",
        endpoint: "http://127.0.0.1:5500",
        environmentId: "local-env",
      },
    ] as RemoteMachine[],
  };
  render(local, { onOpenSession: open, onSessionMount: vi.fn() });
  await act(async () => buttonWithText("Plan with AI")!.click());
  await act(async () => buttonWithText("Open session fixture")!.click());
  expect(getComposerDraft("empty-chat")).toBe("Plan this week");
  // Asking for the same thing again finds it ready; there is no other message to protect.
  await act(async () => buttonWithText("Plan with AI")!.click());
  await act(async () => buttonWithText("Open session fixture")!.click());
  expect(element.textContent).not.toContain("Suggested text");
  open.mockResolvedValue("busy-chat");
  await act(async () => buttonWithText("Plan with AI")!.click());
  await act(async () => buttonWithText("Open session fixture")!.click());
  expect(getComposerDraft("busy-chat")).toBe("Half a thought");
  // In a narrow window the chat covers the screens, so the notice belongs to the chat itself.
  expect(element.querySelector("[data-chat]")?.textContent).toContain(
    "Suggested text: Plan this week",
  );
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
  await act(async () => buttonWithText("Ask AI")!.click());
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
  expect(panel("overview")?.hidden).toBe(true);
  act(() => navButtons()[0]?.click());
  expect(panel("inbox")?.hidden).toBe(true);
  expect(panel("overview")?.hidden).toBe(false);
});

it("restores each computer's own section when the workspace changes back", () => {
  render();
  const audienceIndex = navButtons().findIndex((button) => button.textContent?.trim() === "People");
  expect(audienceIndex).toBeGreaterThan(0);
  act(() => navButtons()[audienceIndex]?.click());
  render({ machineId: "m2" });
  expect(navButtons()[0]?.getAttribute("aria-selected")).toBe("true");
  render({ machineId: "m1" });
  expect(navButtons()[audienceIndex]?.getAttribute("aria-selected")).toBe("true");
});

it("stops and resumes AI from the status control in one click, with no second question", async () => {
  render();
  act(() => statusButton()?.click());
  act(() => switchNamed("AI")?.click());
  await flush();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(setAiStopped).toHaveBeenCalledWith(true);
  render({ shell: { hostOnline: true, unreachable: false, aiStopped: true, sendingOn: true } });
  expect(statusButton()?.textContent).toContain("AI stopped");
  act(() => switchNamed("AI")?.click());
  await flush();
  expect(resume).toHaveBeenCalledTimes(1);
  expect(setAiStopped).toHaveBeenLastCalledWith(false);
});

it("names the worst state first and switches sending from the same control", async () => {
  render({ shell: { hostOnline: true, unreachable: false, aiStopped: true, sendingOn: false } });
  expect(statusButton()?.textContent).toContain("Sending off");
  act(() => statusButton()?.click());
  expect(switchNamed("All sending")?.getAttribute("aria-checked")).toBe("false");
  act(() => switchNamed("All sending")?.click());
  await flush();
  expect(setSending).toHaveBeenCalledExactlyOnceWith(true);
  setSending.mockRejectedValueOnce(new Error("refused"));
  act(() => switchNamed("All sending")?.click());
  await flush();
  expect(document.body.textContent).toContain("Sending could not be changed. Try again.");
});

it("stops sending at once while an AI change is still being saved, and the other way round", async () => {
  const running = { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: true };
  render({ shell: running });
  act(() => statusButton()?.click());
  let finishAi!: (value: { aiStopped: boolean }) => void;
  stop.mockImplementationOnce(() => new Promise((resolve) => (finishAi = resolve)));
  await act(async () => switchNamed("AI")?.click());
  await act(async () => switchNamed("All sending")?.click());
  expect(setSending).toHaveBeenCalledExactlyOnceWith(false);
  await act(async () => finishAi({ aiStopped: true }));

  setSending.mockImplementationOnce(() => new Promise(() => {}));
  await act(async () => switchNamed("All sending")?.click());
  await act(async () => switchNamed("AI")?.click());
  expect(stop).toHaveBeenCalledTimes(2);
});

it("says on the control itself that a stop failed after its panel was closed", async () => {
  render();
  act(() => statusButton()?.click());
  let refuse!: (cause: Error) => void;
  setSending.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
  await act(async () => switchNamed("All sending")?.click());
  act(() => statusButton()?.click());
  expect(switchNamed("All sending")).toBeNull();
  await act(async () => refuse(new Error("refused")));
  expect(statusButton()?.textContent).toContain("Not saved");
  act(() => statusButton()?.click());
  expect(document.body.textContent).toContain("Sending could not be changed. Try again.");
  // Read and closed: the control names the state again.
  act(() => statusButton()?.click());
  expect(statusButton()?.textContent).toContain("Running");
});

it("shows no switch position while the computer's facts are unknown", () => {
  render({ checking: true });
  expect(statusButton()?.textContent).toContain("Checking…");
  act(() => statusButton()?.click());
  expect(switchNamed("AI")).toBeNull();
  expect(switchNamed("All sending")).toBeNull();
});

it("opens and names this computer when Live needs an account, whichever computer is selected", () => {
  const here = {
    id: "local",
    name: "This computer (local sync)",
    endpoint: "http://127.0.0.1:5500",
    environmentId: "local-env",
  } as RemoteMachine;
  render({ machines: [...machines, here] });
  act(() => navButtons()[1]?.click());
  // Selecting the computer and opening the section on it is one step.
  selectHost.mockImplementationOnce((machineId: string) =>
    vi
      .mocked(useSocialWorkspace)
      .mockReturnValue(workspace({ machines: [...machines, here], machineId })),
  );
  act(() => buttonWithText("Connect streaming account")!.click());
  expect(selectHost).toHaveBeenCalledExactlyOnceWith("local");
  expect(panel("accounts")?.hidden).toBe(false);
  expect(element.querySelector('[data-screen="accounts"]')?.getAttribute("data-target")).toBe(
    JSON.stringify({ connect: true }),
  );
  expect(element.querySelector(".social-shell-nav-actions")?.textContent).toContain(
    "This computer, All projects",
  );
  render();
  expect(buttonWithText("Connect streaming account")).toBeUndefined();
});

it("marks a partial unread count and keeps the last counts when a read fails", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const account = { id: "a1", platform: "x", platformId: "1", name: "Brand", connected: true };
  const failing = new Set<string>();
  const read = async (name: string, value: unknown) => {
    if (failing.has(name)) throw new Error("offline");
    return value;
  };
  const pollingClient = {
    ai: { stop, resume },
    sectionSnapshot: () =>
      read("accounts", { snapshot: { accounts: [account], capabilities: {} } }),
    request: (action: string) =>
      action === "inbox.unified"
        ? read(action, {
            items: Array.from({ length: 100 }, (_, index) => ({ threadId: `t${index}` })),
            unreadable: [],
            next: "1|t99",
          })
        : read(action, { items: [{ accountId: "a1" }] }),
  } as unknown as Workspace["client"];
  const next = () => act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
  const tabNamed = (id: string) => navButtons().find((button) => button.dataset.tabValue === id);
  render({ client: pollingClient });
  await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
  expect(tabNamed("inbox")?.outerHTML).toContain("100+ unread");
  expect(tabNamed("accounts")?.outerHTML).toContain("1 needing attention");
  for (const name of ["inbox.unified", "accounts", "browser.needsHuman.list"]) {
    failing.clear();
    failing.add(name);
    await next();
    expect(tabNamed("inbox")?.outerHTML).toContain("100+ unread");
    expect(tabNamed("accounts")?.outerHTML).toContain("1 needing attention");
  }
});

it("shows the setup steps until they are done, and not again when sending is turned off later", () => {
  const off = { hostOnline: true, unreachable: false, aiStopped: false, sendingOn: false };
  render({ shell: off, setup: { hasAccount: false, aiModelChosen: false } });
  expect(element.textContent).toContain("Set up Social");
  // Nothing works without an account, so that step cannot be put away.
  expect(buttonWithText("Hide")).toBeUndefined();
  act(() => buttonWithText("Connect")?.click());
  expect(element.querySelector('[data-screen="accounts"]')?.getAttribute("data-target")).toBe(
    JSON.stringify({ connect: true }),
  );
  act(() => navButtons()[0]?.click());
  // An account that exists is signed in again instead of adding a second one.
  render({
    shell: off,
    setup: {
      hasAccount: false,
      aiModelChosen: false,
      signIn: { again: true, account: { id: "acc-1", name: "Brand X" } },
    },
  });
  expect(element.textContent).toContain("Reconnect Brand X");
  act(() => buttonWithText("Reconnect")?.click());
  expect(element.querySelector('[data-screen="accounts"]')?.getAttribute("data-target")).toBe(
    JSON.stringify({ accountId: "acc-1", accountSection: "connection" }),
  );
  act(() => navButtons()[0]?.click());
  render({
    shell: { ...off, sendingOn: true },
    setup: { hasAccount: true, aiModelChosen: true },
  });
  expect(element.textContent).not.toContain("Set up Social");
  render({ shell: off, setup: { hasAccount: true, aiModelChosen: true } });
  expect(element.textContent).not.toContain("Set up Social");
});

it("warns when the Host is offline and offers a retry", () => {
  render({ shell: { hostOnline: false, unreachable: false, aiStopped: false }, loaded: true });
  expect(element.textContent).toContain("Scheduling is offline");
  expect(statusButton()?.textContent).toContain("Offline");
  act(() => statusButton()?.click());
  expect(switchNamed("AI")?.hasAttribute("disabled")).toBe(true);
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

it("still opens Live before any computer running bycoda is found", () => {
  render({ machineId: "", client: null, problem: "No computer." });
  act(() => navButtons()[1]?.click());
  expect(element.querySelector('[data-screen="live"]')).toBeTruthy();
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
              connected: true,
              expiresAt: 1,
              paused: false,
              executorId: "m1",
              grants: {},
              createdAt: 1,
            },
            // Never connected: it is set aside and does not call for attention.
            {
              id: "acc-2",
              platform: "x",
              platformId: "",
              name: "Unfinished X",
              accountType: "member",
              scopes: [],
              accessApproved: false,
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
  expect(panel("posts")?.hidden).toBe(false);
  expect(element.querySelector('[data-screen="posts"]')?.getAttribute("data-target")).toBe(
    JSON.stringify({ openNew: true }),
  );

  // Open via Cmd/Ctrl+K and jump to a tab inside Posts.
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
  });
  await flush();
  const reopened = document.querySelector("[data-social-command-dialog]");
  expect(reopened).toBeTruthy();
  const resultsRow = [...reopened!.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Results"),
  );
  act(() => resultsRow?.click());
  await flush();
  expect(element.querySelector('[data-screen="posts"]')?.getAttribute("data-target")).toBe(
    JSON.stringify({ view: "results" }),
  );
});

it("says when the quick jump could not read accounts, retries, and follows the arrow keys", async () => {
  let offline = true;
  const sectionSnapshot = vi.fn(async () => {
    if (offline) throw new Error("unreachable");
    return { cursor: "c", unchanged: false, snapshot: { accounts: [], campaigns: [] } };
  });
  render({ client: { ai: { stop, resume }, sectionSnapshot } as unknown as Workspace["client"] });
  act(() => element.querySelector<HTMLButtonElement>("[data-social-search-trigger]")!.click());
  await flush();
  const dialog = document.querySelector("[data-social-command-dialog]")!;
  const missing = "Accounts and posts could not be read, so they may be missing here.";
  expect(dialog.textContent).toContain(missing);
  const input = dialog.querySelector("input")!;
  const activeRow = () => document.getElementById(input.getAttribute("aria-activedescendant")!);
  expect(activeRow()?.textContent).toBe("Overview");
  // Up from the first row wraps to the last one, and the field names it for a screen reader.
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  });
  expect(activeRow()?.textContent).toBe("Connect account");
  expect(activeRow()?.getAttribute("aria-selected")).toBe("true");
  offline = false;
  await act(async () =>
    [...dialog.querySelectorAll("button")]
      .find((button) => /try again|retry/i.test(button.textContent ?? ""))!
      .click(),
  );
  await flush();
  expect(dialog.textContent).not.toContain(missing);
});

it("refreshes navigation badges periodically in the foreground and stops timers cleanly on unmount", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);

  let unreadCount = 1;
  let expiresAt: number | undefined;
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
            connected: true,
            expiresAt,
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
  expiresAt = 1;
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
