import type { HostSession } from "../../src/features/connections/model/protocol";
import { pathKey } from "../../src/shared/lib/paths";
import { ownedByOtherWork } from "../sessions/session-owner";
import type { HostStore } from "../store";
import { hasOperator } from "./operator-grant";

type Store = Pick<HostStore, "db">;
type ReadSession = (id: string) => Promise<HostSession>;

const FOLDER_CHANGES = new Set([
  "folderCreate",
  "folderName",
  "folderColor",
  "folderIcon",
  "folderBackground",
  "folderMove",
  "folderOrder",
  "sessionName",
  "sessionPin",
  "sessionMove",
  "folderSessions",
  "sessionOrder",
]);

function isCoveredSingleChange(change: unknown, projectCwd: string): boolean {
  if (!change || typeof change !== "object" || Array.isArray(change)) return false;
  const item = change as Record<string, unknown>;
  if (typeof item.kind !== "string" || !FOLDER_CHANGES.has(item.kind)) return false;
  if (item.targetProjectCwd !== undefined) {
    if (
      typeof item.targetProjectCwd !== "string" ||
      !projectCwd ||
      pathKey(item.targetProjectCwd) !== pathKey(projectCwd)
    )
      return false;
  }
  return true;
}

/** How to check again that Operator still covers an operation, by the exact input it approved. */
const approvals = new WeakMap<object, () => Promise<boolean>>();

/**
 * Whether Operator answers the approval for this exact operation. `principal` must be the object
 * the Host created for this request. The list is closed, so a new action keeps its approval.
 * Every check of the operation itself still runs. Anything uncertain is not covered, and the
 * owner is asked.
 */
export async function operatorCovers(
  store: Store,
  operation: { action: string; input: Record<string, unknown> },
  principal: object,
  source: HostSession,
  session: ReadSession,
): Promise<boolean> {
  if (!hasOperator(store, source, principal) || (await ownedByOtherWork(store, source)))
    return false;
  const { action, input } = operation;
  if (action !== "projects.organization.patch") return false;
  if (input.projectId !== undefined && input.projectId !== source.projectId) return false;
  const change = input.change as { kind?: unknown; changes?: unknown } | null | undefined;
  if (!change || typeof change !== "object" || Array.isArray(change)) return false;
  const projectCwd = source.session.cwd;
  if (change.kind === "batch") {
    if (
      !Array.isArray(change.changes) ||
      change.changes.length === 0 ||
      change.changes.length > 200 ||
      !change.changes.every((item) => isCoveredSingleChange(item, projectCwd))
    )
      return false;
  } else if (!isCoveredSingleChange(change, projectCwd)) {
    return false;
  }
  // The run may have stopped, or an agent's message may have joined it, while this waited.
  const still = async () => hasOperator(store, await session(source.session.id), principal);
  if (!(await still())) return false;
  approvals.set(input, still);
  return true;
}

/**
 * The check for carrying out an operation. If Operator approved it, Operator must still be on at
 * every step, up to the moment the desktop takes the folder change.
 */
export function withOperatorApproval(
  input: object,
  authorized: () => Promise<boolean>,
): () => Promise<boolean> {
  const still = approvals.get(input);
  return still ? async () => (await authorized()) && (await still()) : authorized;
}
