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

it.each(["{broken", "{}", "null", '[null,{"environmentId":"room"}]'])(
  "sets an unreadable value aside instead of blocking saves: %s",
  async (raw) => {
    localStorage.setItem("bycoda.assistant.draft-backups", raw);
    keepDraftBackup(room, "new text");
    await sendDraftBackups();
    expect(saved()).toEqual(["new text"]);
    const aside = Object.keys(localStorage).map((key) => localStorage.getItem(key));
    expect(aside).toEqual([raw]);
  },
);

it("keeps the readable backups next to an unreadable one", async () => {
  const good = { ...room, text: "good", savedAt: 1 };
  localStorage.setItem("bycoda.assistant.draft-backups", JSON.stringify([good, null]));
  await sendDraftBackups();
  expect(saved()).toEqual(["good"]);
  expect(localStorage.length).toBe(1);
});

it("keeps the unreadable value in place when it cannot be set aside", () => {
  localStorage.setItem("bycoda.assistant.draft-backups", "{broken");
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  expect(() => keepDraftBackup(room, "text")).toThrow("quota");
  expect(localStorage.getItem("bycoda.assistant.draft-backups")).toBe("{broken");
});

it("refuses instead of losing text when storage is full, and skips blank text", () => {
  keepDraftBackup(room, "  \n");
  expect(localStorage.length).toBe(0);
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  expect(() => keepDraftBackup(room, "text")).toThrow("quota");
});
