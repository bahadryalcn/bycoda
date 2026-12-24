import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DesktopRelayAnswerError,
  DesktopRelayPreDeliveryError,
} from "../conversation/conversation-desktop-relay";
import { VoiceToolError } from "../voice/voice-tool-error";
import { placeSessionInFolder, type FolderPlacementInput } from "./session-folder-placement";

type Folder = {
  id: string;
  name: string;
  sessionIds: string[];
  parentId?: string;
  pinned?: boolean;
};
type Input = Record<string, unknown>;
type Change = {
  kind: string;
  sessionId: string;
  folderId: string;
  name: string;
  sessionIds: string[];
};

/** The desktop's side of the relay: one sidebar with a revision, receipts and listed sessions. */
function sidebar(folders: Folder[] = [], listed: string[] = []) {
  const state = {
    folders,
    listed: new Set(listed),
    /** Conversations the Host created that the desktop learns about only when a change names them. */
    unlisted: new Set<string>(),
    revision: 1,
    calls: [] as { action: string; input: Input }[],
    /** Runs before a change is checked, as another edit in the sidebar would. */
    beforeChange: undefined as (() => void) | undefined,
    /** Replaces the reply of an answered request, after its effect. */
    reply: undefined as ((action: string, value: unknown) => unknown) | undefined,
  };
  const receipts = new Map<string, unknown>();
  const snapshot = () => ({
    revision: `r${state.revision}`,
    folders: structuredClone(state.folders),
    sessions: [...state.listed].map((id) => ({ id, title: id })),
    allProjects: [],
  });
  const patch = (input: Input) => {
    state.beforeChange?.();
    const change = input.change as Change;
    const id = change.kind === "folderCreate" ? change.sessionIds[0]! : change.sessionId;
    if (state.unlisted.delete(id)) {
      state.listed.add(id);
      state.revision++;
    }
    if (input.expectedRevision !== `r${state.revision}`)
      return { state: "failed", message: "Desktop organization changed; review it again" };
    if (!state.listed.has(id))
      return { state: "failed", message: "Conversation is not in this project" };
    if (change.kind === "folderCreate")
      state.folders.unshift({
        id: `new-${state.revision}`,
        name: change.name,
        sessionIds: [...change.sessionIds],
      });
    else state.folders.find((folder) => folder.id === change.folderId)!.sessionIds.push(id);
    state.revision++;
    return { state: "applied", snapshot: snapshot() };
  };
  const answer = (action: string, input: Input) => {
    if (action === "organization.read") return snapshot();
    if (action === "organization.status")
      return receipts.get(String(input.operationId)) ?? { state: "unknown" };
    const status = patch(input);
    receipts.set(String(input.operationId), status);
    return status;
  };
  const call = vi.fn(async (action: string, input: Input): Promise<unknown> => {
    state.calls.push({ action, input });
    await Promise.resolve();
    const value = answer(action, input);
    return state.reply ? state.reply(action, value) : value;
  });
  return { state, call, ports: { desktop: { call } } };
}

let start = 0;
/** One `sessions.start`: a new request in its own project unless a test shares them. */
function started(sessionId: string, folder: string, extra: Partial<FolderPlacementInput> = {}) {
  start++;
  return {
    sessionId,
    folder,
    requestId: `request-${start}`,
    cwd: "/project",
    principal: { kind: "session", projectId: "p", sessionId: "starter", provider: "claude" },
    authorized: async () => true,
    ...extra,
  } satisfies FolderPlacementInput;
}
const changes = (calls: { action: string }[]) =>
  calls.filter(({ action }) => action === "organization.patch").length;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("files the conversation in an existing folder, exact name first and then in sidebar order", async () => {
  const { state, ports } = sidebar(
    [
      { id: "child", name: "release", sessionIds: [], parentId: "parent" },
      { id: "parent", name: "Parent", sessionIds: [] },
      { id: "pinned", name: "RELEASE", sessionIds: [], pinned: true },
      { id: "exact", name: "Release", sessionIds: [] },
    ],
    ["a", "b"],
  );
  expect(await placeSessionInFolder(ports, started("a", " Release "))).toEqual({
    placed: true,
    folderId: "exact",
    folder: "Release",
  });
  expect(await placeSessionInFolder(ports, started("b", "reLEASE"))).toEqual({
    placed: true,
    folderId: "pinned",
    folder: "RELEASE",
  });
  expect(state.folders).toHaveLength(4);
});

it("creates a missing folder in the project the conversation was started in", async () => {
  const { state, ports } = sidebar([], ["a"]);
  const placement = await placeSessionInFolder(
    ports,
    started("a", "Audit", { target: { projectId: "other", cwd: "/other" } }),
  );
  expect(placement).toMatchObject({ placed: true, folder: "Audit" });
  expect(state.folders).toEqual([expect.objectContaining({ name: "Audit", sessionIds: ["a"] })]);
  expect(state.calls.every(({ input }) => input.targetProjectCwd === "/other")).toBe(true);
});

it("puts parallel starts that name the same new folder into one folder", async () => {
  const ids = ["a", "b", "c", "d", "e"];
  const { state, ports } = sidebar([], ids);
  const placements = await Promise.all(
    ids.map((id) => placeSessionInFolder(ports, started(id, "Audit"))),
  );
  expect(placements.every(({ placed }) => placed)).toBe(true);
  expect(state.folders).toHaveLength(1);
  expect([...state.folders[0].sessionIds].sort()).toEqual(ids);
});

