import { isAbsolute } from "node:path";
import {
  ORCHESTRATION_RUNS_LOAD_METHOD,
  ORCHESTRATION_RUNS_SAVE_METHOD,
  OrchestrationRunsLoadParamsSchema,
  OrchestrationRunsSaveParamsSchema,
} from "../../src/shared/model/host-contracts/orchestration-runs";
import {
  SESSIONS_IMPORT_KEYS_METHOD,
  SESSIONS_IMPORT_METHOD,
  SessionsImportKeysParamsSchema,
  SessionsImportParamsSchema,
} from "../../src/shared/model/host-contracts/session-import";
import {
  USAGE_TURNS_METHOD,
  UsageTurnsParamsSchema,
} from "../../src/shared/model/host-contracts/usage-turns";
import {
  WORKTREE_REATTACH_METHOD,
  WORKTREE_SESSIONS_METHOD,
  WorktreeReattachParamsSchema,
  WorktreeSessionsParamsSchema,
  type WorktreeSessionsResult,
} from "../../src/shared/model/host-contracts/worktree-sessions";
import { assertDomainAuthority } from "../domains/context";
import { unsavedDraftsInWorktree } from "../editor-drafts/worktree-drafts";
import { sessionsInWorktree } from "../git/worktree-sessions";
import { reattachWorktreeSession } from "../sessions/worktree-reattach";
import { readUsageTurns } from "../usage/turns-read";
import { canonicalWorkspaceEntry } from "../workspaces/workspace-paths";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

/** Methods the desktop needs now that this computer's Host holds all of its data; owner only. */
export const SINGLE_OWNER_METHODS = [
  USAGE_TURNS_METHOD,
  ORCHESTRATION_RUNS_SAVE_METHOD,
  ORCHESTRATION_RUNS_LOAD_METHOD,
  WORKTREE_SESSIONS_METHOD,
  WORKTREE_REATTACH_METHOD,
  SESSIONS_IMPORT_METHOD,
  SESSIONS_IMPORT_KEYS_METHOD,
] as const;

export async function handleSingleOwnerRpc(
  dependencies: Pick<
    ServerBindings,
    "engine" | "terminals" | "orchestrationRuns" | "sessionImport" | "editorDrafts" | "managed"
  >,
  request: OwnerRpcRequest,
): Promise<void> {
  await assertDomainAuthority(request.domainContext);
  const params = request.params ?? {};
  switch (request.input.method) {
    case USAGE_TURNS_METHOD:
      request.result = await readUsageTurns(
        dependencies.engine.store,
        UsageTurnsParamsSchema.parse(params),
      );
      break;
    case ORCHESTRATION_RUNS_SAVE_METHOD: {
      const { runId, state } = OrchestrationRunsSaveParamsSchema.parse(params);
      await dependencies.orchestrationRuns.save(runId, state);
      request.result = {};
      break;
    }
    case ORCHESTRATION_RUNS_LOAD_METHOD:
      request.result = await dependencies.orchestrationRuns.load(
        OrchestrationRunsLoadParamsSchema.parse(params).runId,
      );
      break;
    case WORKTREE_SESSIONS_METHOD: {
      const { path } = WorktreeSessionsParamsSchema.parse(params);
      if (!isAbsolute(path)) throw new Error("Choose an absolute worktree path");
      const target = await canonicalWorkspaceEntry(path);
      const { sessions, hasAgents, hasTerminals } = await sessionsInWorktree(dependencies, target);
      const drafts = await unsavedDraftsInWorktree(dependencies.editorDrafts, path);
      const result: WorktreeSessionsResult = {
        sessions,
        hasAgents,
        hasTerminals,
        openBuffers: drafts.map(({ documentId, path: draftPath }) => ({
          documentId,
          path: draftPath,
        })),
      };
      request.result = result;
      break;
    }
    case WORKTREE_REATTACH_METHOD:
      request.result = await reattachWorktreeSession(
        {
          engine: dependencies.engine,
          managedPaths: async () => (await dependencies.managed.list()).map(({ path }) => path),
          authorize: () => assertDomainAuthority(request.domainContext),
        },
        WorktreeReattachParamsSchema.parse(params),
      );
      break;
    case SESSIONS_IMPORT_METHOD:
      request.result = await dependencies.sessionImport.import(
        SessionsImportParamsSchema.parse(params),
      );
      break;
    case SESSIONS_IMPORT_KEYS_METHOD:
      SessionsImportKeysParamsSchema.parse(params);
      request.result = await dependencies.sessionImport.keys();
      break;
    default:
      throw new Error("Unsupported owner method");
  }
}
