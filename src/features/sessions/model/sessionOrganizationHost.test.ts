import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncLayout } from "./sessionOrganizationHost";
import {
  cacheKey,
  draftPlacements,
  groupLayout,
  handoverKey,
  queueFolderDraft,
  readOrganization,
  rebaseOrganizationCache,
  saveOrganization,
  setLayoutSupport,
} from "./sessionOrganizationCache";
import { loadSessionFolders, placeOpenSessionInFolder, saveSessionFolders } from "./sessionFolders";
import { loadSessionOrder, saveSessionOrder } from "./sessionOrder";
import { applyLayoutEdits } from "../../../shared/model/sessionLayout";
import type {
  LayoutRequest,
  SessionLayout,
} from "../../../shared/model/host-contracts/session-layout";

const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  project: "project",
  supported: true,
  bound: false,
  locked: new Set<string>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../connections/public/connections", () => ({
  describeRemoteHost: async () => ({
    capabilities: fixture.supported ? ["projects.sessionLayout.v1"] : [],
  }),
  remoteRequest: fixture.request,
  remoteSessionFor: (id: string) =>
    id === "tab" ? "session" : fixture.bound && id === "draft" ? "bound" : undefined,
  remoteMachineFor: async () => ({ id: "machine" }),
  cachedRemoteSessionSummaries: (path: string) =>
    path.includes("other") ? [{ id: "foreign" }] : [],
}));
vi.mock("../../connections/public/remoteProjects", () => ({
  remoteProjectFor: (path: string) => ({
    projectId: fixture.project,
    environmentId: path.includes("other") ? "other" : "env",
  }),
}));
vi.mock("../../connections/public/localHost", () => ({ localHostSessionRow: () => undefined }));
vi.mock("../../projects/public/projectRepositories", () => ({
  savedRowPath: (path: string) => path,
}));
vi.mock("../../projects/public/recents", () => import("../../../shared/lib/paths"));
vi.mock("../../group-lock/public/projectLock", () => ({
  isProjectLocked: (path: string) => fixture.locked.has(path),
}));

const cwd = "remote://env/home/p";
const other = "remote://other/home/p";
const folder = { id: "folder", name: "Original", sessionIds: ["tab"], collapsed: true };
const confirmed = {
  revision: 1,
  folders: [{ id: "folder", name: "Original", sessionIds: ["session"] }],
  order: {},
};
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  fixture.project = "project";
  fixture.supported = true;
  fixture.bound = false;
  fixture.locked.clear();
  setLayoutSupport(cwd, true);
  setLayoutSupport(other, true);
  groupLayout(cwd, []);
  localStorage.setItem("bycoda.sessionFolders", JSON.stringify({ [cwd]: [folder] }));
  fixture.request.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

it("never resurrects a deleted folder after a canonical id change or a path rebase", async () => {
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(cwd, false);
  fixture.request.mockClear().mockResolvedValue({ revision: 2, folders: [], order: {} });
  fixture.project = "survivor";
  await syncLayout(cwd, false);
  expect(readOrganization(cwd)?.folders).toEqual([]);
  const renamed = cwd + "-renamed";
  rebaseOrganizationCache(cwd, renamed);
  localStorage.setItem("bycoda.sessionFolders", JSON.stringify({ [renamed]: [folder] }));
  await syncLayout(renamed, false);
  expect(fixture.request.mock.calls.map((call) => call[1])).toEqual([
    "projects.sessionLayout.read",
    "projects.sessionLayout.read",
  ]);
});

it("salvages a valid sibling from damaged legacy data without destroying the original", async () => {
  const raw = JSON.stringify({ [cwd]: [null, folder, { id: "broken" }] });
  localStorage.setItem("bycoda.sessionFolders", raw);
  localStorage.setItem("bycoda.sessionOrder", "{");
  localStorage.setItem(cacheKey(cwd), "bad cache");
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(cwd, false);
  expect(fixture.request.mock.calls[0][2].gesture.layout.folders).toEqual(confirmed.folders);
  expect(localStorage.getItem("bycoda.sessionFolders")).toBe(raw);
  expect(localStorage.getItem(handoverKey("env", cwd, cwd))).not.toBe("done");
  expect(readOrganization(cwd)?.folders[0].id).toBe("folder");
});

