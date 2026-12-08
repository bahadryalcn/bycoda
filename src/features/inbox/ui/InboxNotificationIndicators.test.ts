// @vitest-environment happy-dom
import { chooseSelect, selectTrigger } from "../../../shared/ui/Select.test-support";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { InboxView as RawInboxView } from "./InboxView";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";
const InboxView = withQueryClient(RawInboxView);
import { clearInboxCache, inboxItemKey, type InboxItem } from "../model/githubTasks";
import { isInboxEntryUnseen, seedInboxSeenIfNeeded } from "../model/inboxSeen";
import { saveInboxConnections, saveInboxSource } from "../model/inboxFilters";
import { updateNotificationPreferences } from "../../notifications/model/notificationPreferences";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { saveExperimentalFeature } from "../../settings/public/experimentalFeatures";

/** An Inbox list row by its item title; the title is in the row's accessible name and shared
 *  tooltip now, not a native title attribute. */
function inboxRow(scope: ParentNode, title: string): HTMLButtonElement | null {
  return scope.querySelector<HTMLButtonElement>(`button[aria-label*=": ${title}, "]`);
}

const { listInboxItems } = vi.hoisted(() => ({ listInboxItems: vi.fn() }));
vi.mock("../model/githubTasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/githubTasks")>()),
  listInboxItems,
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn().mockRejectedValue(new Error("No native bridge")),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    isFullscreen: async () => false,
  }),
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  clearInboxCache();
  resetRetainedState();
  vi.mocked(invoke).mockRejectedValue(new Error("No native bridge"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2030-01-15T12:00:00Z"));
  localStorage.clear();
  saveExperimentalFeature("inbox-gitlab", true);
  saveExperimentalFeature("inbox-linear", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("filters the cached Inbox locally and reuses fresh data when reopened", async () => {
  saveInboxConnections({ github: true, gitlab: false, linear: false, azuredevops: false });
  saveInboxSource("github");
  const base: InboxItem = {
    provider: "github",
    kind: "issue",
    repo: "acme/app",
    number: 1,
    title: "Alpha issue",
    url: "https://github.com/acme/app/issues/1",
    state: "open",
    updatedAt: "2030-01-15T11:59:00Z",
    labels: [],
    assignees: [],
    draft: false,
    projectPath: "/tmp/app",
  };
  const actual =
    await vi.importActual<typeof import("../model/githubTasks")>("../model/githubTasks");
  listInboxItems.mockImplementation(actual.listInboxItems);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "git_github_status") return { connected: true };
    if (command === "git_github_repositories") return ["acme/app"];
    if (command === "git_github_work_items")
      return (args as { kind: string }).kind === "issue"
        ? [base, { ...base, number: 2, title: "Beta issue" }]
        : [];
    if (String(command).endsWith("_status")) return { connected: false };
    throw new Error("No native bridge");
  });
  const providerReads = () =>
    vi.mocked(invoke).mock.calls.filter(([command]) => command === "git_github_work_items");
  const render = () =>
    act(async () =>
      root.render(
        createElement(InboxView, {
          cwd: "/tmp/app",
          recents: [],
          onAsk: async () => "",
          onAskRestart: async () => "",
          onAskMount: () => {},
          onOpenIntegrations: () => {},
        }),
      ),
    );
  await render();
  expect(inboxRow(container, "Beta issue")).not.toBeNull();
  const reads = listInboxItems.mock.calls.length;
  const nativeReads = providerReads().length;
  expect(nativeReads).toBeGreaterThan(0);
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Filter loaded items"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Alpha");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(inboxRow(container, "Alpha issue")).not.toBeNull();
  expect(inboxRow(container, "Beta issue")).toBeNull();
  expect(listInboxItems.mock.calls).toHaveLength(reads);
  expect(providerReads()).toHaveLength(nativeReads);
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  // Mount rechecks the shared cache's real age; its fresh result avoids native
  // provider work even though the query facade is called again.
  expect(providerReads()).toHaveLength(nativeReads);
  expect(
    container.querySelector<HTMLInputElement>('input[aria-label="Filter loaded items"]')?.value,
  ).toBe("Alpha");
  expect(inboxRow(container, "Alpha issue")).not.toBeNull();
  expect(inboxRow(container, "Beta issue")).toBeNull();
});

