import { invoke } from "@tauri-apps/api/core";
import { t } from "../../../shared/i18n";
import { backgroundMachineFor, hostProjectFor } from "../../automations/model/hostAutomationClient";
import { machineCapabilities } from "../../automations/model/machineSnapshot";
import { remoteRequest } from "../../connections/model/connections";
import type { RemoteMachine } from "../../connections/model/protocol";
import { parseRemotePath } from "../../connections/model/remoteProjects";
import { projectlessMachineSession } from "../../connections/public/sessionMachineTarget";
import type { WorkspaceRpcContract, WorkspaceRpcMethod } from "./contracts";

export type WorkspaceRpcParams = { [K in WorkspaceRpcMethod]: WorkspaceRpcContract[K]["request"] };
export type WorkspaceRpcResults = {
  [K in WorkspaceRpcMethod]: WorkspaceRpcContract[K]["response"];
};
export type WorkspaceContext = {
  cwd?: string;
  environmentId?: string;
  machineId?: string;
  ownerProjectId?: string;
};

/** Stable classification for UI recovery actions, independent of translated copy. */
export class WorkspaceCapabilityError extends Error {
  constructor() {
    super(
      t(
        "Update bycoda Host on this project's machine to use managed workspaces. Your project checkout will not be used as a fallback.",
      ),
    );
    this.name = "WorkspaceCapabilityError";
  }
}

export class WorkspaceProjectRequiredError extends Error {
  constructor() {
    super(t("Choose a project to use managed workspaces."));
    this.name = "WorkspaceProjectRequiredError";
  }
}

/** Host capability for multi-repository creation, remote-base start, progress/cancel and branch rename. */
export const WORKSPACE_CREATION_V2 = "workspaces.creation.v2";

/** True when a prepare request uses a field only a `workspaces.creation.v2` Host understands. */
export const prepareNeedsCreationV2 = (params: WorkspaceRpcParams["workspaces.prepare"]): boolean =>
  (params.repositories?.length ?? 0) > 0 || params.baseFromRemote === true;

const requiredCapability = (
  method: WorkspaceRpcMethod,
  params?: WorkspaceRpcParams[WorkspaceRpcMethod],
): string => {
  if (
    method === "workspaces.prepare.status" ||
    method === "workspaces.prepare.cancel" ||
    method === "workspaces.renameBranch"
  )
    return WORKSPACE_CREATION_V2;
  if (
    method === "workspaces.prepare" &&
    params &&
    prepareNeedsCreationV2(params as WorkspaceRpcParams["workspaces.prepare"])
  )
    return WORKSPACE_CREATION_V2;
  if (method.startsWith("projects.workspacePolicy.")) return "workspaces.policy.v1";
  if (method === "sessions.rewind.undo") return "sessions.git-rewind-undo.v1";
  if (method.startsWith("sessions.rewind.")) return "sessions.git-rewind.v1";
  if (method === "workspaces.delivery.publish" || method === "workspaces.delivery.publish.abandon")
    return "workspaces.pr-publication.v1";
  if (method.startsWith("workspaces.delivery.")) return "workspaces.delivery.v1";
  if (method.startsWith("workspaces.cleanup.") || method === "workspaces.storage.status")
    return "workspaces.lifecycle.v1";
  return "workspaces.managed.v1";
};

async function owningMachine(context: WorkspaceContext): Promise<RemoteMachine> {
  const remote = context.cwd && parseRemotePath(context.cwd);
  const environmentId = remote ? remote.environmentId : context.environmentId;
  if (!remote && !environmentId) {
    const local = await invoke<RemoteMachine | null>("local_host_connect");
    if (local) return local;
  }
  const machines = await invoke<RemoteMachine[]>("remote_machines");
  const machine = environmentId
    ? machines.find((entry) => entry.environmentId === environmentId)
    : context.cwd
      ? backgroundMachineFor(machines, context.cwd)
      : undefined;
  if (!machine || (context.machineId !== undefined && machine.id !== context.machineId))
    throw new Error(t("This project's machine is not connected. Reconnect and retry."));
  return machine;
}

/** Managed workspaces belong to a project: a projectless chat (`~` here or on a machine) has none. */
export function hasWorkspaceProject(cwd: string): boolean {
  return !!cwd.trim() && cwd !== "~" && !projectlessMachineSession(cwd);
}

/** Resolve on the execution host. A path is never substituted for a project ID. */
export async function resolveWorkspaceContext(cwd: string) {
  if (!hasWorkspaceProject(cwd)) throw new WorkspaceProjectRequiredError();
  const machine = await owningMachine({ cwd });
  const project = await hostProjectFor(machine, cwd);
  return {
    cwd,
    projectId: project.id,
    environmentId: machine.environmentId,
    machineId: machine.id,
  };
}

export async function getWorkspaceCapabilities(context: WorkspaceContext = {}): Promise<string[]> {
  return machineCapabilities(await owningMachine(context));
}

const SEND_CAPABILITY_TTL_MS = 30_000;
const sendCapabilities = new Map<string, { at: number; value: Promise<string[]> }>();

/** Per-send lookup: the owning machine resolves through Tauri each time, so
 * successful answers are reused briefly and dropped when machines change. */
export function getSendWorkspaceCapabilities(context: WorkspaceContext = {}): Promise<string[]> {
  const key = JSON.stringify([context.cwd, context.environmentId, context.machineId]);
  const hit = sendCapabilities.get(key);
  if (hit && Date.now() - hit.at < SEND_CAPABILITY_TTL_MS) return hit.value;
  const entry = { at: Date.now(), value: getWorkspaceCapabilities(context) };
  sendCapabilities.set(key, entry);
  entry.value.catch(() => {
    if (sendCapabilities.get(key) === entry) sendCapabilities.delete(key);
  });
  return entry.value;
}