it("still reads the Host after a refused handover, leaving a retryable local copy", async () => {
  fixture.request.mockImplementation(async (_machine, method, input) => {
    if (method.endsWith(".apply") || input.operationId) throw new Error("refused");
    return confirmed;
  });
  expect(await syncLayout(cwd, false)).toBe(false);
  expect(readOrganization(cwd)?.folders[0].sessionIds).toEqual(["session"]);
  expect(localStorage.getItem(handoverKey("env", cwd, cwd))).not.toBe("done");
});

it("keeps local folders visible when a failed handover is followed by an empty Host read", async () => {
  fixture.request
    .mockRejectedValueOnce(new Error("refused"))
    .mockResolvedValue({ revision: 0, folders: [], order: {} });
  expect(await syncLayout(cwd, false)).toBe(false);
  expect(localStorage.getItem(cacheKey(cwd))).toBeNull();
  expect(loadSessionFolders(cwd)[0]).toMatchObject(folder);
  fixture.request.mockResolvedValue(confirmed);
  expect(await syncLayout(cwd, false)).toBe(true);
  expect(loadSessionFolders(cwd)[0].sessionIds).toEqual(["session"]);
});

it("blocks an overlong legacy folder name once, suppresses repeats, and imports once corrected", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const overlong = { ...folder, name: "a".repeat(1025) };
    localStorage.setItem("bycoda.sessionFolders", JSON.stringify({ [cwd]: [overlong] }));
    fixture.request.mockResolvedValue({ revision: 0, folders: [], order: {} });

    expect(await syncLayout(cwd, false)).toBe("blocked");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(fixture.request.mock.calls.map((call) => call[1])).toEqual([
      "projects.sessionLayout.read",
    ]);
    expect(loadSessionFolders(cwd)[0].name).toBe(overlong.name);

    expect(await syncLayout(cwd, false)).toBe("blocked");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(fixture.request.mock.calls.map((call) => call[1])).toEqual([
      "projects.sessionLayout.read",
      "projects.sessionLayout.read",
    ]);

    localStorage.setItem("bycoda.sessionFolders", JSON.stringify({ [cwd]: [folder] }));
    fixture.request.mockClear().mockResolvedValue(confirmed);
    expect(await syncLayout(cwd, false)).toBe(true);
    expect(fixture.request.mock.calls.map((call) => call[1])).toEqual([
      "projects.sessionLayout.apply",
      "projects.sessionLayout.read",
    ]);
    expect(readOrganization(cwd)?.folders[0].sessionIds).toEqual(["session"]);
  } finally {
    warn.mockRestore();
  }
});

it("does not replace an older Host's local members with a peer-only edit during capability discovery", async () => {
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(other, true);
  groupLayout(cwd, [other]);
  const before = localStorage.getItem("bycoda.sessionFolders");
  const [peer] = loadSessionFolders(cwd);
  expect(peer.sessionIds).toEqual(["session"]);
  fixture.supported = false;
  await expect(saveSessionFolders(cwd, [{ ...peer, name: "Changed" }])).rejects.toThrow(
    "unavailable",
  );
  expect(localStorage.getItem("bycoda.sessionFolders")).toBe(before);
  expect(loadSessionFolders(cwd)[0].sessionIds).toEqual(["tab"]);
});

it("keeps old Host folders and order editable locally without sending new RPCs", async () => {
  fixture.supported = false;
  await syncLayout(cwd, false);
  await saveSessionFolders(cwd, [{ ...folder, name: "Edited" }]);
  await saveSessionOrder(cwd, { pinned: ["tab"] });
  expect(loadSessionFolders(cwd)[0].name).toBe("Edited");
  expect(loadSessionOrder(cwd).pinned).toEqual(["tab"]);
  expect(fixture.request).not.toHaveBeenCalled();
});

it("edits a reachable owner without requiring an unindexed peer but refuses its foreign session", async () => {
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(cwd, false);
  groupLayout(cwd, [other]);
  fixture.request.mockClear().mockResolvedValue({
    ...confirmed,
    revision: 2,
    folders: [{ ...confirmed.folders[0], name: "Edited" }],
  });
  await saveSessionFolders(cwd, [{ ...loadSessionFolders(cwd)[0], name: "Edited" }]);
  expect(fixture.request).toHaveBeenCalledTimes(1);
  expect(loadSessionFolders(cwd)[0].name).toBe("Edited");
  await expect(
    saveSessionFolders(cwd, [
      {
        ...loadSessionFolders(cwd)[0],
        sessionIds: ["session", "foreign"],
      },
    ]),
  ).rejects.toThrow("unavailable");
  expect(fixture.request).toHaveBeenCalledTimes(1);
});

