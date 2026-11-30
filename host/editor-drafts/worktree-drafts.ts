import { isEqualOrInside } from "../../src/shared/lib/paths";
import type { EditorDraftInventoryEntry } from "../../src/shared/model/host-contracts/editor-drafts";
import {
  canonicalWorkspaceDirectory,
  canonicalWorkspaceEntry,
} from "../workspaces/workspace-paths";
import type { EditorDrafts } from "./editor-drafts";

/** Why a removal stops while the Host still holds unsaved editor text under the folder. */
export const UNSAVED_EDITORS_MESSAGE =
  "Save or close unsaved files under this worktree before removing it.";

/**
 * The Host's unsaved, non-hidden editor drafts inside a worktree folder. Both sides match by the
 * spelling they were given and by their canonical one: git reports real paths, while a draft keeps
 * the spelling its project was opened with, such as a linked folder. This is the one filter behind
 * the `worktrees.sessions` read and every removal check.
 */
export async function unsavedDraftsInWorktree(
  drafts: Pick<EditorDrafts, "inventory">,
  path: string,
): Promise<EditorDraftInventoryEntry[]> {
  // An unreadable canonical spelling must not hide drafts: the given spelling still counts.
  const canonical = await canonicalWorkspaceEntry(path).catch(() => path);
  const inside = (file: string) => isEqualOrInside(file, canonical) || isEqualOrInside(file, path);
  const inventory = await drafts.inventory();
  const matches = await Promise.all(
    inventory.drafts.map(
      async ({ path: file }) =>
        inside(file) || inside(await canonicalWorkspaceDirectory(file).catch(() => file)),
    ),
  );
  return inventory.drafts.filter((_, index) => matches[index]);
}

/** Refuses while the Host holds unsaved editor text inside the folder. */
export async function assertNoUnsavedDrafts(
  drafts: Pick<EditorDrafts, "inventory">,
  path: string,
): Promise<void> {
  if ((await unsavedDraftsInWorktree(drafts, path)).length > 0)
    throw new Error(UNSAVED_EDITORS_MESSAGE);
}
