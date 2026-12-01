import { expect, it, vi } from "vitest";
import { listedInboxAsk } from "../../../features/inbox/model/inboxAsk";
import { newSession } from "../../../features/sessions/model/session";

const lock = vi.hoisted(() => ({ folders: new Set<string>() }));
vi.mock("../../../features/group-lock/model/groupLock", () => ({
  getGroupLockView: () => ({ lock: { lockedProjectKeys: lock.folders } }),
}));
import { anyFolderLocked, hasOtherOwner, isChatLocked } from "./appAccess";

const chat = newSession("codex", "/shop");

it("finds a lock on the chat's project and on the folder it works in", () => {
  const inWorktree = { ...chat, worktreeCwd: "/shop-wt/a" };
  expect(isChatLocked(inWorktree)).toBe(false);
  lock.folders = new Set(["/shop-wt/a"]);
  expect(isChatLocked(inWorktree)).toBe(true);
  expect(isChatLocked(chat)).toBe(false);
  lock.folders = new Set(["/shop"]);
  expect(isChatLocked(inWorktree)).toBe(true);
  expect(anyFolderLocked(undefined, "/other")).toBe(false);
});

it("finds every owner that the chat itself names", () => {
  expect(hasOtherOwner(chat)).toBe(false);
  expect(hasOtherOwner({ ...chat, orchestrationLeadId: "lead" })).toBe(true);
  expect(hasOtherOwner({ ...chat, inboxAsk: listedInboxAsk("github:shop#1") })).toBe(true);
  for (const key of [
    "backgroundOwner",
    "delegationParent",
    "delegationChatOnly",
    "crewMember",
    "crewTools",
  ])
    expect(hasOtherOwner({ ...chat, modelSettings: { [key]: "on" } })).toBe(true);
});