it("keeps cached rows visible with a provider failure and clears the warning after retry", async () => {
  saveInboxConnections({ github: true, gitlab: false, linear: false, azuredevops: false });
  saveInboxSource("github");
  const actual =
    await vi.importActual<typeof import("../model/githubTasks")>("../model/githubTasks");
  listInboxItems.mockImplementation(actual.listInboxItems);
  let failed = false;
  const item: InboxItem = {
    provider: "github",
    kind: "issue",
    repo: "acme/app",
    number: 1,
    title: "Retained issue",
    url: "https://github.com/acme/app/issues/1",
    state: "open",
    updatedAt: "2030-01-15T11:59:00Z",
    labels: [],
    assignees: [],
    draft: false,
    projectPath: "/tmp/app",
  };
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "git_github_status") return { connected: true };
    if (command === "git_github_repositories") return ["acme/app"];
    if (command === "git_github_work_items") {
      if (failed) throw new Error("GitHub unavailable");
      return (args as { kind: string }).kind === "issue" ? [item] : [];
    }
    if (String(command).endsWith("_status")) return { connected: false };
    throw new Error("No native bridge");
  });
  await act(async () =>
    root.render(
      createElement(InboxView, {
        cwd: "/tmp/app",
        recents: [],
        onAsk: async () => "",
        onAskRestart: async () => "",
        onAskMount: () => {},
        onOpenIntegrations: () => {},
      }),
    ),
  );
  const refresh = () => container.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!;
  expect(container.textContent).toContain("Retained issue");
  failed = true;
  await act(async () => refresh().click());
  expect(container.textContent).toContain("Retained issue");
  const alert = container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Could not load.");
  expect(alert.querySelector("details")).toBeNull();
  expect(alert.textContent).not.toContain("GitHub unavailable");
  const detailsButton = [...alert.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Details"),
  )!;
  await act(async () => detailsButton.click());
  expect(document.querySelector("pre")?.textContent).toContain("GitHub unavailable");
  await act(async () => detailsButton.click());
  failed = false;
  await act(async () => refresh().click());
  expect(
    [...container.querySelectorAll('[role="alert"]')].some((alert) =>
      alert.textContent?.includes("GitHub unavailable"),
    ),
  ).toBe(false);
  expect(container.textContent).toContain("Retained issue");
});

it.each(["single", "all"])(
  "reports a failed %s read write in Inbox and clears the error after retry",
  async (mode) => {
    const item: InboxItem = {
      provider: "github",
      kind: "issue",
      repo: "acme/app",
      number: 42,
      title: "Unread issue",
      url: "https://github.com/acme/app/issues/42",
      state: "open",
      updatedAt: "2030-01-15T11:59:00Z",
      labels: [],
      assignees: [],
      draft: false,
      projectPath: "/tmp/app",
    };
    const entry = { key: inboxItemKey(item), updatedAt: item.updatedAt };
    seedInboxSeenIfNeeded([{ ...entry, updatedAt: "2030-01-14T12:00:00Z" }]);
    saveInboxConnections({
      github: true,
      gitlab: false,
      linear: false,
      azuredevops: false,
    });
    saveInboxSource("github");
    listInboxItems.mockResolvedValue({ items: [item], errors: {} });
    await act(async () =>
      root.render(
        createElement(InboxView, {
          cwd: "/tmp/app",
          recents: [],
          onAsk: async () => "",
          onAskRestart: async () => "",
          onAskMount: () => {},
          onOpenIntegrations: () => {},
        }),
      ),
    );
    const markAll = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Mark loaded GitHub items as read"]',
    )!;
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Storage full");
    });
    const unread = inboxRow(container, "Unread issue")!;
    act(() => (mode === "all" ? markAll : unread).click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      mode === "all" ? "Some read status updates may have saved" : "Could not save read status",
    );
    expect(isInboxEntryUnseen(entry)).toBe(true);
    expect(markAll.getAttribute("aria-disabled")).toBeNull();
    write.mockRestore();
    act(() =>
      (mode === "all"
        ? markAll
        : container.querySelector<HTMLButtonElement>("[data-inbox-read-retry]")!
      ).click(),
    );
    expect(isInboxEntryUnseen(entry)).toBe(false);
    expect(markAll.getAttribute("aria-disabled")).toBe("true");
    // The detail panel can independently report an unavailable native bridge.
    // Retrying read status clears its own error without suppressing other errors.
    expect(
      Array.from(container.querySelectorAll('[role="alert"]')).some((alert) =>
        alert.textContent?.includes("Could not save read status"),
      ),
    ).toBe(false);
  },
);

