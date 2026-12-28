import type {
  LayoutEdit,
  LayoutFolder,
  SessionLayout,
} from "../../../shared/model/host-contracts/session-layout";
import type { SessionFolder } from "./sessionFolders";
import type { SessionOrder } from "./sessionOrder";

export function sharedLayout(folders: SessionFolder[], order: SessionOrder): SessionLayout {
  return { folders: folders.map(({ collapsed: _collapsed, ...folder }) => folder), order };
}

/** A server round-trip can reorder object keys without changing the reviewed state. */
export function layoutSignature(folders: SessionFolder[], order: SessionOrder) {
  return JSON.stringify(sharedLayout(folders, order), (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
}

/** Retain the longest subsequence already in order. Everything else moved relative to it. */
function moves(
  previous: string[],
  next: string[],
  list: "folders" | "members" | "loose" | "pinned",
  folderId?: string,
): LayoutEdit[] {
  const rank = new Map(previous.map((id, index) => [id, index]));
  const tails: number[] = [];
  const prior = new Map<number, number>();
  for (let i = 0; i < next.length; i++) {
    const value = rank.get(next[i]);
    if (value === undefined) continue;
    let left = 0,
      right = tails.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (rank.get(next[tails[mid]])! < value) left = mid + 1;
      else right = mid;
    }
    prior.set(i, tails[left - 1] ?? -1);
    tails[left] = i;
  }
  const stable = new Set<number>();
  for (let i = tails[tails.length - 1] ?? -1; i >= 0; i = prior.get(i)!) stable.add(i);
  const edits: LayoutEdit[] = [];
  let end = next.length;
  for (let i = end - 1; i >= -1; i--) {
    if (i >= 0 && !stable.has(i)) continue;
    if (i + 1 < end)
      edits.push({
        kind: "move",
        list,
        folderId,
        ids: next.slice(i + 1, end),
        before: next[end],
      });
    end = i;
  }
  return edits;
}

/** Diff the gesture's own before/after pair, never a snapshot downloaded after the click. */
export function layoutEdits(before: SessionLayout, next: SessionLayout): LayoutEdit[] {
  const edits: LayoutEdit[] = [];
  const old = new Map(before.folders.map((item) => [item.id, item]));
  const current = new Map(next.folders.map((item) => [item.id, item]));
  const assigned = new Set(next.folders.flatMap((folder) => folder.sessionIds));
  for (const item of before.folders) {
    if (!current.has(item.id)) {
      edits.push({ kind: "delete", id: item.id, knownIds: item.sessionIds });
      continue;
    }
    const loose = item.sessionIds.filter((id) => !assigned.has(id));
    if (loose.length)
      edits.push({ kind: "assign", folderId: null, from: item.id, sessionIds: loose });
  }
  for (const item of next.folders) {
    const original = old.get(item.id);
    if (!original) {
      edits.push({ kind: "create", folder: item });
      continue;
    }
    const fields: Extract<LayoutEdit, { kind: "set" }>["fields"] = {};
    for (const key of new Set([...Object.keys(original), ...Object.keys(item)]) as Set<
      keyof LayoutFolder
    >) {
      if (key === "id" || key === "sessionIds") continue;
      if (JSON.stringify(original[key]) !== JSON.stringify(item[key]))
        Reflect.set(fields, key, item[key] ?? null);
    }
    if (Object.keys(fields).length) edits.push({ kind: "set", id: item.id, fields });
    const members = new Set(original.sessionIds);
    const added = item.sessionIds.filter((id) => !members.has(id));
    if (added.length) edits.push({ kind: "assign", folderId: item.id, sessionIds: added });
    edits.push(...moves([...original.sessionIds, ...added], item.sessionIds, "members", item.id));
  }
  edits.push(
    ...moves(
      [...old.keys(), ...[...current.keys()].filter((id) => !old.has(id))],
      [...current.keys()],
      "folders",
    ),
  );
  for (const list of ["loose", "pinned"] as const) {
    const previous = before.order[list] ?? [];
    const wanted = next.order[list] ?? [];
    const kept = new Set(wanted);
    const removed = previous.filter((id) => !kept.has(id));
    if (removed.length) edits.push({ kind: "forget", list, ids: removed });
    edits.push(...moves(previous, wanted, list));
  }
  return edits;
}
