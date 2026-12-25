import type { AssistantProfilePatch } from "../../../src/shared/model/host-contracts/assistant";
import { projectVoiceDeviceAction } from "../../../src/shared/model/voiceToolScope";
import { voiceToolCatalog } from "../../voice/voice-tools";
import type { RoomManagementAdmission, RoomManagementCall } from "./assistant-management-turn";

type Policy = Pick<AssistantProfilePatch, "permissionLevel" | "permissionProjectIds">;

/** The owner's ticked critical exclusions; a mirror that never saved them has all of them. */
export const assistantCriticalExclusions = (
  profile: Pick<AssistantProfilePatch, "criticalExclusions">,
): NonNullable<AssistantProfilePatch["criticalExclusions"]> =>
  profile.criticalExclusions ?? [
    "pushMain",
    "deleteProject",
    "deleteSession",
    "sendMessages",
    "computerUse",
    "spend",
  ];

/** Host mirrors may narrow native authority, never grant it. */
export function assistantCriticalApprovalRequired(
  profile: Pick<AssistantProfilePatch, "criticalExclusions">,
  raw: unknown,
): boolean {
  if (!raw || typeof raw !== "object") return true;
  const operation = raw as { action?: unknown; input?: Record<string, unknown> };
  // Creating a session with `submit` sends its prompt: the same effect as a submit.
  const action =
    operation.action === "workspace.sessions.create" && operation.input?.submit === true
      ? "workspace.sessions.submit"
      : operation.action;
  // web.read asks only for an address the owner did not give, so standing consent never answers it.
  if (action === "web.read") return true;
  if (typeof action === "string" && /^(mail|calendar|home)\./.test(action))
    return !roomOperationReadOnly({ family: "conversation", action });
  const exclusions = assistantCriticalExclusions(profile);
  // Work that starts spending (now, or any plan) asks under spend, as native review does; a later
  // or repeating task does not, like `tasks.create`. A missing draft asks.
  if (action === "work.compose" && exclusions.includes("spend")) {
    const draft = operation.input?.draft as
      | { shape?: unknown; when?: { kind?: unknown } }
      | undefined;
    const waits = draft?.when?.kind === "later" || draft?.when?.kind === "repeat";
    if (!(waits && draft?.shape === "task")) return true;
  }
  if (
    typeof action === "string" &&
    ((exclusions.includes("spend") &&
      [
        "workspace.sessions.submit",
        "sessions.message",
        "tasks.start",
        "tasks.retry",
        "tasks.review.recheck",
        "epics.create",
        "epics.replan",
        "automations.runNow",
        "crews.start",
        "crews.resume",
        "crews.member.ask",
        "sprints.plan",
      ].includes(action)) ||
      (exclusions.length > 0 &&
        [
          "commands.run",
          "commands.dispatch",
          "terminals.create",
          "terminals.write",
          "devServers.start",
          "devServers.restart",
        ].includes(action)))
  )
    return true;
  let exclusion: NonNullable<AssistantProfilePatch["criticalExclusions"]>[number] | undefined;
  if (
    action === "social.send" ||
    action === "workspace.sessions.submit" ||
    action === "sessions.message"
  )
    exclusion = "sendMessages";
  else if (action === "projects.delete") exclusion = "deleteProject";
  else if (action === "sessions.delete") exclusion = "deleteSession";
  else if (
    typeof action === "string" &&
    [
      "desktop.act",
      "desktop.click",
      "desktop.setValue",
      "desktop.press",
      "desktop.launch",
      "desktop.clipboard",
      "desktop.window",
      "desktop.pointer",
      "desktop.open",
      "desktop.files.manage",
      "desktop.workflow",
      "desktop.system",
    ].includes(action)
  )
    exclusion = "computerUse";
  else if (action === "git.push" || action === "git.merge") {
    const review = operation.input?.review as
      | { targetRef?: unknown; currentBranch?: unknown }
      | undefined;
    const target = action === "git.push" ? review?.targetRef : review?.currentBranch;
    if (typeof target !== "string") return true;
    if (["main", "master", "refs/heads/main", "refs/heads/master"].includes(target))
      exclusion = "pushMain";
  }
  return exclusion !== undefined && exclusions.includes(exclusion);
}

/** One mail, calendar, home or web call, including the time the owner takes to approve it. */
export const ASSISTANT_SERVICE_LIMIT_MS = 240_000;
/** The owner's time to answer about an address, before the call itself starts. */
export const ADDRESS_REVIEW_LIMIT_MS = 115_000;

