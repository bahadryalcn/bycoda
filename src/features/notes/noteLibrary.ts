import { projectDisplayNameFrom } from "../projects/public/projectNames";
import { looksLikeProject } from "../projects/public/recents";
import { loadTabGroupLabels } from "../workspace/public/tabGroups";
import { parentPath, pathKey, projectName } from "../../shared/lib/paths";
import { foldSearchText } from "../../shared/lib/searchFold";
import { noteSourceProject, type NoteMetadata } from "./notes";

export type NoteGrouping = "project" | "tag" | "none";
export type NoteSort = "updated" | "created" | "title";
export type NoteLibraryPreferences = { grouping: NoteGrouping; sort: NoteSort };
const PREFERENCES_KEY = "bycoda.notes.library.v1";

/** Use the same content timestamp for the row and its Updated ordering. The
 * mutation token may change for metadata-only writes and is not content age. */
export function noteLibraryDate(note: NoteMetadata, sort: NoteSort) {
  return sort === "created"
    ? { timestamp: note.createdAt, label: "Created" as const }
    : { timestamp: note.contentUpdatedAt ?? note.updatedAt, label: "Updated" as const };
}

/** Summaries intentionally contain only a short preview. A native full-body
 * search match can be real even when neither visible title nor preview matches.
 * This reports where to explain/reveal the match without fetching each body. */
export function noteLibraryMatchLocation(
  note: NoteMetadata & { preview?: string; body?: string },
  query: string,
  bodyMatches?: ReadonlySet<string>,
): "title" | "preview" | "content" | "metadata" | null {
  const needle = foldSearchText(query.trim());
  if (!needle) return null;
  const matches = (text: string | undefined) =>
    text ? foldSearchText(text).includes(needle) : false;
  if (matches(note.title)) return "title";
  if (matches(note.preview)) return "preview";
  if (matches(note.body)) return "content";
  if ([note.slug, note.sourceCwd ?? "", ...note.tags.map((value) => `#${value}`)].some(matches))
    return "metadata";
  return bodyMatches?.has(note.id) ? "content" : null;
}

export function loadNoteLibraryPreferences(): NoteLibraryPreferences {
  try {
    const value = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "null");
    return {
      grouping: ["project", "tag", "none"].includes(value?.grouping) ? value.grouping : "project",
      sort: ["updated", "created", "title"].includes(value?.sort) ? value.sort : "updated",
    };
  } catch {
    return { grouping: "project", sort: "updated" };
  }
}

export function saveNoteLibraryPreferences(value: NoteLibraryPreferences) {
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(value));
  } catch {
    // Browsing and editing still work if storage is unavailable.
  }
}

export function noteProjectKey(note: NoteMetadata) {
  return note.sourceCwd && looksLikeProject(note.sourceCwd) ? pathKey(note.sourceCwd) : "";
}

export function noteLibraryProjects(notes: readonly NoteMetadata[], labels = loadTabGroupLabels()) {
  const projects = new Map<string, { key: string; path: string; name: string; count: number }>();
  for (const note of notes) {
    const key = noteProjectKey(note);
    if (!key) continue;
    const project = projects.get(key);
    if (project) project.count += 1;
    else
      projects.set(key, {
        key,
        path: note.sourceCwd!,
        name: projectDisplayNameFrom(note.sourceCwd!, labels),
        count: 1,
      });
  }
  return [...projects.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
  );
}

export function filterNoteLibrary<NoteItem extends NoteMetadata>(
  notes: readonly NoteItem[],
  {
    query,
    project,
    tag,
    sort,
    bodyMatches,
  }: {
    query: string;
    project: string | null;
    tag: string | null;
    sort: NoteSort;
    bodyMatches?: ReadonlySet<string>;
  },
) {
  const needle = foldSearchText(query.trim());
  return notes
    .filter((note) => {
      if (project !== null && noteProjectKey(note) !== project) return false;
      if (tag !== null && !note.tags.includes(tag)) return false;
      return (
        !needle ||
        bodyMatches?.has(note.id) ||
        [
          note.title,
          "body" in note && typeof note.body === "string" ? note.body : "",
          "preview" in note && typeof note.preview === "string" ? note.preview : "",
          note.slug,
          note.sourceCwd ?? "",
          ...note.tags.map((value) => `#${value}`),
        ].some((value) => foldSearchText(value).includes(needle))
      );
    })
    .sort((a, b) => {
      const order =
        sort === "title"
          ? a.title.localeCompare(b.title)
          : noteLibraryDate(b, sort).timestamp - noteLibraryDate(a, sort).timestamp;
      return order || a.id.localeCompare(b.id);
    });
}

export type NoteLibraryGroup<NoteItem extends NoteMetadata = NoteMetadata> = {
  key: string;
  label: string;
  path?: string;
  notes: NoteItem[];
};
export function groupNoteLibrary<NoteItem extends NoteMetadata>(
  notes: NoteItem[],
  grouping: NoteGrouping,
  labels?: Record<string, string>,
): NoteLibraryGroup<NoteItem>[] {
  if (grouping === "none") return [{ key: "all", label: "", notes }];
  const projectLabels = grouping === "project" ? (labels ?? loadTabGroupLabels()) : undefined;
  const groups = new Map<string, NoteLibraryGroup<NoteItem>>();
  for (const note of notes) {
    const entries =
      grouping === "project"
        ? [
            {
              key: `project:${noteProjectKey(note)}`,
              label: noteSourceProject(note.sourceCwd, projectLabels) ?? "",
              path: note.sourceCwd,
            },
          ]
        : (note.tags.length ? note.tags : [""]).map((tag) => ({
            key: `tag:${tag}`,
            label: tag ? `#${tag}` : "",
            path: undefined,
          }));
    for (const entry of entries) {
      const group = groups.get(entry.key);
      if (group) group.notes.push(note);
      else groups.set(entry.key, { ...entry, notes: [note] });
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(!a.label) - Number(!b.label) ||
      a.label.localeCompare(b.label) ||
      a.key.localeCompare(b.key),
  );
}

/**
 * Parent folder names that tell apart groups sharing one visible label (several checkouts called
 * "Harbor QA"). A group with a unique label, or without a path, has no entry.
 */
export function noteGroupDisambiguation(
  groups: readonly { key: string; label: string; path?: string }[],
): Map<string, string> {
  const counts = new Map<string, number>();
  for (const group of groups) {
    if (group.label && group.path) counts.set(group.label, (counts.get(group.label) ?? 0) + 1);
  }
  const result = new Map<string, string>();
  for (const group of groups) {
    if (!group.path || (counts.get(group.label) ?? 0) < 2) continue;
    const parent = projectName(parentPath(group.path));
    if (parent && parent !== "/") result.set(group.key, parent);
  }
  return result;
}
