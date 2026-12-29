import { isTauri } from "@tauri-apps/api/core";
import { pathKey } from "../../../shared/lib/paths";
import { normalizeProjectPath, sameProjectPath } from "../../projects/public/recents";
import { savedRowPath } from "../../projects/public/projectRepositories";
import { isProjectLocked } from "../../group-lock/public/projectLock";
import type {
  LayoutResult,
  SessionLayout,
} from "../../../shared/model/host-contracts/session-layout";
import { SessionLayoutResultSchema } from "../../../shared/model/host-contracts/session-layout";
import { mergeLayouts, validateLayout } from "../../../shared/model/sessionLayout";
import type { SessionFolder } from "./sessionFolders";
import type { SessionOrder } from "./sessionOrder";
import { sharedLayout } from "./sessionOrganizationEdits";

export const cachePrefix = "bycoda.sessionFolders.host.v1:";
const handoverPrefix = "bycoda.layoutHandover:";
export const handoverKey = (environment: string, path: string, legacyKey: string) =>
  handoverPrefix + JSON.stringify([environment, pathKey(path), legacyKey]);
const collapsePrefix = "bycoda.sessionFolders.collapsed:";
const draftPrefix = "bycoda.sessionFolders.drafts:";
const displayPrefix = "bycoda.sessionFolders.display:";
export const folderChange = "bycoda:session-folders-change";
const groups = new Map<string, string[]>();
const pending = new Map<string, { folders: SessionFolder[]; order: SessionOrder }>();
export const rowKey = (path: string) => normalizeProjectPath(savedRowPath(path));
export const cacheKey = (path: string) => cachePrefix + normalizeProjectPath(path);
const legacyOwners = new Set<string>();
export const nativeLayout = (cwd?: string) =>
  typeof window !== "undefined" && isTauri() && (!cwd || !legacyOwners.has(pathKey(cwd)));

/** Only an actual capability answer can select local storage. A failed probe is offline. */
export function setLayoutSupport(cwd: string, supported: boolean) {
  const key = pathKey(cwd);
  if (legacyOwners.has(key) === !supported) return;
  if (supported) legacyOwners.delete(key);
  else legacyOwners.add(key);
  announceLayout(cwd);
}
export const hasRegisteredGroup = (cwd: string) => groups.has(rowKey(cwd));
export const allGroupPaths = (cwd: string) => groups.get(rowKey(cwd)) ?? [cwd];
export const groupPaths = (cwd: string) =>
  allGroupPaths(cwd).filter((path) => !isProjectLocked(path));

export function announceLayout(cwd: string) {
  window.dispatchEvent(new CustomEvent(folderChange, { detail: { cwd: rowKey(cwd) } }));
  window.dispatchEvent(new Event("bycoda:session-organization-change"));
}

export function groupLayout(cwd: string, copies: readonly string[]) {
  const paths = [cwd, ...copies.filter((copy) => !sameProjectPath(copy, cwd))];
  groups.set(rowKey(cwd), paths);
  announceLayout(cwd);
  return paths;
}

export type CachedRecord = LayoutResult & { environmentId: string; projectId: string };
export function cachedCopy(cwd: string): CachedRecord | undefined {
  if (legacyOwners.has(pathKey(cwd))) return;
  try {
    const raw = localStorage.getItem(cacheKey(cwd));
    if (!raw) return;
    const { environmentId, projectId, ...value } = JSON.parse(raw);
    if (typeof environmentId !== "string" || typeof projectId !== "string") return;
    const result = SessionLayoutResultSchema.parse(value);
    validateLayout(result);
    return { environmentId, projectId, ...result };
  } catch {
    // A damaged cache is replaceable by the next authoritative read.
    return;
  }
}

type DisplayOrder = { folders?: string[]; pinned?: string[] };

function displayOrder(cwd: string): DisplayOrder {
  try {
    const value = JSON.parse(localStorage.getItem(displayPrefix + rowKey(cwd)) ?? "{}");
    return {
      folders: Array.isArray(value.folders) ? value.folders : undefined,
      pinned: Array.isArray(value.pinned) ? value.pinned : undefined,
    };
  } catch {
    return {};
  }
}

