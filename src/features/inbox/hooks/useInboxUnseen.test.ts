// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxItem } from "../model/githubTasks";
import { inboxItemKey } from "../model/githubTasks";
import {
  inboxSeenIsSeeded,
  isInboxEntryUnseen,
  markInboxItemSeen,
  seedInboxSeenIfNeeded,
  subscribeInboxSeen,
} from "../model/inboxSeen";
import { updateNotificationPreferences } from "../../notifications/model/notificationPreferences";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { markLinkedSessionUpdateSeen } from "../model/linkedSessionSeen";
import { clearPendingInboxSelfActivity, recordInboxSelfActivity } from "../model/inboxSelfActivity";
import { HIDDEN_POLL_MS, POLL_MS, useInboxActivity, type InboxActivity } from "./useInboxUnseen";

it("shares storage listener and notifies subscribers of another window's seen update", () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  const first = vi.fn(),
    second = vi.fn();
  const offFirst = subscribeInboxSeen(first),
    offSecond = subscribeInboxSeen(second);
  expect(add.mock.calls.filter(([type]) => type === "storage")).toHaveLength(1);
  window.dispatchEvent(new StorageEvent("storage", { key: "bycoda.inboxSeen", newValue: "{}" }));
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledOnce();
  offFirst();
  offSecond();
  expect(remove.mock.calls.filter(([type]) => type === "storage")).toHaveLength(1);
  add.mockRestore();
  remove.mockRestore();
});

const { githubWorkItem, listInboxItems, playCue, hostFeatureRequest } = vi.hoisted(() => ({
  githubWorkItem: vi.fn(),
  listInboxItems: vi.fn(),
  playCue: vi.fn(),
  hostFeatureRequest: vi.fn(),
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest,
  featureHost: vi.fn(),
}));
vi.mock("../model/githubTasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/githubTasks")>()),
  githubWorkItem,
  listInboxItems,
}));
vi.mock("../../settings/model/sounds", () => ({ playCue }));

const remote: InboxItem = {
  provider: "github",
  kind: "pr",
  repo: "acme/app",
  number: 42,
  title: "Update sidebar activity",
  url: "https://github.com/acme/app/pull/42",
  state: "open",
  updatedAt: "2026-09-13T12:00:00Z",
  labels: [],
  assignees: [],
  draft: false,
  projectPath: "/tmp/app",
};
const session: SessionSummary = {
  id: "linked-session",
  cwd: "/tmp/app",
  harness: "codex",
  model: "gpt-5",
  runtimeMode: "supervised",
  title: "codex · Update sidebar activity",
  createdAt: Date.parse("2026-09-13T10:00:00Z"),
  updatedAt: Date.parse("2026-09-13T10:00:00Z"),
  linkedWorkItem: {
    kind: "pr",
    repo: "acme/app",
    number: 42,
    url: remote.url,
  },
};

let root: Root;
let container: HTMLDivElement;
let activity: InboxActivity;
const recents = [];
const sessions = [session];

function Harness() {
  activity = useInboxActivity(recents, "/tmp/app", sessions);
  return null;
}

async function mount() {
  await act(async () => {
    root.render(createElement(Harness));
  });
}

it("waits for a complete initial snapshot before seeding recovered older items as seen", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-14T12:00:00Z"));
  const older = { ...remote, number: 41, updatedAt: "2026-09-12T12:00:00Z" };
  listInboxItems
    .mockResolvedValueOnce({ items: [remote], errors: { github: "Partial read" } })
    .mockResolvedValue({ items: [remote, older], errors: {} });
  await mount();
  expect(inboxSeenIsSeeded()).toBe(false);
  expect(activity.unseen).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(POLL_MS));
  expect(inboxSeenIsSeeded()).toBe(true);
  expect(isInboxEntryUnseen({ key: inboxItemKey(older), updatedAt: older.updatedAt })).toBe(false);
  expect(activity.unseen).toBe(false);
  expect(playCue).not.toHaveBeenCalled();
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  listInboxItems.mockReset();
  githubWorkItem.mockReset();
  hostFeatureRequest.mockReset().mockRejectedValue(new Error("No Host in this test"));
  playCue.mockReset();
  clearPendingInboxSelfActivity();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  clearPendingInboxSelfActivity();
});