/** Restriction only. Existing visibility, owner approval and execution gates still apply. */
export function assistantProjectMutationAllowed(
  profile: Policy,
  projectIds: readonly string[],
): boolean {
  // "ask" grants nothing standing: native authority prompts for every operation.
  if (profile.permissionLevel === undefined || profile.permissionLevel === "ask") return true;
  if (profile.permissionLevel === "watch") return false;
  if (profile.permissionLevel === "everything") return true;
  return (
    projectIds.length > 0 && projectIds.every((id) => profile.permissionProjectIds?.includes(id))
  );
}

export function roomOperationReadOnly(call: { family: string; action: string }): boolean {
  return (
    voiceToolCatalog().find((tool) => tool.family === call.family && tool.action === call.action)
      ?.annotations?.readOnlyHint === true
  );
}

/** True when a thrown error proves no physical effect was entered. */
export function isPreEffectError(error: unknown): boolean {
  return !!error && typeof error === "object" && "preEffect" in error && error.preEffect === true;
}

export function preEffectError(message: string): Error & { preEffect: true } {
  return Object.assign(new Error(message), { preEffect: true as const });
}

export function markPreEffect(error: unknown): unknown {
  if (isPreEffectError(error)) return error;
  if (error && typeof error === "object") {
    try {
      return Object.assign(error, { preEffect: true as const });
    } catch {
      return Object.assign(
        new Error(error instanceof Error ? error.message : String(error), { cause: error }),
        { preEffect: true as const },
      );
    }
  }
  return preEffectError(String(error));
}

/** Native consent, critical exclusions and tool-specific approval never come from this mirror. */
export function assistantRoomMutationAllowed(profile: Policy, call: RoomManagementCall): boolean {
  if (roomOperationReadOnly(call)) return true;
  if (!assistantProjectMutationAllowed(profile, call.projectId ? [call.projectId] : []))
    return false;
  if (profile.permissionLevel !== "projects") return true;
  if (/^(mail|calendar|home)\./.test(call.action) || call.action === "tools.repair") return false;
  // Creating a note is project-scoped work. The notebook is Host-global and keyed by id, so
  // updating or deleting an existing note stays an owner decision.
  if (
    /^(notebook\.(?!create$)|preferences\.|providers\.|servers\.|organization\.|liveStream\.)/.test(
      call.action,
    )
  )
    return false;
  if (
    [
      "crews.save",
      "crews.agent.save",
      "projects.organization.patch",
      "projects.organization.register",
      "commands.run",
      "commands.dispatch",
      "terminals.create",
      "terminals.write",
    ].includes(call.action)
  )
    return false;
  // A draft names its projects in a list; every one must be the call's project.
  if (call.action === "work.compose") {
    const draft = call.input.draft as { projectIds?: unknown } | undefined;
    const ids = Array.isArray(draft?.projectIds) ? draft.projectIds : [];
    return ids.every((id) => id === call.projectId);
  }
  const target = call.input.projectId;
  return target === undefined || target === call.projectId;
}

/** One Stop fence covers text and direct voice tool routes, without stopping foreign work. */
export class AssistantRoomActions {
  private controller = new AbortController();
  constructor(
    private readonly profile: () => Promise<Policy>,
    private readonly paused: () => Promise<boolean>,
  ) {}
  stop() {
    this.controller.abort();
  }
  resume() {
    if (this.controller.signal.aborted) this.controller = new AbortController();
  }
  /** Durable Room resources retain this generation after the requesting turn settles. */
  effectSignal(): AbortSignal {
    return this.controller.signal;
  }
  async allowed(call: RoomManagementCall): Promise<boolean> {
    if (roomOperationReadOnly(call)) return true;
    return (
      !this.controller.signal.aborted &&
      !(await this.paused()) &&
      assistantRoomMutationAllowed(await this.profile(), call)
    );
  }
  capture(call: RoomManagementCall, original: RoomManagementAdmission): RoomManagementAdmission {
    const source = this.controller;
    const stopApplies =
      !roomOperationReadOnly(call) ||
      (call.family === "conversation" && projectVoiceDeviceAction(call.action));
    return {
      ...original,
      signal: !stopApplies
        ? original.signal
        : original.signal
          ? AbortSignal.any([source.signal, original.signal])
          : source.signal,
      authorized: async () =>
        (!stopApplies || !source.signal.aborted) &&
        (await original.authorized()) &&
        (await this.allowed(call)),
    };
  }
}