it("reorders known pins even when the drag list includes a peer without a layout", async () => {
  fixture.request.mockResolvedValue({ ...confirmed, order: { pinned: ["a", "b"] } });
  await syncLayout(cwd, true);
  groupLayout(cwd, [other]);
  fixture.request.mockClear().mockResolvedValue({
    ...confirmed,
    revision: 2,
    order: { pinned: ["b", "a"] },
  });
  await saveSessionOrder(cwd, { pinned: ["b", "foreign", "a"] });
  expect(fixture.request).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(fixture.request.mock.calls)).not.toContain("foreign");
  expect(loadSessionOrder(cwd).pinned).toEqual(["b", "a"]);
});

it("checks both Hosts before writing a shared rename when one went offline", async () => {
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(cwd, true);
  fixture.request.mockResolvedValue({
    ...confirmed,
    folders: [{ ...confirmed.folders[0], sessionIds: ["foreign"] }],
  });
  await syncLayout(other, true);
  groupLayout(cwd, [other]);
  fixture.request.mockClear().mockImplementation(async (...args) => {
    if (args[5] === "other") throw new Error("offline");
    return confirmed;
  });
  await expect(
    saveSessionFolders(cwd, [{ ...loadSessionFolders(cwd)[0], name: "Edited" }]),
  ).rejects.toThrow("offline");
  expect(fixture.request.mock.calls.map((call) => call[1])).toEqual([
    "projects.sessionLayout.read",
    "projects.sessionLayout.read",
  ]);
  expect(loadSessionFolders(cwd)[0].name).toBe("Original");
});

it("creates an empty folder on the selected copy despite a trailing slash in its path", async () => {
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(cwd, true);
  groupLayout(cwd, [other]);
  const empty = { id: "new", name: "New", sessionIds: [] };
  fixture.request.mockClear().mockResolvedValue({
    ...confirmed,
    revision: 2,
    folders: [...confirmed.folders, empty],
  });
  await saveSessionFolders(cwd + "/", [...loadSessionFolders(cwd), { ...empty, collapsed: false }]);
  expect(fixture.request.mock.calls[0][2].gesture.edits).toContainEqual({
    kind: "create",
    folder: empty,
  });
  expect(loadSessionFolders(cwd)).toHaveLength(2);
});

it("keeps cross-machine drag positions while a new order on either Host still wins within its slots", async () => {
  const row = (id: string) => ({ id, name: id, sessionIds: [id] });
  const seed = (path: string, environmentId: string, ids: string[]) =>
    localStorage.setItem(
      cacheKey(path),
      JSON.stringify({
        environmentId,
        projectId: "project",
        revision: 2,
        folders: ids.map(row),
        order: { pinned: ids },
      }),
    );
  seed(cwd, "env", ["a", "b"]);
  seed(other, "other", ["c"]);
  groupLayout(cwd, [other]);
  const [a, b, c] = loadSessionFolders(cwd);
  await saveSessionFolders(cwd, [a, c, b], { pinned: ["c", "a", "b"] });
  expect(loadSessionFolders(cwd).map((entry) => entry.id)).toEqual(["a", "c", "b"]);
  expect(loadSessionOrder(cwd).pinned).toEqual(["c", "a", "b"]);
  expect(fixture.request).not.toHaveBeenCalled();
  seed(cwd, "env", ["b", "a"]);
  expect(loadSessionFolders(cwd).map((entry) => entry.id)).toEqual(["b", "c", "a"]);
  expect(loadSessionOrder(cwd).pinned).toEqual(["c", "b", "a"]);
});