/** Test seam, and the machine-change invalidation. */
export function resetSendWorkspaceCapabilities(): void {
  sendCapabilities.clear();
}

if (typeof window !== "undefined")
  window.addEventListener("bycoda:remote-machines", resetSendWorkspaceCapabilities);

export async function requireWorkspaceCapability(
  capability: string,
  context: WorkspaceContext = {},
) {
  if (!(await getWorkspaceCapabilities(context)).includes(capability))
    throw new WorkspaceCapabilityError();
}

/** Owner UI calls use the paired authenticated transport. No mutation is retried here. */
export async function workspaceRequest<K extends WorkspaceRpcMethod>(
  method: K,
  params: WorkspaceRpcParams[K],
  context: WorkspaceContext = {},
): Promise<WorkspaceRpcResults[K]> {
  const machine = await owningMachine(context);
  const capabilities = await machineCapabilities(machine);
  if (!capabilities.includes(requiredCapability(method, params)))
    throw new WorkspaceCapabilityError();
  // A publish review is meaningful only when the same host can publish it.
  if (
    method === "workspaces.delivery.review" &&
    "action" in params &&
    params.action === "publish" &&
    !capabilities.includes("workspaces.pr-publication.v1")
  )
    throw new WorkspaceCapabilityError();
  let input: Record<string, unknown> = { ...params };
  if (context.ownerProjectId && "projectId" in input) {
    input = { ...input, projectId: context.ownerProjectId };
  } else if (context.cwd && "projectId" in input) {
    const project = await hostProjectFor(machine, context.cwd);
    input = { ...input, projectId: project.id };
  }
  if ("environmentId" in input) input.environmentId = machine.environmentId;
  const send = () =>
    context.environmentId
      ? remoteRequest<WorkspaceRpcResults[K]>(
          machine.id,
          method,
          input,
          false,
          true,
          context.environmentId,
        )
      : remoteRequest<WorkspaceRpcResults[K]>(machine.id, method, input, false, true);
  if (
    machine.localHost &&
    (method === "workspaces.cleanup.plan" || method === "workspaces.cleanup.apply")
  )
    return guardedLocalCleanup(method, input, send);
  return send();
}

/** What a local cleanup preview promised, by plan token, for the checks before its apply. */
const localCleanupPlans = new Map<string, { path: string; branchRef: string }>();

/**
 * This computer's Host removes the folder, but unsaved editor text and terminals live in this
 * desktop. Edits open in the folder must reach the Host (it refuses while it holds unsaved text),
 * and the native layer refuses while a terminal here runs in the folder, at preview and again
 * before the apply. The Host re-checks terminals under its removal lease.
 */
// shortcut: previews are remembered in this window only; applying from another window or after a
// restart asks for a new preview. Upgrade if cleanup must continue across windows.
async function guardedLocalCleanup<T>(
  method: "workspaces.cleanup.plan" | "workspaces.cleanup.apply",
  input: Record<string, unknown>,
  send: () => Promise<T>,
): Promise<T> {
  const { settleEditorDrafts } = await import("../../source-control/public/worktrees");
  if (method === "workspaces.cleanup.plan") {
    // Hand pending edits over so the preview sees them; a failing editor only counts when it is
    // open in the previewed folder, checked below once the preview names it.
    const { flushEditorDrafts } = await import("../../files/public/editorDraftFlush");
    await flushEditorDrafts().catch(() => undefined);
    const plan = await send();
    const { token, path, branchRef, workspaceId, expectedRevision } = plan as {
      token?: unknown;
      path?: unknown;
      branchRef?: unknown;
      workspaceId?: unknown;
      expectedRevision?: unknown;
    };
    if (typeof token !== "string" || typeof path !== "string" || typeof branchRef !== "string")
      throw new Error("The Host returned no cleanup preview.");
    if (workspaceId !== input.workspaceId || expectedRevision !== input.expectedRevision)
      throw new Error("Workspace cleanup identity or revision changed; preview again");
    await settleEditorDrafts(path);
    await invoke("desktop_worktree_terminal_check", { path });
    localCleanupPlans.set(token, { path, branchRef });
    return plan;
  }
  const planned = localCleanupPlans.get(String(input.planToken));
  if (!planned) throw new Error(t("This preview expired. Close it and open it again."));
  await settleEditorDrafts(planned.path);
  await invoke("desktop_worktree_terminal_check", { path: planned.path });
  const receipt = (await send()) as { workspaceId?: unknown; retainedBranchRef?: unknown };
  if (receipt.workspaceId !== input.workspaceId || receipt.retainedBranchRef !== planned.branchRef)
    throw new Error("Host returned a different cleanup receipt; reconnect and inspect status");
  localCleanupPlans.delete(String(input.planToken));
  return receipt as T;
}

export function workspaceOperationKey() {
  return crypto.randomUUID();
}

/** Polls/cancels use the same paired transport; a missing v2 capability raises WorkspaceCapabilityError. */
export const workspacePrepareStatus = (progressId: string, context: WorkspaceContext = {}) =>
  workspaceRequest("workspaces.prepare.status", { progressId }, context);

export const workspacePrepareCancel = (progressId: string, context: WorkspaceContext = {}) =>
  workspaceRequest("workspaces.prepare.cancel", { progressId }, context);

/** Renames the temporary `by/<8hex>` branch of a managed workspace to `by/<fragment>`. */
export const workspaceRenameBranch = (
  params: WorkspaceRpcParams["workspaces.renameBranch"],
  context: WorkspaceContext = {},
) => workspaceRequest("workspaces.renameBranch", params, context);
