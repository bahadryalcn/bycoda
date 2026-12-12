import { beforeEach, expect, it, vi } from "vitest";
import type { InboxItem } from "./githubTasks";

const invoke = vi.hoisted(() => vi.fn());
const privacy = vi.hoisted(() => ({
  view: { lock: { lockedGroupIds: new Set<string>() }, storageAvailable: true },
  locked: new Set<string>(),
  listeners: [] as (() => void)[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../settings/public/experimentalFeatures", () => ({
  isInboxProviderEnabled: () => true,
}));
vi.mock("../../group-lock/public/projectLock", () => ({
  getGroupLockView: () => privacy.view,
  isProjectLocked: (path: string) => privacy.locked.has(path),
  subscribeGroupLock: (listener: () => void) => {
    privacy.listeners.push(listener);
    return () => undefined;
  },
}));

const {
  inboxSnapshotFence,
  parseInboxSnapshot,
  purgeInboxSnapshots,
  readInboxSnapshot,
  resetInboxSnapshotsForTests,
  saveInboxSnapshot,
} = await import("./inboxSnapshots");

function item(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    kind: "jira",
    number: 42,
    title: "Fix login",
    url: "https://example.atlassian.net/browse/ENG-42",
    state: "To Do",
    updatedAt: "2026-12-01T00:00:00Z",
    labels: [],
    assignees: [],
    draft: false,
    repo: "",
    projectPath: "",
    provider: "jira",
    identifier: "ENG-42",
    ...overrides,
  };
}

let stored: unknown = null;
let fence = 0;

beforeEach(() => {
  invoke.mockReset();
  stored = null;
  fence = 3;
  privacy.view = { lock: { lockedGroupIds: new Set() }, storageAvailable: true };
  privacy.locked = new Set();
  resetInboxSnapshotsForTests();
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    switch (command) {
      case "linear_status":
        return { connected: true };
      case "jira_status":
        return { connected: true, site: "example.atlassian.net", email: "a@example.test" };
      case "gitlab_status":
        return { connected: false, url: "https://gitlab.com" };
      case "azure_devops_status":
        return { connected: false, url: "", organization: "" };
      case "inbox_cache_fence":
        return fence;
      case "inbox_cached_list":
        return stored ? { value: stored, savedAt: 1 } : null;
      case "inbox_save_list":
        stored = args?.value;
        return undefined;
      case "inbox_purge_cache":
        stored = null;
        fence += 1;
        return undefined;
      default:
        throw new Error(`unexpected ${command}`);
    }
  });
});

it("saves list summaries under the provider identity and the read fence, then reads them back", async () => {
  await saveInboxSnapshot(
    "scope",
    ["/p"],
    { items: [item()], errors: { github: "x" } },
    inboxSnapshotFence(),
  );
  const save = invoke.mock.calls.find(([command]) => command === "inbox_save_list")![1];
  expect(save.fence).toBe(3);
  expect(save.scope).toBe("scope");
  expect(JSON.parse(save.identity)).toMatchObject({
    jira: ["example.atlassian.net", "a@example.test"],
    gitlab: null,
    linear: true,
  });
  // Errors and progress state stay out; only rows and the limited marker persist.
  expect(save.value).toEqual({ items: [item()] });
  expect(await readInboxSnapshot("scope", ["/p"])).toEqual({ items: [item()], errors: {} });
});

it("never shows a snapshot for a locked project or unreadable privacy settings", async () => {
  stored = { items: [item()] };
  privacy.locked.add("/secret");
  expect(await readInboxSnapshot("scope", ["/p", "/secret"])).toBeNull();
  privacy.locked.clear();
  privacy.view = { ...privacy.view, storageAvailable: false };
  expect(await readInboxSnapshot("scope", ["/p"])).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("inbox_cached_list", expect.anything());
});

it("a newly engaged lock purges, and a read that started before the purge is dropped", async () => {
  stored = { items: [item()] };
  const reading = readInboxSnapshot("scope", ["/p"]);
  privacy.view = { lock: { lockedGroupIds: new Set(["g1"]) }, storageAvailable: true };
  for (const listener of privacy.listeners) listener();
  expect(invoke).toHaveBeenCalledWith("inbox_purge_cache");
  expect(await reading).toBeNull();
});

it("a save whose read started before a purge carries the old fence, which native code drops", async () => {
  const before = inboxSnapshotFence();
  purgeInboxSnapshots();
  expect(fence).toBe(4);
  await saveInboxSnapshot("scope", ["/p"], { items: [item()], errors: {} }, before);
  const save = invoke.mock.calls.find(([command]) => command === "inbox_save_list")![1];
  expect(save.fence).toBe(3);
});

it("drops a save when a purge lands while its identity is read", async () => {
  const saving = saveInboxSnapshot(
    "scope",
    ["/p"],
    { items: [item()], errors: {} },
    inboxSnapshotFence(),
  );
  purgeInboxSnapshots();
  await saving;
  expect(invoke).not.toHaveBeenCalledWith("inbox_save_list", expect.anything());
});

it("keeps the cache off while provider status cannot be read", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "jira_status") throw new Error("store unavailable");
    if (command === "inbox_cache_fence") return 1;
    return { connected: false, url: "" };
  });
  await saveInboxSnapshot("scope", ["/p"], { items: [item()], errors: {} }, inboxSnapshotFence());
  expect(await readInboxSnapshot("scope", ["/p"])).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("inbox_save_list", expect.anything());
  expect(invoke).not.toHaveBeenCalledWith("inbox_cached_list", expect.anything());
});

it("rejects snapshots with an unexpected shape", () => {
  expect(parseInboxSnapshot({ items: [item()] })).toEqual({ items: [item()] });
  expect(parseInboxSnapshot({ items: [item()], limited: ["jira"] })).toEqual({
    items: [item()],
    limited: ["jira"],
  });
  expect(parseInboxSnapshot(null)).toBeNull();
  expect(parseInboxSnapshot({ items: [{ ...item(), provider: "slack" }] })).toBeNull();
  expect(parseInboxSnapshot({ items: [{ ...item(), title: 5 }] })).toBeNull();
  expect(parseInboxSnapshot({ items: [item()], limited: ["mail"] })).toBeNull();
  expect(parseInboxSnapshot({ items: Array.from({ length: 301 }, () => item()) })).toBeNull();
});