it("queues an unsent chat, creates the requested folder first and files the bound id once", async () => {
  let stored = confirmed;
  fixture.request.mockImplementation(async (_machine, method, input: LayoutRequest) => {
    if (method.endsWith(".apply") && input.gesture.kind === "edit") {
      const layout = applyLayoutEdits(stored, input.gesture.edits);
      stored = { ...layout, revision: stored.revision + 1 };
    }
    return stored;
  });
  await syncLayout(cwd, false);
  fixture.request.mockClear();
  await placeOpenSessionInFolder(cwd, "draft", undefined, { kind: "existing", folderId: "folder" });
  expect(fixture.request).not.toHaveBeenCalled();
  await placeOpenSessionInFolder(cwd, "draft", undefined, { kind: "new", name: "Next" });
  expect(loadSessionFolders(cwd)[0].sessionIds).toEqual(["draft"]);
  expect(stored.folders[0].sessionIds).toEqual([]);
  fixture.bound = true;
  await syncLayout(cwd, false);
  await syncLayout(cwd, false);
  expect(stored.folders[0].sessionIds).toEqual(["bound"]);
  expect(JSON.stringify(fixture.request.mock.calls)).not.toContain('"draft"');
});

it("retires a bound draft after local or external folder deletion, but keeps it when a linked cache is incomplete or locked", async () => {
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(cwd, false);

  // Local deletion retires the draft immediately.
  await placeOpenSessionInFolder(cwd, "draft", undefined, { kind: "existing", folderId: "folder" });
  expect(draftPlacements(cwd)).toHaveLength(1);
  fixture.request.mockResolvedValue({ revision: 2, folders: [], order: {} });
  await saveSessionFolders(cwd, []);
  expect(draftPlacements(cwd)).toEqual([]);

  // External deletion retires the bound draft once all copies are unlocked and cached.
  fixture.request.mockResolvedValue(confirmed);
  localStorage.removeItem(cacheKey(cwd));
  await syncLayout(cwd, false);
  await placeOpenSessionInFolder(cwd, "draft", undefined, { kind: "existing", folderId: "folder" });
  fixture.bound = true;
  fixture.request.mockResolvedValue({ revision: 2, folders: [], order: {} });
  await syncLayout(cwd, false);
  expect(draftPlacements(cwd)).toEqual([]);

  // Incomplete linked cache (missing peer) preserves the bound draft.
  localStorage.setItem(
    cacheKey(other),
    JSON.stringify({
      environmentId: "other",
      projectId: "project",
      revision: 1,
      folders: [{ id: "peer-folder", name: "Peer", sessionIds: [] }],
      order: {},
    }),
  );
  groupLayout(cwd, [other]);
  fixture.bound = false;
  await placeOpenSessionInFolder(cwd, "draft", undefined, {
    kind: "existing",
    folderId: "peer-folder",
  });
  localStorage.removeItem(cacheKey(other));
  fixture.bound = true;
  await syncLayout(cwd, true);
  expect(draftPlacements(cwd)).toHaveLength(1);

  // Locked peer also prevents retiring the bound draft even if peer was previously cached without the folder.
  localStorage.setItem(
    cacheKey(other),
    JSON.stringify({
      environmentId: "other",
      projectId: "project",
      revision: 2,
      folders: [],
      order: {},
    }),
  );
  fixture.locked.add(other);
  await syncLayout(cwd, true);
  expect(draftPlacements(cwd)).toHaveLength(1);

  // Once the peer unlocks and confirms absence, the bound draft is retired.
  fixture.locked.delete(other);
  await syncLayout(cwd, true);
  expect(draftPlacements(cwd)).toEqual([]);
});

it("keeps a pending linked draft when linked=true runs before the project group copies are registered", async () => {
  const inactive = "remote://env/home/inactive";
  const inactivePeer = "remote://other/home/inactive";
  fixture.request.mockResolvedValue({ revision: 1, folders: [], order: {} });
  queueFolderDraft(inactive, "draft", "peer-folder");
  fixture.bound = true;

  // Startup legacy transfer runs syncLayout(inactive, true) before groupLayout registers all copies.
  await syncLayout(inactive, true);
  expect(draftPlacements(inactive)).toHaveLength(1);

  // Also keep the draft if groupLayout was initialized with only [cwd] while linked=true.
  groupLayout(inactive, []);
  await syncLayout(inactive, true);
  expect(draftPlacements(inactive)).toHaveLength(1);

  // Once the full linked group is registered and the peer confirms the folder is absent, retire it.
  localStorage.setItem(
    cacheKey(inactivePeer),
    JSON.stringify({
      environmentId: "other",
      projectId: "project",
      revision: 1,
      folders: [],
      order: {},
    }),
  );
  groupLayout(inactive, [inactivePeer]);
  await syncLayout(inactive, true);
  expect(draftPlacements(inactive)).toEqual([]);
});

