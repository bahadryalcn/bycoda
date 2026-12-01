import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ locked: vi.fn(), read: vi.fn() }));
vi.mock("../../../features/group-lock/model/groupLock", () => ({
  getGroupLockView: () => ({ lock: {} }),
}));
vi.mock("../../../features/group-lock/model/lockState", () => ({
  isProjectLockedIn: mocks.locked,
}));
vi.mock("../../../features/inbox/public/workItemMentions", () => ({
  readMentionedWorkItems: mocks.read,
}));

import { readWorkItemsForHost } from "./workItemControl";

const items = [{ provider: "jira", ref: "SHOP-12" }];
const found = [{ kind: "issue", body: "Description" }];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.locked.mockReturnValue(false);
  mocks.read.mockResolvedValue(found);
});

it("reads the named items of an open project, or without a project", async () => {
  expect(await readWorkItemsForHost({ cwd: "/shop", items })).toEqual(found);
  expect(mocks.read).toHaveBeenCalledWith(items, "/shop", expect.any(AbortSignal));
  expect(await readWorkItemsForHost({ cwd: null, items })).toEqual(found);
});

it("reads nothing for a locked project", async () => {
  mocks.locked.mockReturnValue(true);
  await expect(readWorkItemsForHost({ cwd: "/shop", items })).rejects.toThrow("locked");
  expect(mocks.read).not.toHaveBeenCalled();
});

it("gives nothing when the project is locked during the read", async () => {
  mocks.locked.mockReturnValueOnce(false).mockReturnValueOnce(true);
  await expect(readWorkItemsForHost({ cwd: "/shop", items })).rejects.toThrow("locked");
});

it.each([
  { cwd: "/shop", items: [] },
  { cwd: "/shop", items: Array.from({ length: 6 }, () => items[0]) },
  { cwd: "/shop", items: [{ provider: "github", ref: "#1" }] },
  { cwd: "/shop", items, command: "read" },
])("refuses an invalid request (%#)", async (input) => {
  await expect(readWorkItemsForHost(input)).rejects.toThrow();
  expect(mocks.read).not.toHaveBeenCalled();
});
