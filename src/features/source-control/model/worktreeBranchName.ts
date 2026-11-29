/** `by/<name>` for a user-chosen worktree branch name; null when nothing usable is left. */
export function namedWorktreeBranch(fragment: string): string | null {
  const clean = fragment
    .trim()
    .replace(/^(?:by|mc|bycoda)\/+/, "")
    .replace(/^\/+|\/+$/g, "");
  return clean ? `by/${clean}` : null;
}
