// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: host.request }));

import { keepDraftBackup, listDraftBackups, sendDraftBackups } from "./assistantDraftBackups";

const room = { environmentId: "room", threadId: "t1" };
const saved = () =>
  host.request.mock.calls
    .filter(([method]) => method === "assistantDrafts.backups.save")
    .map(([, params]) => params.text);

beforeEach(() => {
  localStorage.clear();
  host.request.mockReset().mockResolvedValue({ backups: [] });
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps a backup in this window until the Host confirms it", async () => {
  keepDraftBackup(room, "first");
  host.request.mockRejectedValueOnce(new Error("offline"));
  await expect(sendDraftBackups()).rejects.toThrow("offline");
  keepDraftBackup(room, "second");
  await sendDraftBackups();
  expect(saved()).toEqual(["first", "first", "second"]);
  await sendDraftBackups();
  expect(saved()).toHaveLength(3);
});

it("sends what waits before it lists, so the newest backup is on the list", async () => {
  keepDraftBackup(room, "waiting");
  await listDraftBackups(room);
  expect(host.request.mock.calls.map(([method]) => method)).toEqual([
    "assistantDrafts.backups.save",
    "assistantDrafts.backups.list",
  ]);
});

it("refuses instead of losing text when storage is full, and skips blank text", () => {
  keepDraftBackup(room, "  \n");
  expect(localStorage.length).toBe(0);
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  expect(() => keepDraftBackup(room, "text")).toThrow("quota");
});