it("reads the sidebar again when it changed before the save, and gives up when it never settles", async () => {
  const { state, ports } = sidebar([], ["a", "b"]);
  state.beforeChange = () => {
    state.beforeChange = undefined;
    state.folders.push({ id: "owner", name: "Audit", sessionIds: [] });
    state.revision++;
  };
  // The folder the owner made meanwhile is used instead of a second one.
  expect(await placeSessionInFolder(ports, started("a", "Audit"))).toMatchObject({
    placed: true,
    folderId: "owner",
  });
  state.beforeChange = () => void state.revision++;
  state.calls.length = 0;
  expect(await placeSessionInFolder(ports, started("b", "Audit"))).toMatchObject({
    placed: false,
    reason: "The sidebar kept changing.",
  });
  expect(changes(state.calls)).toBe(6);
});

it("places a conversation the desktop had not listed yet, and reports one that is gone", async () => {
  const { state, ports } = sidebar();
  state.unlisted.add("a");
  expect(await placeSessionInFolder(ports, started("a", "Audit"))).toMatchObject({ placed: true });
  state.calls.length = 0;
  expect(await placeSessionInFolder(ports, started("deleted", "Audit"))).toEqual({
    placed: false,
    folder: "Audit",
    reason: "Conversation is not in this project",
  });
  expect(changes(state.calls)).toBe(1);
});

it("returns a reason instead of failing when the desktop is offline, locked or silent", async () => {
  const { ports, call } = sidebar([], ["a"]);
  call.mockRejectedValueOnce(new DesktopRelayPreDeliveryError("Desktop relay is offline."));
  expect(await placeSessionInFolder(ports, started("a", "Audit"))).toMatchObject({
    placed: false,
    reason: "The desktop app is not reachable.",
  });
  const locked = new DesktopRelayAnswerError("Conversation project is locked.");
  call.mockRejectedValueOnce(locked).mockRejectedValueOnce(locked);
  expect(await placeSessionInFolder(ports, started("a", "Audit"))).toMatchObject({
    placed: false,
    reason: "Conversation project is locked.",
  });
  call.mockReturnValueOnce(new Promise(() => undefined));
  const silent = placeSessionInFolder(ports, started("a", "Audit"));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await silent).toMatchObject({
    placed: false,
    reason: "The desktop did not answer in time.",
  });
  // A stuck placement does not hold the project after it gave up.
  expect(await placeSessionInFolder(ports, started("a", "Audit"))).toMatchObject({ placed: true });
});

it("asks a busy desktop again without repeating a change", async () => {
  const { state, ports, call } = sidebar([], ["a"]);
  call.mockRejectedValueOnce(new VoiceToolError("DESKTOP_RELAY_BUSY", "Desktop is busy.", true));
  const placement = placeSessionInFolder(ports, started("a", "Audit"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await placement).toMatchObject({ placed: true });
  expect(state.folders).toHaveLength(1);
});

it("asks what became of a change whose reply was lost before it reports a failure", async () => {
  const { state, ports } = sidebar([], ["a", "b"]);
  // The desktop saves the change, but its answer never arrives.
  state.reply = (action, value) =>
    action === "organization.patch" ? new Promise(() => undefined) : value;
  const saved = placeSessionInFolder(ports, started("a", "Audit"));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await saved).toMatchObject({ placed: true, folder: "Audit" });
  // Nothing on the desktop knows the outcome, so it is not reported as a plain failure.
  state.reply = (action, value) =>
    action === "organization.patch"
      ? new Promise(() => undefined)
      : action === "organization.status"
        ? { state: "unknown" }
        : value;
  const unknown = placeSessionInFolder(ports, started("b", "Audit"));
  await vi.advanceTimersByTimeAsync(18_000);
  expect(await unknown).toMatchObject({
    placed: false,
    reason: "The desktop did not confirm the change. Check the sidebar before trying again.",
  });
});

it("refuses a request the desktop claims only after the placement gave up", async () => {
  const { ports, call } = sidebar([], ["a"]);
  let authorized: (() => boolean | Promise<boolean>) | undefined;
  call.mockImplementationOnce((...args: unknown[]) => {
    authorized = args[4] as typeof authorized;
    return new Promise(() => undefined);
  });
  const placement = placeSessionInFolder(ports, started("a", "Audit"));
  await vi.advanceTimersByTimeAsync(0);
  expect(await authorized!()).toBe(true);
  await vi.advanceTimersByTimeAsync(15_000);
  await placement;
  expect(await authorized!()).toBe(false);
});

it("places once for a retried start, also after the owner moved the conversation out", async () => {
  const { state, ports } = sidebar([], ["a"]);
  const request = started("a", "Audit");
  const [first, second] = await Promise.all([
    placeSessionInFolder(ports, request),
    placeSessionInFolder(ports, request),
  ]);
  expect(second).toEqual(first);
  state.folders.length = 0;
  expect(await placeSessionInFolder(ports, request)).toEqual(first);
  expect(state.folders).toEqual([]);
  expect(changes(state.calls)).toBe(1);
});