/** Save interleaving only. Each owner's current rows fill its slots in authoritative order. */
function interleave<T>(
  items: T[],
  key: (item: T) => string,
  owners: Map<string, string>,
  ids?: string[],
) {
  if (!ids?.length) return items;
  const slots = new Set(ids.filter((id) => owners.has(id)));
  const queues = new Map<string, T[]>();
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    const id = key(item);
    if (!slots.has(id)) continue;
    const owner = owners.get(id)!;
    const queue = queues.get(owner) ?? [];
    queue.push(item);
    queues.set(owner, queue);
  }
  const order = slots.values();
  return items.map((item) => {
    if (!slots.has(key(item))) return item;
    const slot = order.next();
    if (slot.done) return item;
    return queues.get(owners.get(slot.value)!)?.pop() ?? item;
  });
}

function saveDisplayOrder(cwd: string, before: SessionLayout, next: SessionLayout) {
  const order = displayOrder(cwd);
  const folders = next.folders.map((folder) => folder.id);
  const pinned = next.order.pinned ?? [];
  let changed = false;
  if (JSON.stringify(folders) !== JSON.stringify(before.folders.map((folder) => folder.id))) {
    order.folders = folders;
    changed = true;
  }
  if (JSON.stringify(pinned) !== JSON.stringify(before.order.pinned ?? [])) {
    order.pinned = pinned;
    changed = true;
  }
  if (changed) localStorage.setItem(displayPrefix + rowKey(cwd), JSON.stringify(order));
}

export function combinedLayout(paths: string[]) {
  let layout: SessionLayout | undefined;
  const aliases = new Map<string, Map<string, string>>();
  const records = paths.map((path) => ({ path, record: cachedCopy(path) }));
  records.sort((a, b) => {
    const left = a.record?.environmentId ?? "";
    const right = b.record?.environmentId ?? "";
    return left < right ? -1 : left > right ? 1 : 0;
  });
  for (const { path, record } of records) {
    if (!record) continue;
    const own = { folders: record.folders, order: record.order };
    if (!layout) {
      layout = own;
      aliases.set(path, new Map(own.folders.map((item) => [item.id, item.id])));
    } else {
      const merged = mergeLayouts(layout, own);
      layout = merged.layout;
      aliases.set(path, merged.aliases);
    }
  }
  if (layout && aliases.size > 1) {
    const order = displayOrder(paths[0]);
    const folderOwners = new Map<string, string>();
    const pinOwners = new Map<string, string>();
    for (const { path, record } of records) {
      for (const id of aliases.get(path)?.values() ?? [])
        if (!folderOwners.has(id)) folderOwners.set(id, path);
      for (const id of record?.order.pinned ?? []) if (!pinOwners.has(id)) pinOwners.set(id, path);
    }
    layout.folders = interleave(layout.folders, (item) => item.id, folderOwners, order.folders);
    if (layout.order.pinned)
      layout.order.pinned = interleave(layout.order.pinned, (id) => id, pinOwners, order.pinned);
  }
  return { layout, aliases };
}