it.each([
  ["github", "issue", "issues", "https://github.com/acme/app/issues/42", "local:/tmp/app"],
  ["github", "pr", "pullRequests", "https://github.com/acme/app/pull/42", "local:/tmp/app"],
  [
    "gitlab",
    "issue",
    "issues",
    "https://gitlab.example.com/acme/app/-/issues/42",
    "local:/tmp/app",
  ],
  [
    "gitlab",
    "pr",
    "pullRequests",
    "https://gitlab.example.com/acme/app/-/merge_requests/42",
    "local:/tmp/app",
  ],
  ["linear", "linear", "issues", "https://linear.app/acme/issue/ENG-42", "linear:project:roadmap"],
] as const)(
  "keeps the %s %s visibly unread until opened even with its category off or project muted",
  async (provider, kind, category, url, projectId) => {
    const item: InboxItem = {
      provider,
      kind,
      url,
      repo: "acme/app",
      number: 42,
      title: "Notification indicator regression",
      state: "open",
      updatedAt: "2030-01-15T11:59:00Z",
      labels: [],
      assignees: [],
      draft: false,
      projectPath: "/tmp/app",
      ...(provider === "linear"
        ? {
            id: "linear-42",
            identifier: "ENG-42",
            projectId: "roadmap",
            teamId: "engineering",
          }
        : {}),
    };
    const entry = { key: inboxItemKey(item), updatedAt: item.updatedAt };
    seedInboxSeenIfNeeded([{ ...entry, updatedAt: "2030-01-14T12:00:00Z" }]);
    saveInboxConnections({
      github: true,
      gitlab: true,
      linear: true,
      azuredevops: true,
    });
    saveInboxSource(provider);
    listInboxItems.mockResolvedValue({ items: [item], errors: {} });
    updateNotificationPreferences([projectId], { disabled: [category] });
    const mount = () =>
      act(async () =>
        root.render(
          createElement(InboxView, {
            cwd: "/tmp/app",
            recents: [],
            onAsk: async () => "",
            onAskRestart: async () => "",
            onAskMount: () => {},
            onOpenIntegrations: () => {},
          }),
        ),
      );
    await mount();
    if (provider === "github" && kind === "pr") {
      await chooseSelect(selectTrigger(container, "GitHub"), "Pull requests");
    }
    let card = inboxRow(container, "Notification indicator regression")!;
    expect(card).not.toBeNull();
    expect(card.getAttribute("aria-label")).toContain(", Unread");

    expect(card.querySelector("[data-inbox-unread]")).not.toBeNull();
    expect(isInboxEntryUnseen(entry)).toBe(true);

    act(() =>
      updateNotificationPreferences([projectId], {
        disabled: [],
        mutedUntil: Date.now() + 1000,
      }),
    );
    expect(card.getAttribute("aria-label")).toContain(", Unread");
    // Closing and reopening Inbox while muted must not hide or consume unread state.
    act(() => root.render(null));
    await mount();
    card = inboxRow(container, "Notification indicator regression")!;
    expect(card.getAttribute("aria-label")).toContain(", Unread");
    expect(isInboxEntryUnseen(entry)).toBe(true);
    act(() => card.click());
    expect(isInboxEntryUnseen(entry)).toBe(false);
    expect(card.getAttribute("aria-label")).not.toContain(", Unread");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(card.getAttribute("aria-label")).not.toContain(", Unread");
    expect(isInboxEntryUnseen(entry)).toBe(false);
  },
);
