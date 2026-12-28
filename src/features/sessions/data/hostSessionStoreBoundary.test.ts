// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../model/session";
import { saveHostSessionBinding } from "../../connections/model/sessionExecutionBinding";
import {
  deleteSession,
  setSessionArchived,
  setSessionPinned,
  updateOwnedSessionMetadata,
} from "./sessionStore";

const owner = vi.hoisted(() => ({ update: vi.fn(), delete: vi.fn() }));
const incomplete = vi.hoisted(() => vi.fn(() => false));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../../connections/model/connections", async (original) => ({
  ...(await original<typeof import("../../connections/model/connections")>()),
  sessionAccessForMachine: () => owner,
}));
vi.mock("../../connections/model/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/model/localHost")>()),
  whenLocalHostIndexed: vi.fn().mockResolvedValue(undefined),
  localHostIncomplete: incomplete,
}));

beforeEach(() => {
  localStorage.clear();
  owner.update.mockReset().mockResolvedValue({});
  owner.delete.mockReset().mockResolvedValue({});
});

function bound(created = true) {
  const session = newSession("codex", "G:/repo");
  return saveHostSessionBinding(session, {
    kind: "local-host",
    machineId: "local",
    environmentId: "home",
    projectId: "project",
    sessionId: session.id,
    authorityGeneration: null,
    created,
  });
}

it("routes metadata and deletion to the exact unfenced Host owner without inventing a generation", async () => {
  const session = bound();
  await setSessionArchived(session.id, true);
  await setSessionPinned(session.id, true);
  await updateOwnedSessionMetadata(session.id, { title: "Renamed on Host" });
  expect(owner.update.mock.calls).toEqual([
    [session.id, { projectId: "project", archived: true }],
    [session.id, { projectId: "project", pinned: true }],
    [session.id, { projectId: "project", title: "Renamed on Host" }],
  ]);
  await deleteSession(session.id);
  expect(owner.delete).toHaveBeenCalledWith(session.id, "project", undefined);
});

it("keeps a failed Host metadata update visible to the caller", async () => {
  const session = bound();
  owner.update.mockRejectedValue(new Error("Host offline"));
  await expect(setSessionPinned(session.id, true)).rejects.toThrow("Host offline");
});

it("refuses metadata changes for a conversation the Host has not accepted yet", async () => {
  const session = bound(false);
  await expect(setSessionPinned(session.id, true)).rejects.toThrow(
    "Send the first message before changing this conversation.",
  );
  expect(owner.update).not.toHaveBeenCalled();
});

it("refuses to act on a conversation with no Host binding", async () => {
  await expect(deleteSession("unbound")).rejects.toThrow(
    "This conversation's Host is unavailable.",
  );
  expect(owner.delete).not.toHaveBeenCalled();
});

it("does not call a conversation deleted while a project's list could not be read", async () => {
  const session = bound(false);
  incomplete.mockReturnValue(true);
  await expect(deleteSession(session.id)).rejects.toThrow(
    "This conversation's Host is unavailable.",
  );
  incomplete.mockReturnValue(false);
  await expect(deleteSession(session.id)).resolves.toBeUndefined();
  expect(owner.delete).not.toHaveBeenCalled();
});