function collapsed(cwd: string): Record<string, boolean> {
  try {
    const parsed = JSON.parse(localStorage.getItem(collapsePrefix + rowKey(cwd)) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

type DraftPlacement = { sessionId: string; folderId: string; operationId: string };
export function draftPlacements(cwd: string): DraftPlacement[] {
  try {
    const items = JSON.parse(localStorage.getItem(draftPrefix + rowKey(cwd)) ?? "[]");
    return Array.isArray(items)
      ? items.filter(
          (item) =>
            item &&
            typeof item.sessionId === "string" &&
            typeof item.folderId === "string" &&
            typeof item.operationId === "string",
        )
      : [];
  } catch {
    return [];
  }
}

/** A new tab has no Host session yet. Never send its shell id as a member. */
export function queueFolderDraft(cwd: string, sessionId: string, folderId: string) {
  const items = draftPlacements(cwd).filter((item) => item.sessionId !== sessionId);
  items.push({ sessionId, folderId, operationId: crypto.randomUUID() });
  localStorage.setItem(draftPrefix + rowKey(cwd), JSON.stringify(items));
  announceLayout(cwd);
}

export function finishFolderDraft(cwd: string, operationId: string) {
  const items = draftPlacements(cwd).filter((item) => item.operationId !== operationId);
  localStorage.setItem(draftPrefix + rowKey(cwd), JSON.stringify(items));
  announceLayout(cwd);
}

export function readOrganization(cwd: string, single = false) {
  if (!nativeLayout(cwd) || !cwd || cwd === "~") return;
  try {
    const overlay = !single && pending.get(rowKey(cwd));
    if (overlay) return structuredClone(overlay);
    const { layout } = combinedLayout(single ? [cwd] : groupPaths(cwd));
    if (!layout) return;
    if (!single) {
      for (const { sessionId, folderId } of draftPlacements(cwd)) {
        if (layout.folders.some((item) => item.sessionIds.includes(sessionId))) continue;
        layout.folders.find((item) => item.id === folderId)?.sessionIds.push(sessionId);
      }
    }
    const flags = collapsed(cwd);
    return {
      order: layout.order,
      folders: layout.folders.map((item) => ({
        ...item,
        collapsed: !single && flags[item.id] === true,
      })),
    };
  } catch {
    return;
  }
}

export function saveCollapse(cwd: string, folders: SessionFolder[], initial = false) {
  const key = collapsePrefix + rowKey(cwd);
  const flags = collapsed(cwd);
  let changed = false;
  for (const item of folders) {
    if (
      (initial && Object.prototype.hasOwnProperty.call(flags, item.id)) ||
      flags[item.id] === item.collapsed
    )
      continue;
    flags[item.id] = item.collapsed;
    changed = true;
  }
  if (changed) localStorage.setItem(key, JSON.stringify(flags));
}

const writes = new Map<string, Promise<void>>();
export function saveOrganization(
  cwd: string,
  before: { folders: SessionFolder[]; order: SessionOrder },
  next: { folders: SessionFolder[]; order: SessionOrder },
  operationId = crypto.randomUUID() as string,
): Promise<void> {
  const key = rowKey(cwd);
  const from = sharedLayout(before.folders, before.order);
  const to = sharedLayout(next.folders, next.order);
  for (const draft of draftPlacements(cwd)) {
    const destination = to.folders.find((item) => item.sessionIds.includes(draft.sessionId));
    if (!destination) finishFolderDraft(cwd, draft.operationId);
    else if (destination.id !== draft.folderId)
      queueFolderDraft(cwd, draft.sessionId, destination.id);
    for (const layout of [from, to])
      for (const folder of layout.folders)
        folder.sessionIds = folder.sessionIds.filter((id) => id !== draft.sessionId);
  }
  saveCollapse(cwd, next.folders);
  if (JSON.stringify(from) === JSON.stringify(to)) {
    if (pending.has(key)) pending.set(key, next);
    announceLayout(cwd);
    return Promise.resolve();
  }
  const paths = groupPaths(cwd);
  if (!paths.some((path) => sameProjectPath(path, cwd)))
    return Promise.reject(new Error("Project is locked"));
  pending.set(key, next);
  announceLayout(cwd);
  const result = (writes.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const { writeLayout } = await import("./sessionOrganizationHost");
      await writeLayout(cwd, paths, from, to, operationId, next.folders);
      if (paths.length > 1 && nativeLayout(cwd)) saveDisplayOrder(cwd, from, to);
    })
    .finally(() => {
      if (writes.get(key) !== result) return;
      writes.delete(key);
      pending.delete(key);
      announceLayout(cwd);
    });
  writes.set(key, result);
  return result;
}

export function rebaseOrganizationCache(from: string, to: string) {
  for (const prefix of [cachePrefix, collapsePrefix, draftPrefix, displayPrefix]) {
    const raw = localStorage.getItem(prefix + from);
    if (!raw || localStorage.getItem(prefix + to)) continue;
    localStorage.setItem(prefix + to, raw);
    localStorage.removeItem(prefix + from);
  }
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const marker = localStorage.key(i);
    if (!marker?.startsWith(handoverPrefix)) continue;
    try {
      const [environment, path, legacy] = JSON.parse(marker.slice(handoverPrefix.length));
      if (path !== pathKey(from) && legacy !== from) continue;
      const updated = handoverKey(
        environment,
        path === pathKey(from) ? to : path,
        legacy === from ? to : legacy,
      );
      if (!localStorage.getItem(updated))
        localStorage.setItem(updated, localStorage.getItem(marker)!);
    } catch {
      // An unreadable marker cannot establish handover for another project.
    }
  }
}
