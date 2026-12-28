import { createHash } from "node:crypto";
import type { HostStore } from "../store";
import {
  SessionLayoutSchema,
  type SessionLayout,
  type LayoutRequest,
  type LayoutResult,
} from "../../src/shared/model/host-contracts/session-layout";
import {
  applyLayoutEdits,
  mergeLayouts,
  validateLayout,
} from "../../src/shared/model/sessionLayout";

const recordKey = (project: string) => "sessionLayout:" + project;
const receiptKey = (project: string, operation: string) =>
  "sessionLayoutReceipt:" + JSON.stringify([project, operation]);

const layoutListeners = new WeakMap<HostStore, Set<() => void>>();

export function subscribeLayoutChanges(store: HostStore, listener: () => void) {
  const listeners = layoutListeners.get(store) ?? new Set<() => void>();
  listeners.add(listener);
  layoutListeners.set(store, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) layoutListeners.delete(store);
  };
}

async function get(store: HostStore, key: string) {
  const row = await store.db.prepare("SELECT value FROM host_settings WHERE key=?").get(key);
  return row ? String(row.value) : undefined;
}

async function put(store: HostStore, key: string, value: string) {
  await store.db
    .prepare(
      "INSERT INTO host_settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
    .run(key, value);
}

type RecordState = { revision: number; layout: SessionLayout; baseReceived: boolean };

export function decode(value?: string): RecordState {
  if (!value) return { revision: 0, layout: { folders: [], order: {} }, baseReceived: false };
  const parsed = JSON.parse(value) as RecordState;
  if (!Number.isSafeInteger(parsed.revision) || typeof parsed.baseReceived !== "boolean")
    throw new Error("Invalid session layout record");
  return { ...parsed, layout: validateLayout(SessionLayoutSchema.parse(parsed.layout)) };
}

export async function readLayout(
  store: HostStore,
  projectId: string,
  operationId?: string,
): Promise<LayoutResult> {
  await store.ready;
  const { id } = await store.canonicalProject(projectId);
  return store.db.readScope(async () => {
    const { revision, layout } = decode(await get(store, recordKey(id)));
    return {
      ...layout,
      revision,
      ...(operationId ? { applied: !!(await get(store, receiptKey(id, operationId))) } : {}),
    };
  });
}

/** Linked legacy rows contain conversations from several machines. Only claim our own. */
export function ownedLayout(
  layout: SessionLayout,
  owned: Set<string>,
  linked: boolean,
): SessionLayout {
  const folders = layout.folders.map((folder) => ({
    ...folder,
    sessionIds: folder.sessionIds.filter((id) => owned.has(id)),
  }));
  const keep = new Set(
    folders
      .filter(
        (folder) =>
          !linked ||
          folder.sessionIds.length ||
          folder.keepEmpty ||
          !layout.folders.find((item) => item.id === folder.id)?.sessionIds.length,
      )
      .map((folder) => folder.id),
  );
  for (let depth = 0; depth < 4; depth++)
    for (const folder of folders)
      if (keep.has(folder.id) && folder.parentId) keep.add(folder.parentId);
  const order: SessionLayout["order"] = {};
  for (const list of ["loose", "pinned"] as const)
    if (layout.order[list]) order[list] = layout.order[list].filter((id) => owned.has(id));
  return { folders: folders.filter((folder) => keep.has(folder.id)), order };
}

type AgentPlacement = { kind: "place"; sessionId: string; name: string; folderId: string };
type Gesture = LayoutRequest["gesture"] | AgentPlacement;

export async function commitLayout(
  store: HostStore,
  projectId: string,
  operationId: string,
  gesture: Gesture,
  local: boolean,
  authorize: () => Promise<void>,
): Promise<LayoutResult> {
  await store.ready;
  const { id } = await store.canonicalProject(projectId);
  const key = recordKey(id);
  const receipt = receiptKey(id, operationId);
  const signature = createHash("sha256").update(JSON.stringify(gesture)).digest("hex");
  return store.transaction(async () => {
    const state = decode(await get(store, key));
    const prior = await get(store, receipt);
    if (prior) {
      if (prior !== signature) throw new Error("Operation id was reused with different input");
      await authorize();
      return { ...state.layout, revision: state.revision, applied: true };
    }
    const projectIds = await store.projectFolderIds(projectId);
    const rows = await store.db
      .prepare("SELECT id FROM session_state WHERE project_id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(projectIds));
    const owned = new Set(rows.map((row) => String(row.id)));
    if (gesture.kind === "import") {
      const incoming = ownedLayout(gesture.layout, owned, gesture.linked && !local);
      // The machine running the Host wins even when a remote desktop connected first.
      if (local && !state.baseReceived) {
        state.layout = mergeLayouts(
          mergeLayouts({ folders: [], order: {} }, incoming).layout,
          state.layout,
        ).layout;
        state.baseReceived = true;
      } else state.layout = mergeLayouts(state.layout, incoming).layout;
    } else if (gesture.kind === "place") {
      if (!owned.has(gesture.sessionId)) throw new Error("Conversation is not in the project");
      const existing = state.layout.folders.find((folder) =>
        folder.sessionIds.includes(gesture.sessionId),
      );
      if (!existing) {
        const target = namedFolder(state.layout, gesture.name);
        state.layout = applyLayoutEdits(state.layout, [
          target
            ? { kind: "assign", folderId: target.id, sessionIds: [gesture.sessionId] }
            : {
                kind: "create",
                folder: {
                  id: gesture.folderId,
                  name: gesture.name,
                  sessionIds: [gesture.sessionId],
                },
              },
        ]);
      }
    } else {
      const before = state.layout;
      state.layout = applyLayoutEdits(before, gesture.edits);
      // Old references can outlive a deletion; no gesture may introduce a foreign one.
      const members = (layout: SessionLayout) => [
        ...layout.folders.flatMap((folder) => folder.sessionIds),
        ...(layout.order.loose ?? []),
        ...(layout.order.pinned ?? []),
      ];
      const known = new Set([...owned, ...members(before)]);
      if (members(state.layout).some((member) => !known.has(member)))
        throw new Error("Conversation is not in the project");
    }
    state.layout = validateLayout(SessionLayoutSchema.parse(state.layout));
    state.revision++;
    await authorize();
    await put(store, key, JSON.stringify(state));
    await put(store, receipt, signature);
    store.afterCommit(() => {
      for (const listener of layoutListeners.get(store) ?? []) listener();
    });
    return { ...state.layout, revision: state.revision, applied: true };
  }, "critical");
}

function namedFolder(layout: SessionLayout, name: string) {
  const ordered: SessionLayout["folders"] = [];
  const visit = (item: SessionLayout["folders"][number]) => {
    ordered.push(item);
    for (const folder of layout.folders) if (folder.parentId === item.id) visit(folder);
  };
  for (const pinned of [true, false])
    for (const folder of layout.folders)
      if (!folder.parentId && !!folder.pinned === pinned) visit(folder);
  return (
    ordered.find((item) => item.name === name) ??
    ordered.find((item) => item.name.toLowerCase() === name.toLowerCase())
  );
}