it("retains the primary apply error when the follow-up receipt read also fails", async () => {
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(cwd, false);
  fixture.request.mockClear().mockImplementation(async (_machine, method) => {
    if (method.endsWith(".apply")) throw new Error("apply disk full");
    throw new Error("receipt read timed out");
  });
  const original = readOrganization(cwd)!;
  await expect(
    saveOrganization(
      cwd,
      original,
      { ...original, folders: [{ ...original.folders[0], name: "Renamed" }] },
      "rename-op",
    ),
  ).rejects.toThrow(/apply disk full.*receipt read timed out/);
});

it("keeps the legacy row on a lost reply, retries with the same identity and never imports again", async () => {
  const requests: LayoutRequest[] = [];
  let online = false;
  fixture.request.mockImplementation(async (_machine, method, input) => {
    if (method.endsWith(".apply")) requests.push(input);
    if (!online) throw new Error("offline");
    return confirmed;
  });
  await expect(syncLayout(cwd, false)).rejects.toThrow("offline");
  expect(JSON.parse(localStorage.getItem("bycoda.sessionFolders")!)[cwd]).toEqual([folder]);
  online = true;
  await syncLayout(cwd, false);
  await syncLayout(cwd, false);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0].gesture).toMatchObject({
    kind: "import",
    layout: { folders: confirmed.folders },
  });
  expect(readOrganization(cwd)?.folders[0]).toMatchObject({
    collapsed: true,
    sessionIds: ["session"],
  });
});

it("keeps collapse local and rolls an offline rename back to the confirmed cache", async () => {
  fixture.request.mockResolvedValue(confirmed);
  await syncLayout(cwd, false);
  fixture.request.mockClear().mockRejectedValue(new Error("offline"));
  const original = readOrganization(cwd)!;
  const expanded = { ...original, folders: [{ ...original.folders[0], collapsed: false }] };
  await saveOrganization(cwd, original, expanded, "collapse");
  expect(fixture.request).not.toHaveBeenCalled();
  await expect(
    saveOrganization(
      cwd,
      expanded,
      {
        ...expanded,
        folders: [{ ...expanded.folders[0], name: "Pending" }],
      },
      "rename",
    ),
  ).rejects.toThrow("offline");
  expect(readOrganization(cwd)).toEqual(expanded);
});

it("still sends a queued independent order edit after an earlier rename fails", async () => {
  let stored: SessionLayout & { revision: number } = {
    ...confirmed,
    order: { pinned: ["a", "b"] },
  };
  fixture.request.mockResolvedValue(stored);
  await syncLayout(cwd, false);

  let rejectRename!: (error: Error) => void;
  const renameGate = new Promise<never>((_resolve, reject) => {
    rejectRename = reject;
  });
  const applied: LayoutRequest[] = [];
  fixture.request.mockClear().mockImplementation(async (_machine, method, input) => {
    if (method.endsWith(".apply")) {
      const request = input as LayoutRequest;
      applied.push(request);
      if (request.operationId === "rename-a") return renameGate;
      if (request.gesture.kind === "edit") {
        const layout = applyLayoutEdits(stored, request.gesture.edits);
        stored = { ...layout, revision: stored.revision + 1 };
        return stored;
      }
    }
    if (input.operationId === "rename-a") return { ...stored, applied: false };
    return stored;
  });

  const initial = readOrganization(cwd)!;
  const renamed = {
    ...initial,
    folders: [{ ...initial.folders[0], name: "Failed rename" }],
  };
  const reordered = {
    ...renamed,
    order: { pinned: ["b", "a"] },
  };

  const renamePromise = saveOrganization(cwd, initial, renamed, "rename-a");
  const orderPromise = saveOrganization(cwd, renamed, reordered, "order-b");
  rejectRename(new Error("rename rejected"));

  await expect(renamePromise).rejects.toThrow("rename rejected");
  await expect(orderPromise).resolves.toBeUndefined();

  expect(applied.map((request) => request.operationId)).toEqual(["rename-a", "order-b"]);
  expect(applied[1].gesture).toMatchObject({
    kind: "edit",
    edits: [{ kind: "move", list: "pinned", ids: ["b"], before: "a" }],
  });
  expect(readOrganization(cwd)).toMatchObject({
    folders: [{ id: "folder", name: "Original", sessionIds: ["session"] }],
    order: { pinned: ["b", "a"] },
  });
});
