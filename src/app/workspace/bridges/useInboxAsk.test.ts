// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxItem } from "../../../features/inbox/model/githubTasks";
import { inboxAskKey, listedInboxAsk } from "../../../features/inbox/model/inboxAsk";
import { newDefaultSession, type Session } from "../../../features/sessions/model/session";
import { leafIds, newTab, type WorkspaceTab } from "../../../features/workspace/model/layout";

const ports = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  deleted: new Set<string>(),
  locked: new Set<string>(),
  refresh: vi.fn(async () => {}),
  deleteSession: vi.fn(async () => {}),
  description: vi.fn(async () => "The whole ticket"),
}));
vi.mock("../../../features/connections/public/localHost", async (load) => ({
  ...(await load<object>()),
  localHostSessionRows: () => ports.rows,
  refreshLocalHostSessions: ports.refresh,
}));
vi.mock("../../../features/sessions/data/sessionStore", async (load) => ({
  ...(await load<object>()),
  deleteSession: ports.deleteSession,
  isSessionDeleted: (id: string) => ports.deleted.has(id),
}));
vi.mock("../../../features/group-lock/model/lockState", async (load) => ({
  ...(await load<object>()),
  isProjectLockedIn: (_lock: unknown, path: string) => ports.locked.has(path),
}));
vi.mock("../../../features/inbox/model/inboxContext", async (load) => ({
  ...(await load<object>()),
  inboxTrackerDescription: ports.description,
}));
vi.mock("../../../integrations/harness", async (load) => ({
  ...(await load<object>()),
  forgetHarnessSession: vi.fn(async () => {}),
}));

import { useInboxAskOpen, useInboxAskRestart } from "./useInboxAsk";

const item = {
  provider: "jira",
  kind: "jira",
  id: "SHOP-1",
  title: "Filters reset",
  url: "https://example.com/browse/SHOP-1",
  projectPath: "/shop",
} as unknown as InboxItem;
const key = inboxAskKey(item);

let root: Root;
let sessionsRef: { current: Session[] };
let tabs: WorkspaceTab[];
let open: ReturnType<typeof useInboxAskOpen>;
let restart: ReturnType<typeof useInboxAskRestart>["onRestartInboxAsk"];
const ensureOpenSession = vi.fn<(id: string) => Promise<Session | null>>();
const stopSessionForRemoval = vi.fn(async () => undefined);

const row = (id: string, updatedAt: number, summary: object = {}) =>
  ports.rows.set(id, {
    projectId: "shop",
    cwd: "/shop",
    summary: { id, inboxAsk: key, updatedAt, ...summary },
  });

function Harness() {
  open = useInboxAskOpen({
    openingInboxSessions: { current: new Map() },
    sessionsRef,
    sidebarCwd: "/shop",
    ensureOpenSession,
  });
  restart = useInboxAskRestart({
    onAskInboxItem: open,
    stopSessionForRemoval,
    removingSessionIds: { current: new Set() },
    sessionsRef,
    setInboxAskPortal: vi.fn(),
    setTabs: (next) => {
      tabs = typeof next === "function" ? next(tabs) : next;
    },
    inboxAskPortal: null,
    inboxViewOpen: false,
    setComposerFocused: vi.fn(),
  }).onRestartInboxAsk;
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  ports.rows.clear();
  ports.deleted.clear();
  ports.locked.clear();
  ports.refresh.mockReset().mockResolvedValue(undefined);
  ports.deleteSession.mockClear();
  ports.description.mockReset().mockResolvedValue("The whole ticket");
  stopSessionForRemoval.mockClear();
  sessionsRef = { current: [] };
  tabs = [];
  // Like the app: the loaded chat knows only what the list has.
  ensureOpenSession.mockReset().mockImplementation(async (id) => {
    const saved = { ...newDefaultSession("/shop"), id, inboxAsk: listedInboxAsk(key) };
    sessionsRef.current = [...sessionsRef.current, saved];
    return saved;
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reopens the newest saved discussion that is neither archived nor deleted", async () => {
  row("older", 1);
  row("newest", 2);
  row("archived", 3, { archived: true });
  row("deleted", 4);
  row("other", 5, { inboxAsk: "jira:SHOP-2" });
  ports.deleted.add("deleted");
  await expect(open(item)).resolves.toBe("newest");
  expect(ensureOpenSession).toHaveBeenCalledExactlyOnceWith("newest");
  expect(sessionsRef.current).toHaveLength(1);
});

it("finds a discussion that only a fresh list has, and starts one if there is none", async () => {
  ports.refresh.mockImplementationOnce(async () => {
    row("late", 1);
  });
  await expect(open(item)).resolves.toBe("late");
  ports.rows.clear();
  sessionsRef.current = [];
  const id = await open(item);
  expect(id).not.toBe("late");
  expect(sessionsRef.current).toHaveLength(1);
  expect(sessionsRef.current[0]).toMatchObject({
    id,
    inboxAsk: { key, title: "Filters reset", description: "The whole ticket" },
  });
  expect(sessionsRef.current[0]!.inboxAsk).not.toHaveProperty("fromList");
});

it("starts no second discussion when the saved one cannot be read or opened", async () => {
  const refused = async () => {
    await expect(open(item)).rejects.toThrow("This conversation could not be opened. Try again.");
    expect(sessionsRef.current).toEqual([]);
  };
  ports.refresh.mockRejectedValueOnce(new Error("offline"));
  await refused();

  row("saved", 1);
  ensureOpenSession.mockResolvedValueOnce(null);
  await refused();
  ensureOpenSession.mockResolvedValueOnce(newDefaultSession("/shop"));
  await refused();

  ensureOpenSession.mockClear();
  ports.locked.add("/shop");
  await refused();
  expect(ensureOpenSession).not.toHaveBeenCalled();
});

it("restarts with the whole item, and stops nothing when the item cannot be read", async () => {
  row("saved", 1);
  ports.description.mockRejectedValueOnce(new Error("tracker offline"));
  await expect(restart(item)).rejects.toThrow("tracker offline");
  expect(stopSessionForRemoval).not.toHaveBeenCalled();
  expect(ports.deleteSession).not.toHaveBeenCalled();

  tabs = [newTab("other"), { ...newTab("saved"), previewSessionId: "saved" }];
  const id = await restart(item);
  // A tab that shows the old discussion shows the new one.
  expect(tabs.map((tab) => leafIds(tab.layout))).toEqual([["other"], [id]]);
  expect(tabs[1]).toMatchObject({ focusedId: id, previewSessionId: id });
  expect(ports.deleteSession).toHaveBeenCalledExactlyOnceWith("saved");
  expect(sessionsRef.current).toHaveLength(1);
  expect(sessionsRef.current[0]).toMatchObject({
    id,
    inboxAsk: { key, title: "Filters reset", url: item.url, description: "The whole ticket" },
  });
  expect(sessionsRef.current[0]!.inboxAsk).not.toHaveProperty("fromList");
});
