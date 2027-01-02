import { dirname } from "node:path";
import { sessionWorkCwd, type LinkedWorkItem } from "../../src/features/sessions/model/session";
import { SYNC_PUSH_MAX_OPS, type SyncOp } from "../../src/features/sync/model/syncProtocol";
import { SafeCounterSchema } from "../../src/shared/model/host-contracts/schemas";
import {
  attachmentPath,
  attachmentUploadStatus,
  MAX_REMOTE_ATTACHMENT_BYTES,
  resolveReferencedFileForStream,
  readAttachmentChunk,
  resolveSessionAttachmentForStream,
  writeAttachmentChunk,
} from "../attachments/attachments";
import { measure, syncDbTiming } from "../diagnostics/perf-metrics";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { ownerDeviceActivity, ownerVoiceActivity } from "../desktop/desktop-voice-activity";
import { ownerAtComputer } from "../desktop/owner-at-computer";
import { assertDomainAuthority } from "../domains/context";
import { type SessionQueueAction } from "../domains/sessions/queue-service";
import { fileRevertGeneration } from "../sessions/session-file-revert";
import { rewindAuthorityGeneration } from "../sessions/session-rewind";
import { HostAuthorityFenceError } from "../storage/authority-fence";
import { syncPull, syncPush } from "../sync/sync";
import { readSessionUsage } from "../usage/usage-report";
import type { WorkspaceRpcRequest } from "../workspaces/workspace-rpc-contracts";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { assertNotCrewManaged } from "../crews/crew-managed-session";
import { assertNoOpenOwnerEpic } from "../orchestration/owner-epic";
import { recordRemoteActivity } from "./remote-activity-record";
import { clientMessageCommand } from "../sessions/client-message-id";
import { clientMessageQueue } from "../sessions/client-message-queue";
import { readLinkedWorkItem } from "../sessions/linked-work-item";
import { SubagentMessageParamsSchema } from "../../src/shared/model/host-contracts/subagent-message";
import { sendSubagentMessage } from "../sessions/subagent-message";
import {
  inlineVisualIds,
  retireDeletedSessionVisuals,
} from "../conversation/inline-visual-retention";
import {
  askPhoneSideQuestion,
  changeSideThreads,
  readSideThreads,
  suggestPhoneMessage,
} from "../side-chat/rpc";
import { sessionApprovalGrantsRpc } from "../approvals/session-approval-grants-rpc";
import { endOperatorOnStop, sessionOperatorRpc } from "../operator/operator-control";
import { hostMcpAppRequests } from "../mcp/hub/app-requests";
import { hubSignInRequests } from "../mcp/hub/oauth/sign-in-requests";
import { parsePullRequestUrl } from "../pull-requests/pull-request-ref";

