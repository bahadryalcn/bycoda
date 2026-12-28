import type { LayoutEdit, LayoutFolder, SessionLayout } from "./host-contracts/session-layout";
import { isHexColor } from "../lib/colorUtils";

export function validateLayout(layout: SessionLayout) {
  const folders = new Map(layout.folders.map((folder) => [folder.id, folder]));
  if (folders.size !== layout.folders.length) throw new Error("Duplicate folder");
  const members = new Set<string>();
  for (const folder of layout.folders) {
    if (!folder.name.trim() || /[\0\r\n]/.test(folder.name)) throw new Error("Invalid folder name");
    if (
      (folder.customColor && !isHexColor(folder.customColor)) ||
      (folder.background && !isHexColor(folder.background.color))
    )
      throw new Error("Invalid folder color");
    let parent = folder.parentId;
    for (let depth = 1; parent; depth++) {
      if (depth >= 4 || !folders.has(parent)) throw new Error("Invalid folder nesting");
      parent = folders.get(parent)?.parentId;
    }
    for (const id of folder.sessionIds) {
      if (members.has(id)) throw new Error("Duplicate folder membership");
      members.add(id);
    }
  }
  return layout;
}

/** Base order and membership win. Resolve parents after matching, including forward references. */
export function mergeLayouts(base: SessionLayout, extra: SessionLayout) {
  const layout = structuredClone(base);
  const aliases = new Map<string, string>();
  const added: LayoutFolder[] = [];
  const used = new Set(layout.folders.flatMap((folder) => folder.sessionIds));
  const original = new Map(layout.folders.map((folder) => [folder.id, folder]));
  const incomingIds = new Set(extra.folders.map((folder) => folder.id));
  const nameKey = (name: string, parent?: string) =>
    JSON.stringify([parent, name.trim().toLowerCase()]);
  const available = new Map<string, string[]>();
  // Reserve exact ids before matching names. One base sibling can absorb one incoming sibling.
  for (const folder of layout.folders) {
    if (incomingIds.has(folder.id)) {
      aliases.set(folder.id, folder.id);
      continue;
    }
    const key = nameKey(folder.name, folder.parentId);
    const ids = available.get(key) ?? [];
    ids.push(folder.id);
    available.set(key, ids);
  }
  // An incoming child can precede its parent in the flat display order.
  for (let depth = 0; depth < 4 && aliases.size < incomingIds.size; depth++) {
    for (const { id, name, parentId } of extra.folders) {
      if (aliases.has(id)) continue;
      if (parentId && incomingIds.has(parentId) && !aliases.has(parentId)) continue;
      const parent = parentId && (aliases.get(parentId) ?? parentId);
      aliases.set(id, available.get(nameKey(name, parent))?.shift() ?? id);
    }
  }
  for (const incoming of extra.folders) {
    const match = original.get(aliases.get(incoming.id) ?? incoming.id);
    const target = match ?? { ...incoming, sessionIds: [] as string[] };
    aliases.set(incoming.id, target.id);
    if (!match) {
      layout.folders.push(target);
      added.push(target);
    }
    for (const id of incoming.sessionIds) {
      if (used.has(id)) continue;
      used.add(id);
      target.sessionIds.push(id);
    }
  }
  for (const folder of added) {
    if (folder.parentId) folder.parentId = aliases.get(folder.parentId) ?? folder.parentId;
    // Matching a parent by name can make a formerly valid chain cyclic or too deep.
    if (folder.parentId) {
      let parent: string | undefined = folder.parentId;
      for (let depth = 1; parent; depth++) {
        const next = layout.folders.find((entry) => entry.id === parent);
        if (!next || depth >= 4 || next === folder) {
          delete folder.parentId;
          break;
        }
        parent = next.parentId;
      }
    }
  }
  for (const list of ["loose", "pinned"] as const) {
    if (extra.order[list])
      layout.order[list] = [...new Set([...(layout.order[list] ?? []), ...extra.order[list]])];
  }
  return { layout, aliases };
}

function moved<T>(rows: T[], key: (item: T) => string, ids: string[], before?: string): T[] {
  const index = new Map(rows.map((row) => [key(row), row]));
  const selected = new Set(ids);
  const rest = rows.filter((row) => !selected.has(key(row)));
  const at = before ? rest.findIndex((row) => key(row) === before) : rest.length;
  if (at < 0 || ids.some((id) => !index.has(id))) throw new Error("List changed during move");
  return [...rest.slice(0, at), ...[...selected].map((id) => index.get(id)!), ...rest.slice(at)];
}

/** Replay only the fields, memberships and relative moves touched by this gesture. */
export function applyLayoutEdits(current: SessionLayout, edits: LayoutEdit[]): SessionLayout {
  const layout = structuredClone(current);
  function folder(id?: string) {
    const found = layout.folders.find((entry) => entry.id === id);
    if (!found) throw new Error("Folder changed or was removed");
    return found;
  }
  function detach(ids: string[]) {
    const selected = new Set(ids);
    for (const item of layout.folders)
      item.sessionIds = item.sessionIds.filter((id) => !selected.has(id));
  }
  for (const edit of edits) {
    switch (edit.kind) {
      case "create":
        detach(edit.folder.sessionIds);
        layout.folders.push(structuredClone(edit.folder));
        break;
      case "delete": {
        const removed = folder(edit.id);
        const known = edit.knownIds && new Set(edit.knownIds);
        if (known && removed.sessionIds.some((id) => !known.has(id)))
          throw new Error("Folder gained conversations during the move");
        layout.folders = layout.folders.filter((item) => item !== removed);
        for (const item of layout.folders)
          if (item.parentId === edit.id) item.parentId = removed.parentId;
        break;
      }
      case "set": {
        const item = folder(edit.id);
        for (const [key, value] of Object.entries(edit.fields)) {
          if (value == null) Reflect.deleteProperty(item, key);
          else Reflect.set(item, key, value);
        }
        break;
      }
      case "assign":
        if (edit.from) {
          const source = folder(edit.from);
          const leaving = new Set(edit.sessionIds);
          source.sessionIds = source.sessionIds.filter((id) => !leaving.has(id));
        } else detach(edit.sessionIds);
        if (edit.folderId) folder(edit.folderId).sessionIds.push(...new Set(edit.sessionIds));
        break;
      case "forget": {
        const remove = new Set(edit.ids);
        layout.order[edit.list] = layout.order[edit.list]?.filter((id) => !remove.has(id));
        break;
      }
      case "move":
        if (edit.list === "folders") {
          layout.folders = moved(layout.folders, (item) => item.id, edit.ids, edit.before);
        } else if (edit.list === "members") {
          const item = folder(edit.folderId);
          item.sessionIds = moved(item.sessionIds, (id) => id, edit.ids, edit.before);
        } else {
          const base = [...new Set([...(layout.order[edit.list] ?? []), ...edit.ids])];
          layout.order[edit.list] = moved(base, (id) => id, edit.ids, edit.before);
        }
        break;
    }
  }
  return validateLayout(layout);
}