describe("Inbox activity polling", () => {
  it("retains activity identities on an unchanged poll", async () => {
    vi.useFakeTimers();
    listInboxItems.mockImplementation(async () => ({ items: [{ ...remote }], errors: {} }));
    await mount();
    const previous = activity;
    await act(async () => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(listInboxItems).toHaveBeenCalledTimes(2);
    expect(activity).toBe(previous);
    expect(activity.linkedSessionUpdates).toBe(previous.linkedSessionUpdates);
    expect(activity.linkedSessionUpdateIds).toBe(previous.linkedSessionUpdateIds);
  });
  it("keeps one poll timer when recents and linked sessions change identity (#1184)", async () => {
    vi.useFakeTimers();
    listInboxItems.mockResolvedValue({ items: [remote], errors: {} });
    function PropsHarness(props: { sessions: SessionSummary[] }) {
      // A new recents array on every render, as an app-level recents update produces.
      activity = useInboxActivity([], "/tmp/app", props.sessions);
      return null;
    }
    const render = (sessions: SessionSummary[]) =>
      act(async () => {
        root.render(createElement(PropsHarness, { sessions }));
      });

    await render([session]);
    expect(listInboxItems).toHaveBeenCalledTimes(1);
    await render([{ ...session }]);
    await render([{ ...session, id: "other-session" }]);
    expect(listInboxItems).toHaveBeenCalledTimes(1);

    await act(async () => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(listInboxItems).toHaveBeenCalledTimes(2);
  });
  it("updates Inbox and linked-session indicators on category changes without consuming unread activity", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-14T12:00:00Z"));
    const entry = { key: inboxItemKey(remote), updatedAt: remote.updatedAt };
    seedInboxSeenIfNeeded([{ ...entry, updatedAt: "2026-09-12T12:00:00Z" }]);
    listInboxItems.mockResolvedValue({ items: [remote], errors: {} });
    await mount();
    expect(activity.unseen).toBe(true);
    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(true);

    act(() =>
      updateNotificationPreferences(["local:/tmp/app"], {
        disabled: ["pullRequests"],
      }),
    );
    expect(activity.unseen).toBe(false);
    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(false);
    expect(activity.linkedSessionUpdates.has(session.id)).toBe(true);
    expect(isInboxEntryUnseen(entry)).toBe(true);

    act(() =>
      updateNotificationPreferences(["local:/tmp/app"], {
        disabled: [],
        mutedUntil: Date.now() + 1000,
      }),
    );
    expect(activity.unseen).toBe(false);
    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(activity.unseen).toBe(true);
    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(true);
    expect(isInboxEntryUnseen(entry)).toBe(true);
  });

  it("updates the dot immediately on mute, resume, and mute expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-14T12:00:00Z"));
    const entry = { key: inboxItemKey(remote), updatedAt: remote.updatedAt };
    seedInboxSeenIfNeeded([{ ...entry, updatedAt: "2026-09-12T12:00:00Z" }]);
    listInboxItems.mockResolvedValue({ items: [remote], errors: {} });
    await mount();
    expect(activity.unseen).toBe(true);

    act(() =>
      updateNotificationPreferences(["local:/tmp/app"], {
        mutedUntil: null,
      }),
    );
    expect(activity.unseen).toBe(false);
    expect(isInboxEntryUnseen(entry)).toBe(true);
    act(() =>
      updateNotificationPreferences(["local:/tmp/app"], {
        mutedUntil: undefined,
      }),
    );
    expect(activity.unseen).toBe(true);
    act(() =>
      updateNotificationPreferences(["local:/tmp/app"], {
        mutedUntil: Date.now() + 1000,
      }),
    );
    expect(activity.unseen).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(activity.unseen).toBe(true);
    act(() => markInboxItemSeen(entry));
    expect(activity.unseen).toBe(false);
  });

  it("badges only unmuted projects while muted activity stays unread", async () => {
    // Keep the fixture's read markers inside the 90-day retention window.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-14T12:00:00Z"));
    const other: InboxItem = {
      ...remote,
      repo: "acme/other",
      url: "https://github.com/acme/other/pull/42",
      projectPath: "/tmp/other",
    };
    const mutedEntry = {
      key: inboxItemKey(remote),
      updatedAt: remote.updatedAt,
    };
    const otherEntry = { key: inboxItemKey(other), updatedAt: other.updatedAt };
    seedInboxSeenIfNeeded([
      { ...mutedEntry, updatedAt: "2026-09-12T12:00:00Z" },
      { ...otherEntry, updatedAt: "2026-09-12T12:00:00Z" },
    ]);
    updateNotificationPreferences(["local:/tmp/app"], {
      mutedUntil: null,
    });
    listInboxItems.mockResolvedValue({ items: [remote, other], errors: {} });
    await mount();

    expect(activity.unseen).toBe(true);
    act(() => markInboxItemSeen(otherEntry));
    expect(activity.unseen).toBe(false);
    expect(isInboxEntryUnseen(mutedEntry)).toBe(true);
    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(false);
    expect(activity.linkedSessionUpdates.has(session.id)).toBe(true);
  });

  it("reuses the Inbox list for linked-session updates", async () => {
    listInboxItems.mockResolvedValue({ items: [remote], errors: {} });
    await mount();

    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(true);
    expect(listInboxItems).toHaveBeenCalledTimes(1);
    expect(githubWorkItem).not.toHaveBeenCalled();
  });

  it("falls back to the Host's pull request snapshot only when the Inbox omits the item", async () => {
    listInboxItems.mockResolvedValue({ items: [], errors: {} });
    hostFeatureRequest.mockResolvedValue({
      snapshots: [
        {
          ref: { host: "github.com", repo: "acme/app", number: 42 },
          url: remote.url,
          title: remote.title,
          state: "open",
          isDraft: false,
          updatedAt: remote.updatedAt,
        },
      ],
    });
    await mount();

    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(true);
    expect(activity.linkedSessionUpdates.get(session.id)?.item).toMatchObject({
      kind: "pr",
      number: 42,
      updatedAt: remote.updatedAt,
    });
    expect(listInboxItems).toHaveBeenCalledTimes(1);
    expect(hostFeatureRequest).toHaveBeenCalledExactlyOnceWith(
      "/tmp/app",
      "pullRequests.service.v1",
      "pullRequests.snapshot",
      { refs: [{ host: "github.com", repo: "acme/app", number: 42 }] },
    );
    expect(githubWorkItem).not.toHaveBeenCalled();
  });

  it("leaves a linked pull request for the next poll when the Host cannot answer", async () => {
    listInboxItems.mockResolvedValue({ items: [], errors: {} });
    await mount();

    expect(hostFeatureRequest).toHaveBeenCalledTimes(1);
    expect(activity.linkedSessionUpdates.has(session.id)).toBe(false);
    expect(githubWorkItem).not.toHaveBeenCalled();
  });

  it("clears a linked-session update as soon as its remote snapshot is read", async () => {
    listInboxItems.mockResolvedValue({ items: [remote], errors: {} });
    await mount();
    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(true);

    act(() => {
      markLinkedSessionUpdateSeen(session.id, Date.parse(remote.updatedAt));
    });

    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(false);
  });

  it("acknowledges an app-authored revision without a cue or linked-session notification", async () => {
    let listed = { ...remote, updatedAt: "2026-09-13T11:00:00Z" };
    listInboxItems.mockImplementation(async () => ({
      items: [listed],
      errors: {},
    }));
    markLinkedSessionUpdateSeen(session.id, Date.parse(listed.updatedAt));
    await mount();
    expect(activity.unseen).toBe(false);
    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(false);

    listed = { ...listed, updatedAt: "2026-09-13T12:05:00Z" };
    await act(async () => {
      recordInboxSelfActivity({
        provider: "github",
        kind: "pr",
        repo: listed.repo,
        number: listed.number,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const entry = { key: inboxItemKey(listed), updatedAt: listed.updatedAt };
    expect(listInboxItems).toHaveBeenCalledTimes(2);
    expect(playCue).not.toHaveBeenCalled();
    expect(isInboxEntryUnseen(entry)).toBe(false);
    expect(activity.unseen).toBe(false);
    expect(activity.linkedSessionUpdateIds.has(session.id)).toBe(false);
  });
});

describe("Inbox activity for automations", () => {
  const onActivity = vi.fn();

  function AutomationHarness() {
    useInboxActivity(recents, "/tmp/app", [], { onActivity });
    return null;
  }

  async function mountForAutomations() {
    await act(async () => {
      root.render(createElement(AutomationHarness));
    });
  }

  async function nextPoll() {
    await act(async () => vi.advanceTimersByTimeAsync(POLL_MS));
  }

  const reportedTransitions = () => onActivity.mock.calls.flatMap(([, transitions]) => transitions);
  const reportedAppeared = () => onActivity.mock.calls.flatMap(([appeared]) => appeared);

  beforeEach(() => {
    onActivity.mockReset();
    vi.useFakeTimers();
  });

  it("reports a pull request that left the open list because it was merged", async () => {
    const merged = {
      ...remote,
      state: "merged",
      updatedAt: "2026-09-13T13:00:00Z",
    };
    listInboxItems
      .mockResolvedValueOnce({ items: [remote], errors: {} })
      .mockResolvedValue({ items: [], errors: {} });
    githubWorkItem.mockResolvedValue(merged);
    await mountForAutomations();
    expect(reportedTransitions()).toEqual([]);

    await nextPoll();
    expect(githubWorkItem).toHaveBeenCalledExactlyOnceWith("/tmp/app", "acme/app", "pr", 42, {
      force: true,
    });
    expect(reportedTransitions()).toEqual([{ item: merged, transition: "merged" }]);

    await nextPoll();
    expect(reportedTransitions()).toHaveLength(1);
    expect(githubWorkItem).toHaveBeenCalledTimes(1);
  });

  it("reports nothing when the missing pull request is still open", async () => {
    listInboxItems
      .mockResolvedValueOnce({ items: [remote], errors: {} })
      .mockResolvedValue({ items: [], errors: {} });
    githubWorkItem.mockResolvedValue(remote);
    await mountForAutomations();
    await nextPoll();
    await nextPoll();

    expect(githubWorkItem).toHaveBeenCalledTimes(1);
    expect(reportedTransitions()).toEqual([]);
  });

  it("reports a reopened item without treating it as newly appeared", async () => {
    const closed = { ...remote, state: "closed" };
    const reopened = { ...remote, updatedAt: "2026-09-13T14:00:00Z" };
    listInboxItems
      .mockResolvedValueOnce({ items: [closed], errors: {} })
      .mockResolvedValue({ items: [reopened], errors: {} });
    await mountForAutomations();
    await nextPoll();

    expect(reportedTransitions()).toEqual([{ item: reopened, transition: "reopened" }]);
    expect(reportedAppeared()).toEqual([]);
    expect(githubWorkItem).not.toHaveBeenCalled();
  });

  it("does not look items up while the GitHub refresh is failing", async () => {
    listInboxItems
      .mockResolvedValueOnce({ items: [remote], errors: {} })
      .mockResolvedValue({ items: [], errors: { github: "gh is offline" } });
    await mountForAutomations();
    await nextPoll();

    expect(githubWorkItem).not.toHaveBeenCalled();
    expect(reportedTransitions()).toEqual([]);
  });

  it("still reports newly appeared items on every poll", async () => {
    const other = { ...remote, number: 43 };
    listInboxItems
      .mockResolvedValueOnce({ items: [remote], errors: {} })
      .mockResolvedValue({ items: [remote, other], errors: {} });
    await mountForAutomations();
    await nextPoll();

    expect(reportedAppeared()).toEqual([other]);
    expect(onActivity.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("Inbox polling while the window is hidden", () => {
  function setHidden(hidden: boolean) {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }
  const forces = () => listInboxItems.mock.calls.map(([, , options]) => options?.force);

  afterEach(() => {
    Reflect.deleteProperty(document, "hidden");
  });

  it("reads through the freshness cache at a slower cadence, without forcing when shown again", async () => {
    vi.useFakeTimers();
    listInboxItems.mockResolvedValue({ items: [], errors: {} });
    await mount();
    expect(forces()).toEqual([false]);

    await act(async () => setHidden(true));
    await act(async () => vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS - 1));
    expect(listInboxItems).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(forces()).toEqual([false, false]);

    await act(async () => setHidden(false));
    expect(forces()).toEqual([false, false, false]);
    await act(async () => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(forces()).toEqual([false, false, false, false]);
  });
});