/** Records an owner-linked pull request as a `user` link; the session update already stands. */
async function linkOwnerPullRequest(
  dependencies: Pick<ServerBindings, "pullRequests">,
  projectId: string,
  sessionId: string,
  item: LinkedWorkItem,
): Promise<void> {
  const parsed = parsePullRequestUrl(item.url);
  if (!parsed) return;
  try {
    await dependencies.pullRequests.links.add({
      sessionId,
      projectId,
      ref: parsed.ref,
      source: "user",
    });
    dependencies.pullRequests.changed(parsed.ref, [projectId], "mutation", ["links"]);
  } catch (error) {
    console.warn("The linked pull request could not be recorded as a session link:", error);
  }
}
export async function handleSessionsRpc(
  dependencies: Pick<
    ServerBindings,
    | "assistant"
    | "managed"
    | "workspaceForOwnerRpc"
    | "withWorkspaceOwner"
    | "managedWorkspaces"
    | "engine"
    | "inHost"
    | "sessionService"
    | "startWorkspaceActivity"
    | "desktop"
    | "pushNotifications"
    | "remoteActivity"
    | "invalidateSessionCopies"
    | "sessionQueues"
    | "handoffHistory"
    | "commandService"
    | "withinBeat"
    | "providerInbox"
    | "hostNotes"
    | "sessionReminders"
    | "sessionQueueService"
    | "attachmentOwnership"
    | "transcriptImageGrants"
    | "imagePreviews"
    | "attachmentUploadGrants"
    | "readSessionView"
    | "bindQuestionUpload"
    | "scopedDesktopCall"
    | "sideThreads"
    | "mcpHub"
    | "conversationDesktop"
    | "conversationDelegation"
    | "pullRequests"
  >,
  request: OwnerRpcRequest,
): Promise<void> {
  const assertSessionProject = async (projectId: string) => {
    const requested = request.params.projectId;
    if (requested === projectId) return;
    if (
      typeof requested !== "string" ||
      !(await dependencies.engine.store.sameProject(projectId, requested))
    )
      throw new Error("Session does not belong to this project");
  };
  switch (request.input.method) {
    case "sessions.sideThreads.read":
      request.result = await readSideThreads(
        dependencies.sideThreads,
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.sideThreads.change":
      request.result = await changeSideThreads(
        dependencies.sideThreads,
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.sideQuestion":
      request.result = await askPhoneSideQuestion(
        dependencies.sideThreads,
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.messageSuggestion":
      request.result = await suggestPhoneMessage(
        dependencies.sideThreads,
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.subagentMessage":
      request.result = await sendSubagentMessage(
        SubagentMessageParamsSchema.parse(request.params),
        {
          engine: dependencies.engine,
          queues: dependencies.sessionQueues,
          authorize: () => assertDomainAuthority(request.domainContext),
        },
      );
      break;
    case "sessions.managedTurn.begin":
    case "sessions.managedTurn.end":
    case "sessions.managedTurn.status": {
      if (!(await dependencies.managed.exactGitRewind.enabled()))
        throw new Error("Exact Git rewind is disabled on this execution host");
      const value = await dependencies.workspaceForOwnerRpc(request.params.workspaceId);
      if (!value || value.owner.kind !== "session" || value.owner.id !== request.params.sessionId)
        throw new Error("Session does not own this workspace");
      request.result = await dependencies.withWorkspaceOwner<unknown>(
        request.token,
        async (owner) => {
          if (request.input.method === "sessions.managedTurn.begin")
            return dependencies.managed.nativeTurns.begin(
              request.params as unknown as Parameters<
                typeof dependencies.managed.nativeTurns.begin
              >[0],
              owner,
            );
          return dependencies.managed.nativeTurns[
            request.input.method === "sessions.managedTurn.end" ? "end" : "status"
          ](
            request.params as unknown as Parameters<typeof dependencies.managed.nativeTurns.end>[0],
            owner,
          );
        },
      );
      if (request.input.method !== "sessions.managedTurn.status")
        await dependencies.managedWorkspaces.touchActivity(value.id);
      break;
    }
    case "sessions.files.revertPlan":
    case "sessions.files.revert": {
      const sessionId = String(request.params.sessionId ?? "");
      const userBlockId = String(request.params.userBlockId ?? "");
      const generation = fileRevertGeneration(request.params.authorityGeneration);
      await dependencies.engine.store.assertAuthority(sessionId, generation);
      if (!(await dependencies.inHost(sessionId)))
        throw new Error("File revert requires a host-executed session");
      const value = await dependencies.engine.store.session(sessionId);
      if (value.status === "running") throw new Error("Stop the session before reverting files");
      if (!value.session.blocks.some((block) => block.id === userBlockId && block.role === "user"))
        throw new Error("User message not found in this session");
      if (request.params.planToken !== undefined && typeof request.params.planToken !== "string")
        throw new Error("Invalid file revert plan token");
      const cwd = sessionWorkCwd(value.session);
      request.result =
        request.input.method === "sessions.files.revertPlan"
          ? await dependencies.engine.checkpoints.filesRevertPlan(
              sessionId,
              cwd,
              userBlockId,
              ...(generation === undefined ? [] : [generation]),
            )
          : await dependencies.engine.checkpoints.filesRevert(
              sessionId,
              cwd,
              userBlockId,
              request.params.planToken as string | undefined,
              ...(generation === undefined ? [] : [generation]),
            );
      break;
    }
    case "sessions.rewind.status": {
      const value = await dependencies.workspaceForOwnerRpc(request.params.workspaceId);
      if (!value || value.owner.kind !== "session" || value.owner.id !== request.params.sessionId)
        throw new Error("Session does not own this workspace");
      const current = await dependencies.engine.store.sessionStateMetadata(value.owner.id);
      request.result = {
        workspace: value,
        ...(current
          ? { conversationRevision: current.revision }
          : { currentConversationUnavailable: true }),
        operations: (await dependencies.managedWorkspaces.listOperations(value.id)).filter(
          (operation) => operation.kind === "rewind",
        ),
      };
      break;
    }
    case "sessions.rewind.plan":
    case "sessions.rewind.apply":
    case "sessions.rewind.undo": {
      if (
        request.input.method === "sessions.rewind.plan" &&
        !(await dependencies.managed.exactGitRewind.enabled())
      )
        throw new Error("Exact Git rewind is disabled on this execution host");
      const value = await dependencies.workspaceForOwnerRpc(request.params.workspaceId);
      if (!value || value.owner.kind !== "session" || value.owner.id !== request.params.sessionId)
        throw new Error("Session does not own this workspace");
      const action =
        request.input.method === "sessions.rewind.plan"
          ? "plan"
          : request.input.method === "sessions.rewind.undo"
            ? "undo"
            : "apply";
      const existing =
        action !== "plan" && typeof request.params.idempotencyKey === "string"
          ? await dependencies.managedWorkspaces.findOperation({
              workspaceId: value.id,
              kind: "rewind",
              idempotencyKey: request.params.idempotencyKey,
            })
          : null;
      // A durable historical receipt is an outcome, even if new work
      // is now disabled or its authority floor has advanced.
      if (existing?.kind === "rewind" && existing.phase === "complete" && existing.receipt) {
        request.result = await dependencies.managed.rewind[action as "apply" | "undo"](
          request.params as unknown as WorkspaceRpcRequest<"sessions.rewind.apply">,
        );
        break;
      }
      if (!(await dependencies.managed.exactGitRewind.enabled()))
        throw new Error("Exact Git rewind is disabled on this execution host");
      await dependencies.engine.store.assertAuthority(
        value.owner.id,
        rewindAuthorityGeneration(request.params.authorityGeneration),
      );
      if (!(await dependencies.inHost(value.owner.id)))
        throw new Error(
          "Git rewind requires a host-executed session; native protocol is unavailable",
        );
      // A new epic adds a row, and the rewind refuses a conversation that changed after its plan.
      // A rewind that already started must be able to finish.
      if (!existing) await assertNoOpenOwnerEpic(dependencies.engine.store, value.owner.id);
      request.result =
        action === "plan"
          ? await dependencies.managed.rewind.plan(
              request.params as unknown as WorkspaceRpcRequest<"sessions.rewind.plan">,
            )
          : await dependencies.managed.rewind[action](
              request.params as unknown as WorkspaceRpcRequest<"sessions.rewind.apply">,
            );
      break;
    }
    case "sessions.list":
      request.result = await dependencies.sessionService.list(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.pin.state":
    case "sessions.pin.apply":
    case "sessions.pin.receipt": {
      const sessionId = String(request.params.sessionId ?? "");
      const projectId = String(request.params.projectId ?? "");
      if (!sessionId || !projectId || sessionId.length > 4096 || projectId.length > 4096)
        throw new Error("Invalid pin scope");
      const operationId = String(request.params.operationId ?? "");
      if (
        request.input.method !== "sessions.pin.state" &&
        (!operationId || operationId.length > 4096)
      )
        throw new Error("Invalid pin operation ID");
      if (request.input.method === "sessions.pin.receipt") {
        request.result = await dependencies.engine.store.pinReceipt(
          sessionId,
          projectId,
          operationId,
        );
        break;
      }
      const authorityGeneration =
        request.params.authorityGeneration === undefined
          ? undefined
          : SafeCounterSchema.min(1).parse(request.params.authorityGeneration);
      await dependencies.engine.store.assertAuthority(sessionId, authorityGeneration);
      if (request.input.method === "sessions.pin.state") {
        request.result = await dependencies.engine.store.pinState(
          sessionId,
          projectId,
          authorityGeneration,
        );
      } else {
        if (typeof request.params.desiredPinned !== "boolean") throw new Error("Invalid pin value");
        const expectedVersion = SafeCounterSchema.parse(request.params.expectedVersion);
        const desiredPinned = request.params.desiredPinned;
        // Ordered with the session's turn: a pin written beside a running turn would
        // take the revision its next event is about to use.
        request.result = await dependencies.engine.sessionStoreWrite(sessionId, () =>
          dependencies.engine.store.pinApply(
            sessionId,
            projectId,
            operationId,
            desiredPinned,
            expectedVersion,
            authorityGeneration,
          ),
        );
      }
      break;
    }
    case "sessions.update": {
      const sessionId = String(request.params.sessionId ?? "");
      if (request.params.archived === true)
        await assertNotCrewManaged(dependencies.engine.store, sessionId);
      const authorityGeneration =
        request.params.authorityGeneration === undefined
          ? undefined
          : SafeCounterSchema.min(1).parse(request.params.authorityGeneration);
      await dependencies.engine.store.assertAuthority(sessionId, authorityGeneration);
      const current = await dependencies.engine.store.session(sessionId);
      await assertSessionProject(current.projectId);
      const patch: {
        title?: string;
        archived?: boolean;
        pinned?: boolean;
        linkedWorkItem?: LinkedWorkItem | null;
        unread?: boolean;
        snoozedUntil?: number | null;
        expectedRevision?: number;
      } = {};
      if (request.params.title !== undefined) {
        if (typeof request.params.title !== "string") throw new Error("Invalid session title");
        patch.title = request.params.title;
      }
      if (request.params.archived !== undefined) {
        if (typeof request.params.archived !== "boolean") throw new Error("Invalid archive value");
        patch.archived = request.params.archived;
      }
      if (request.params.pinned !== undefined) {
        if (typeof request.params.pinned !== "boolean") throw new Error("Invalid pin value");
        patch.pinned = request.params.pinned;
      }
      if (request.params.unread !== undefined) {
        if (typeof request.params.unread !== "boolean") throw new Error("Invalid unread value");
        patch.unread = request.params.unread;
      }
      if (request.params.snoozedUntil !== undefined)
        patch.snoozedUntil =
          request.params.snoozedUntil === null
            ? null
            : SafeCounterSchema.parse(request.params.snoozedUntil);
      if (request.params.expectedRevision !== undefined)
        patch.expectedRevision = SafeCounterSchema.parse(request.params.expectedRevision);
      if (request.params.linkedWorkItem !== undefined) {
        const item = request.params.linkedWorkItem;
        patch.linkedWorkItem = item === null ? null : readLinkedWorkItem(item);
      }
      if (Object.keys(patch).length === 0) throw new Error("No session changes supplied");
      request.result = await dependencies.engine.updateSession(
        sessionId,
        patch,
        authorityGeneration,
      );
      if (patch.snoozedUntil !== undefined)
        await dependencies.sessionReminders.followSnooze(
          sessionId,
          patch.snoozedUntil,
          current.snoozedUntil,
        );
      // The owner linked a pull request: it is a `user` link of the pull request service too.
      if (patch.linkedWorkItem?.kind === "pr")
        await linkOwnerPullRequest(
          dependencies,
          current.projectId,
          sessionId,
          patch.linkedWorkItem,
        );
      // The engine's archive hook already ended the archived session's pull request watches.
      if (patch.archived === true)
        await recordRemoteActivity(dependencies, request, "archived", {
          projectId: current.projectId,
        });
      break;
    }
    case "sessions.delete": {
      const sessionId = String(request.params.sessionId ?? "");
      await assertNotCrewManaged(dependencies.engine.store, sessionId);
      // Before anything stops. `admittedDelete` checks again.
      await assertNoOpenOwnerEpic(dependencies.engine.store, sessionId);
      // A client that lost the first reply asks again. Ids are never reused, so the answer stands.
      if (
        !(await dependencies.inHost(sessionId)) &&
        (await dependencies.engine.store.deletedSessionIds([sessionId])).length > 0
      ) {
        request.result = { deleted: true };
        break;
      }
      const requestedGeneration =
        request.params.authorityGeneration === undefined
          ? undefined
          : SafeCounterSchema.min(1).parse(request.params.authorityGeneration);
      let authorityGeneration = requestedGeneration;
      try {
        await dependencies.engine.store.assertAuthority(sessionId, authorityGeneration);
      } catch (error) {
        if (!(error instanceof HostAuthorityFenceError)) throw error;
        // A stale client generation must not make a session undeletable.
        console.warn("Ignoring stale authority generation on session delete.");
        authorityGeneration = await dependencies.engine.store.currentAuthorityGeneration(sessionId);
      }
      const host = await dependencies.engine.store.sessionAuthority(sessionId);
      const workspaceId = host
        ? (await dependencies.engine.store.session(sessionId)).session.workspaceId
        : (await dependencies.managed.list()).find(
            (value) => value.owner.kind === "session" && value.owner.id === sessionId,
          )?.id;
      const managedSession = workspaceId ? await dependencies.managed.get(workspaceId) : undefined;
      if (managedSession) {
        await dependencies.managed.assertWritable(managedSession.id);
      }
      let release: (() => Promise<void>) | undefined;
      if (managedSession?.directoryState === "present") {
        try {
          release = await dependencies.startWorkspaceActivity(
            managedSession.path,
            "mutation",
            "session-delete",
          );
        } catch (error) {
          console.warn("Session delete proceeds without a workspace activity:", error);
        }
      }
      let admittedWorkspaceId: string | undefined;
      let admittedGeneration: number | undefined;
      let deletionIdentityCaptured = false;
      const admittedDelete = async () => {
        if (!(await dependencies.engine.store.authenticated(request.token)))
          throw new Error("Authentication expired");
        const hostPresent = await dependencies.inHost(sessionId);
        const currentGeneration =
          await dependencies.engine.store.currentAuthorityGeneration(sessionId);
        if (deletionIdentityCaptured && currentGeneration !== admittedGeneration)
          throw new Error("Session authority changed; refresh before deleting");
        if (!deletionIdentityCaptured) {
          admittedGeneration = currentGeneration;
          if (authorityGeneration === undefined) authorityGeneration = currentGeneration;
        }
        if (!hostPresent) {
          if (deletionIdentityCaptured)
            throw new Error("Session identity changed; refresh before deleting");
          throw new Error("Session not found on this machine");
        }
        await dependencies.engine.store.assertAuthority(sessionId, authorityGeneration);
        const current = await dependencies.engine.store.session(sessionId);
        await assertSessionProject(current.projectId);
        if (deletionIdentityCaptured && current.session.workspaceId !== admittedWorkspaceId)
          throw new Error("Session workspace changed; refresh before deleting");
        admittedWorkspaceId = current.session.workspaceId;
        deletionIdentityCaptured = true;
        if (managedSession) await dependencies.managed.assertWritable(managedSession.id);
        await assertNoOpenOwnerEpic(dependencies.engine.store, sessionId);
      };
      let sessionDeleted = false;
      let retireFiles = async () => {};
      try {
        request.result = await dependencies.engine.withRetiredProviderWriterForDeletion(
          sessionId,
          async () => {
            const current = await dependencies.engine.store.session(sessionId);
            await assertSessionProject(current.projectId);
            await admittedDelete();
            const deletedVisualIds = inlineVisualIds(current.session);
            await dependencies.engine.store.deleteSession(sessionId, authorityGeneration, {
              staleRunning: !dependencies.engine.hasActiveRun(sessionId),
            });
            dependencies.invalidateSessionCopies(sessionId, current.projectId);
            // The session is gone. Queue cleanup must not prevent stopping its children.
            await dependencies.sessionQueues
              .delete(sessionId)
              .catch((error) => console.warn("Deleted session queue retained:", error));
            // Its pull request links leave the poll and no watch tries to wake it.
            await dependencies.pullRequests
              .sessionDeleted(sessionId)
              .catch((error) =>
                console.warn("Deleted session pull request links retained:", error),
              );
            retireFiles = async () => {
              await retireDeletedSessionVisuals(
                dependencies.engine.store,
                dirname(dependencies.engine.store.attachmentDir),
                deletedVisualIds,
              ).catch((error) => console.warn("Deleted session visual files retained:", error));
              await dependencies.handoffHistory
                .retireSession(sessionId)
                .catch((error) => console.warn("Deleted session handoff history retained:", error));
              await dependencies.engine.checkpoints
                .retireDeletedSessionHistory(sessionId, current.session.cwd)
                .then((result) => {
                  if (result.retainedUnknown)
                    console.warn(
                      "Deleted session legacy or unreferenced file history retained; ownership is not proven.",
                    );
                })
                .catch((error) => console.warn("Deleted session file history retained:", error));
            };
            return { deleted: true };
          },
          admittedDelete,
        );
        sessionDeleted = true;
        break;
      } finally {
        if (!sessionDeleted) await release?.();
        else {
          // The conversation is gone for good, so the reply does not wait for its files: a busy Git
          // pool or disk can hold them longer than a client keeps the request open.
          const finish = async () => {
            await retireFiles();
            // Only now may the checkout the cleanup read be closed.
            await release?.();
            if (
              managedSession?.owner.kind !== "session" ||
              managedSession.owner.id !== sessionId ||
              managedSession.directoryState !== "present"
            )
              return;
            const latest = await dependencies.managed.get(managedSession.id);
            if (
              latest.directoryState === "present" &&
              (latest.state === "idle" || latest.state === "finished")
            ) {
              await dependencies.managed.registry.close({
                workspaceId: latest.id,
                expectedRevision: latest.revision,
                idempotencyKey: `session-delete-close:${sessionId}:${latest.revision}`,
              });
            } else if (latest.directoryState === "present" && latest.state === "merged") {
              await dependencies.managed.retention.onLifecycle(latest.id);
            }
          };
          void dependencies.engine.store.db
            .outsideScope(finish)
            .catch((error) => console.warn("Deleted session managed workspace retained:", error));
        }
      }
    }
    case "sessions.page":
      request.result = await dependencies.sessionService.page(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.sync":
      request.result = await dependencies.sessionService.sync(
        request.params,
        request.domainContext,
      );
      break;
    case "commands.status":
      request.result = await dependencies.commandService.status(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.desktopLive": {
      const beat = dependencies.desktop.live.beat(request.params);
      ownerVoiceActivity.record(request.params.voiceActiveAgeMs);
      ownerAtComputer.noteApp();
      dependencies.pushNotifications.desktopPresence(
        String(request.params.clientId ?? "legacy"),
        request.params.userActive === true,
      );
      // Only the Host computer's own desktop in use may open a session's sign-in in its browser.
      if (request.thisComputer)
        hubSignInRequests(dependencies.mcpHub).noteHostDesktop(
          String(request.params.clientId ?? "legacy"),
          request.params.userActive === true,
        );
      // Input in a focused window disproves a stale idle or away reading. It is also recorded as
      // owner activity, since a computer whose input cannot be read (Linux) reads away otherwise.
      if (request.params.userActive === true) {
        ownerDeviceActivity.record();
        dependencies.assistant.refreshPresenceSoon();
      }
      // One window of one device: each bounded stage runs at most one copy per window.
      const beatOwner = `${request.tokenHash}:${String(request.params.clientId ?? "")}`;
      // The provider inbox and the push events touch separate state and neither reads the
      // other's writes from this beat, so they wait on the store together. Each keeps its
      // own bounded wait and fallback.
      const [inbox, hostPush] = await Promise.all([
        measure("desktopLive.inbox", () =>
          dependencies.withinBeat(
            () =>
              dependencies.providerInbox.beat(
                request.tokenHash,
                request.params.clientId,
                request.params.inbox,
                request.thisComputer,
              ),
            { jobs: [], acked: [] },
            { name: "desktopLive.inbox", owner: beatOwner },
          ),
        ),
        dependencies.withinBeat(
          () => dependencies.pushNotifications.ownedEvents().catch(() => undefined),
          undefined,
          { name: "desktopLive.hostPush", owner: beatOwner },
        ),
      ]);
      request.result = {
        ...beat,
        inbox,
        notesRevision: dependencies.hostNotes.revision,
        // Moves when a reminder is set, cleared or falls due; the desktop re-lists then.
        remindersRevision: dependencies.sessionReminders.revision,
        // Lets the desktop re-read only the shared queues another computer
        // changed, instead of polling every idle one on a timer.
        queues: dependencies.sessionQueues.changesSince(request.params.queueSeq),
        // Changes another device made that the desktop shows a notice for.
        activity: dependencies.remoteActivity.since(request.params.activitySeq),
        // Kinds this Host pushes itself; the desktop skips reporting them to the account.
        hostPush,
        // Where the owner is, in any app: the desktop then leaves the phone out and tells the
        // other computers' Hosts.
        ownerAt: ownerAtComputer.last(),
      };
      break;
    }
    case "sessions.queue.get":
    case "sessions.queue.change":
    case "sessions.queue.claim":
    case "sessions.queue.finish":
    case "sessions.queue.release":
    case "sessions.queue.lease": {
      const action = request.input.method.slice("sessions.queue.".length) as SessionQueueAction;
      const execute = () =>
        dependencies.sessionQueueService[action](
          request.params,
          {
            ...request.domainContext,
            exposeAttachments: (ids, exposureParams) =>
              dependencies.attachmentOwnership.expose(request.token, ids, exposureParams),
          },
          { legacy: true },
        );
      request.result =
        action === "change"
          ? await clientMessageQueue(dependencies.engine.store, request.params, execute, () =>
              assertDomainAuthority(request.domainContext),
            )
          : await execute();
      break;
    }
    case "sessions.syncChunk":
      request.result = await dependencies.sessionService.syncChunk(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.block":
      request.result = await dependencies.sessionService.block(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.inlineVisual":
      request.result = await dependencies.sessionService.inlineVisual(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.mcpApp.callTool":
      request.result = await hostMcpAppRequests(dependencies).callTool(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.mcpApp.readResource":
      request.result = await hostMcpAppRequests(dependencies).readResource(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.mcpApp.modelContext":
      request.result = await hostMcpAppRequests(dependencies).modelContext(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.approvalGrants.list":
    case "sessions.approvalGrants.revoke":
      request.result = await sessionApprovalGrantsRpc(
        dependencies.engine,
        request.params,
        request.domainContext,
        request.input.method === "sessions.approvalGrants.revoke",
      );
      break;
    case "sessions.operator.get":
    case "sessions.operator.end":
    case "sessions.operator.prepare": {
      const action = request.input.method.slice(
        "sessions.operator.".length,
      ) as keyof typeof sessionOperatorRpc;
      request.result = await sessionOperatorRpc[action](
        dependencies.engine.store,
        request.params,
        request.domainContext,
      );
      break;
    }
    case "sessions.get":
      request.result = await dependencies.sessionService.get(request.params, request.domainContext);
      break;
    case "sessions.workedTime":
      request.result = await dependencies.sessionService.workedTime(
        request.params,
        request.domainContext,
      );
      break;
    case "sessions.contextual.preview": {
      request.result = await dependencies.engine.previewContextual(
        request.params,
        await dependencies.readSessionView(String(request.params.sessionId ?? "")),
      );
      break;
    }
    case "commands.dispatch":
      await endOperatorOnStop(dependencies.engine.store, request.params, request.domainContext);
      request.result = await dependencies.commandService.dispatch(
        clientMessageCommand(request.params),
        request.domainContext,
        { legacy: true },
      );
      break;
    case "sync.pull": {
      const sinceRev = Number.isSafeInteger(request.params.sinceRev)
        ? Number(request.params.sinceRev)
        : 0;
      const work = syncPull(
        dependencies.engine.store.db,
        sinceRev,
        request.params.paginated === true
          ? {
              untilRev:
                Number.isSafeInteger(request.params.untilRev) &&
                Number(request.params.untilRev) >= sinceRev
                  ? Number(request.params.untilRev)
                  : undefined,
            }
          : undefined,
      );
      const timing = syncDbTiming.getStore();
      if (timing) timing.work = work;
      request.result = await work;
      break;
    }
    case "sync.push": {
      if (!Array.isArray(request.params.ops)) throw new Error("Invalid sync ops");
      if (request.params.ops.length > SYNC_PUSH_MAX_OPS) throw new Error("Too many sync ops");
      const store = dependencies.engine.store;
      const push = () =>
        store.transaction(() => syncPush(store.db, request.params.ops as SyncOp[]), "checkpoint");
      const timing = syncDbTiming.getStore();
      if (!timing) {
        request.result = await push();
        break;
      }
      const queuedAt = monotonicNow();
      const work = store.db.scope(() => {
        timing.dbWaitMs = elapsedSince(queuedAt);
        return push();
      });
      timing.work = work;
      request.result = await work;
      break;
    }
    case "usage.sessions.read":
      request.result = await readSessionUsage(dependencies.engine.store, request.params);
      break;
    case "attachments.claim":
      await dependencies.attachmentOwnership.claim(request.token, request.params);
      request.result = { claimed: true };
      break;
    case "attachments.release":
      await dependencies.attachmentOwnership.release(request.token, request.params);
      request.result = { released: true };
      break;
    case "attachments.claims":
      request.result = await dependencies.attachmentOwnership.claims(request.token, request.params);
      break;
    case "attachments.status": {
      const status = await attachmentUploadStatus(
        dependencies.engine.store,
        request.params,
        async () => {
          await dependencies.bindQuestionUpload(request.tokenHash, request.params);
          await dependencies.attachmentOwnership.touch(request.token, request.params);
        },
      );
      await dependencies.attachmentOwnership.uploaded(request.params, status.offset);
      request.result = status;
      break;
    }
    case "attachments.upload": {
      const uploaded = await writeAttachmentChunk(
        dependencies.engine.store,
        request.params,
        async () => {
          await dependencies.bindQuestionUpload(request.tokenHash, request.params);
          await dependencies.attachmentOwnership.touch(request.token, request.params);
        },
      );
      await dependencies.attachmentOwnership.uploaded(request.params, uploaded.offset);
      request.result = uploaded;
      break;
    }
    case "attachments.uploadGrant": {
      const attachmentId = String(request.params.id ?? "");
      attachmentPath(dependencies.engine.store, attachmentId);
      const size = request.params.size;
      if (
        !Number.isSafeInteger(size) ||
        Number(size) < 0 ||
        Number(size) > MAX_REMOTE_ATTACHMENT_BYTES
      ) {
        throw new Error("Invalid attachment size");
      }
      await dependencies.bindQuestionUpload(request.tokenHash, request.params);
      await dependencies.attachmentOwnership.touch(request.token, request.params);
      const issued = dependencies.attachmentUploadGrants.issue({
        principalId: request.tokenHash,
        attachmentId,
        size: Number(size),
        ownershipParams: request.params,
      });
      if (!issued) throw new Error("Unable to issue attachment upload grant");
      request.result = {
        uploadPath: issued.uploadPath,
        expiresAt: issued.expiresAt,
      };
      break;
    }
    case "attachments.read":
      // Resolve against the transcript a page reads, with its authority checks.
      request.result = await readAttachmentChunk(
        dependencies.engine.store,
        request.params,
        (sessionId) => dependencies.sessionService.attachmentView(sessionId, request.domainContext),
        (info) =>
          dependencies.transcriptImageGrants?.issue({
            ...info,
            principalId: request.tokenHash,
          }),
      );
      break;
    case "attachments.readGrant": {
      if (request.params.path !== undefined && request.params.id === undefined) {
        const file = await resolveReferencedFileForStream(
          dependencies.engine.store,
          request.params,
          (sessionId) =>
            dependencies.sessionService.attachmentView(sessionId, request.domainContext),
        );
        const preview =
          request.params.preview === true ? await dependencies.imagePreviews.get(file) : undefined;
        const issued =
          file.size > 0
            ? dependencies.transcriptImageGrants.issue({
                kind: "file",
                principalId: request.tokenHash,
                sessionId: file.sessionId,
                rawPath: file.rawPath,
                resolvedPath: preview?.path ?? file.resolvedPath,
                version: preview?.version ?? file.version,
                size: preview?.size ?? file.size,
                mimeType: "application/octet-stream",
              })
            : undefined;
        request.result = {
          ...(issued ? { streamPath: issued.streamPath, expiresAt: issued.expiresAt } : {}),
          size: preview?.size ?? file.size,
          version: file.version,
          ...(preview ? { preview: { mimeType: preview.mimeType, originalSize: file.size } } : {}),
          ...(file.servedPath ? { servedPath: file.servedPath } : {}),
        };
        break;
      }
      const streamInfo = await resolveSessionAttachmentForStream(
        dependencies.engine.store,
        request.params,
        (sessionId) => dependencies.sessionService.attachmentView(sessionId, request.domainContext),
      );
      if (!streamInfo) {
        request.result = { streamPath: undefined, size: 0 };
        break;
      }
      const preview =
        request.params.preview === true
          ? await dependencies.imagePreviews.get(streamInfo)
          : undefined;
      const { size, mimeType } = preview ?? streamInfo;
      const issued = dependencies.transcriptImageGrants.issue({
        kind: "attachment",
        principalId: request.tokenHash,
        sessionId: streamInfo.sessionId,
        attachmentId: streamInfo.attachmentId,
        resolvedPath: preview?.path ?? streamInfo.resolvedPath,
        version: preview?.version ?? streamInfo.version,
        size,
        mimeType,
      });
      if (!issued) throw new Error("Unable to issue attachment read grant");
      request.result = {
        streamPath: issued.streamPath,
        size,
        mimeType,
        version: streamInfo.version,
        expiresAt: issued.expiresAt,
        ...(preview ? { preview: { mimeType, originalSize: streamInfo.size } } : {}),
      };
      break;
    }
    case "events.read": {
      if (!Number.isSafeInteger(request.params.after) || Number(request.params.after) < 0)
        throw new Error("Invalid event cursor");
      request.result = await dependencies.engine.store.events(
        String(request.params.sessionId ?? ""),
        Number(request.params.after),
      );
      break;
    }
    case "history.import.preview":
    case "history.import.commit":
    case "history.import.status":
    case "history.import.cancel": {
      const mode = request.input.method.slice("history.import.".length);
      const action = mode === "preview" ? "discover" : mode;
      request.result = await dependencies.scopedDesktopCall(
        request.token,
        `historyImport.${action}`,
        request.params,
        mode === "commit"
          ? ["reviewId", "digest", "candidateIds", "operationId"]
          : mode === "preview"
            ? []
            : ["operationId"],
      );
      break;
    }
  }
}
