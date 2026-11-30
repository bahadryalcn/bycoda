import { isEqualOrInside } from "../../src/shared/lib/paths";
import type { EditorDraftInventoryEntry } from "../../src/shared/model/host-contracts/editor-drafts";
import { canonicalWorkspaceEntry } from "../workspaces/workspace-paths";
import type { EditorDrafts } from "./editor-drafts";

/** Why a removal stops while the Host still holds unsaved editor text under the folder. */
export const UNSAVED_EDITORS_MESSAGE =
  "Save or close unsaved files under this worktree before removing it.";

/**
 * The Host's unsaved, non-hidden editor drafts inside a worktree folder, matched by the folder's
 * canonical spelling and by the spelling the caller used. This is the one filter behind the
 * `worktrees.sessions` read and every removal check.
 */
export async function unsavedDraftsInWorktree(
  drafts: Pick<EditorDrafts, "inventory">,
  path: string,
): Promise<EditorDraftInventoryEntry[]> {
  // An unreadable canonical spelling must not hide drafts: the caller's own spelling still counts.
  const canonical = await canonicalWorkspaceEntry(path).catch(() => path);
  const inventory = await drafts.inventory();
  return inventory.drafts.filter(
    (draft) => isEqualOrInside(draft.path, canonical) || isEqualOrInside(draft.path, path),
  );
}

/** Refuses while the Host holds unsaved editor text inside the folder. */
export async function assertNoUnsavedDrafts(
  drafts: Pick<EditorDrafts, "inventory">,
  path: string,
): Promise<void> {
  if ((await unsavedDraftsInWorktree(drafts, path)).length > 0)
    throw new Error(UNSAVED_EDITORS_MESSAGE);
}
