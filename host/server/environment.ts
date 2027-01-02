import {
  ASSISTANT_BACKGROUND_SNAPSHOT,
  ASSISTANT_PASSIVE_PROFILE,
} from "../../src/shared/model/host-contracts/assistant";
import { VOICE_ROUTING_CAPABILITY } from "../../src/shared/model/voiceRouting";
import {
  HOST_OPERATOR_CAPABILITY,
  HOST_ORCHESTRATE_CAPABILITY,
} from "../../src/features/sessions/model/hostWorkModes";
import { STREAM_REWIND_KEPT_CAPABILITY } from "../../src/features/connections/model/sessionStreamDelta";
import {
  AUTOMATION_NO_ELIGIBLE_MODEL_CAPABILITY,
  AUTOMATION_POST_EVENTS_CAPABILITY,
} from "../../src/shared/model/host-contracts/automations";
import { WORKFLOW_DETAILS_CAPABILITY } from "../../src/shared/model/host-contracts/epics";
import { CREW_MESSAGE_TRUNCATION_CAPABILITY } from "../../src/shared/model/host-contracts/crews";
import {
  HOST_PROTOCOL_VERSION,
  providerSteerCapability,
} from "../../src/features/connections/model/protocol";
import { DEVICE_PROOF_CAPABILITY } from "../../src/integrations/device-proof";
import { PROJECTLESS_SESSIONS_CAPABILITY } from "../../src/shared/model/host-contracts/projectless-sessions";
import { SESSION_ROW_EXTRAS_CAPABILITY } from "../../src/shared/model/host-contracts/session-row-extras";
import { MODEL_TRANSPORT_LIMITS_CAPABILITY } from "../../src/shared/model/host-contracts/models";
import { SESSION_ROWS_CAPABILITY } from "../../src/shared/model/host-contracts/session-rows";
import { MESSAGE_SUGGESTION_CAPABILITY } from "../../src/shared/model/host-contracts/side-chat";
import { PROJECTS_CLONE_JOBS_CAPABILITY } from "../../src/shared/model/host-contracts/projects";
import { createEnvironmentService } from "../domains/environment/service";
import { reachableAddresses } from "../mobile/mobile-lan";
import { currentHostname, defaultRouteAddress } from "../mobile/mobile-network";
import { mobileRoutesFromStatus } from "../mobile/mobile-routes";
import { HOST_WS_READ_CAPABILITY } from "../transport/ws/server";
import { agentDefaultsCapabilities } from "../settings-defaults/archive-capability";
import { DEVICE_MEDIA_CAPABILITY } from "../../src/shared/model/host-contracts/native-devices";
import { WORKSPACE_CAPABILITIES } from "../workspaces/workspace-contracts";
import type { ServerBindings } from "./bindings";
import { GROUP_LOCK_REMOTE_CAPABILITY } from "../../src/shared/model/host-contracts/group-lock";
import { SESSION_BRANCH_CAPABILITY } from "../../src/shared/model/host-contracts/session-branch";
import { DECISION_ASSIST_CAPABILITY } from "../../src/shared/model/host-contracts/decision-assist";
import {
  DECISION_INSTALL_CAPABILITY,
  DECISION_OWNERSHIP_CAPABILITY,
} from "../../src/shared/model/host-contracts/decision-models";
import {
  DEVICE_SOURCES_SSH_CAPABILITY,
  DEVICE_VIEWER_CAPABILITY,
} from "../../src/shared/model/host-contracts/native-devices";
import { DELEGATION_MESSAGES_STREAM } from "../../src/shared/model/host-contracts/delegation";
import { HOST_USAGE_ROWS } from "../../src/shared/model/host-contracts/usage-rows";
import { HOST_USAGE_LEDGER_CAPABILITY } from "../../src/shared/model/host-contracts/usage-ledger";
import {
  PULL_REQUESTS_GUIDE_CAPABILITY,
  PULL_REQUESTS_SERVICE_CAPABILITY,
  PULL_REQUESTS_STREAM_CAPABILITY,
  PULL_REQUESTS_WRITE_CAPABILITY,
} from "../../src/shared/model/host-contracts/pull-requests";
import {
  COMPOSER_DRAFTS_CAPABILITY,
  COMPOSER_DRAFTS_SCOPED_CAPABILITY,
} from "../../src/shared/model/host-contracts/composer-drafts";
import { DESKTOP_IMPORT_CAPABILITY } from "../../src/shared/model/host-contracts/desktop-import";
import { EDITOR_DRAFTS_CAPABILITY } from "../../src/shared/model/host-contracts/editor-drafts";
import { HARNESS_COMMAND_CAPABILITY } from "../../src/shared/model/host-contracts/harness-command";
import { SESSIONS_FEED_CAPABILITY } from "../../src/shared/model/host-contracts/session-feed";
import { USAGE_TURNS_CAPABILITY } from "../../src/shared/model/host-contracts/usage-turns";
import { ORCHESTRATION_RUNS_CAPABILITY } from "../../src/shared/model/host-contracts/orchestration-runs";
import {
  WORKTREE_REATTACH_CAPABILITY,
  WORKTREE_SESSIONS_CAPABILITY,
} from "../../src/shared/model/host-contracts/worktree-sessions";
import { SESSIONS_IMPORT_CAPABILITY } from "../../src/shared/model/host-contracts/session-import";
import { SESSIONS_SEARCH_CAPABILITY } from "../../src/shared/model/host-contracts/session-search";
import { NOTES_ASSETS_CAPABILITY } from "../../src/shared/model/host-contracts/notes-assets";
import {
  SESSION_REMINDERS_CAPABILITY,
  SESSION_REMINDERS_SNOOZE_CAPABILITY,
} from "../../src/shared/model/host-contracts/session-reminders";
import { HOST_ADDITIONAL_DIRS_CAPABILITY } from "../../src/shared/model/host-contracts/session-additional-dirs";
import { GITHUB_WORK_ITEMS } from "../../src/shared/model/host-contracts/work-items";
import {
  SESSION_WORK_CAPABILITY,
  WORK_ATTACHMENTS_CAPABILITY,
  WORK_COMPOSE_CAPABILITY,
} from "../../src/shared/model/host-contracts/work-draft";
import {
  BROWSER_DOWNLOADS_CAPABILITY,
  STUDIO_CAPABILITY,
} from "../../src/shared/model/host-contracts/studio";
export function createEnvironmentRuntime(
  dependencies: Pick<
    ServerBindings,
    | "domainDispatcher"
    | "engine"
    | "webControl"
    | "mobileLan"
    | "mobileTailnet"
    | "tunnels"
    | "buildIdentity"
    | "providers"
    | "genericAcp"
    | "managed"
    | "desktop"
  >,
) {
  // The service reads this only after composition has finished. An explicit
  // return type keeps metadata inference independent of the dispatcher that
  // owns the same service; the catalog always comes from its actual handlers.
  function advertisedRpcMethods(): string[] {
    return [...dependencies.domainDispatcher.methods];
  }
  async function mobileAccessMetadata() {
    const [lan, tailnet] = await Promise.all([
      dependencies.mobileLan.status({ includeNetworkHint: false }).catch(() => undefined),
      dependencies.mobileTailnet.status({ includeNetworkHint: false }).catch(() => undefined),
    ]);
    // The route and TLS bootstrap must describe the same listener state.
    return {
      mobileRoutes: mobileRoutesFromStatus([lan, tailnet], dependencies.tunnels.publicPhoneUrls()),
      mobileTls: lan?.tls,
      mobileTlsTailnet: tailnet?.tls,
    };
  }
  async function callerCredential(principalId: string | undefined) {
    const authority = principalId
      ? await dependencies.engine.store.deviceAuthorityByHash(principalId)
      : undefined;
    return {
      ...(authority?.kind ? { kind: authority.kind } : {}),
      localDesktop: authority?.localDesktop === true,
      proofBound: authority?.binding !== undefined,
    };
  }
  async function snapshot({ principalId }: { principalId?: string }) {
    const [route, mobile, credential, acpProfiles, exactGitRewind] = await Promise.all([
      defaultRouteAddress(),
      mobileAccessMetadata(),
      callerCredential(principalId),
      dependencies.genericAcp.list(),
      dependencies.managed.exactGitRewind.enabled(),
    ]);
    return {
      protocolVersion: HOST_PROTOCOL_VERSION,
      environmentId: dependencies.engine.store.environmentId,
      name: currentHostname(),
      webControl: dependencies.webControl
        ? {
            origin: dependencies.webControl.origin,
            url: `${dependencies.webControl.origin}/control`,
          }
        : undefined,
      platform: process.platform,
      // Other ways to reach this machine; desktops learn them as SSH routes.
      addresses: reachableAddresses(undefined, route),
      // Phones learn the other ways to this Host from it (route selection).
      ...mobile,
      // Other computers may reach this Host through its public tunnel; phones never do.
      ...(dependencies.tunnels.publicHostUrl()
        ? { tunnelRoute: dependencies.tunnels.publicHostUrl() }
        : {}),
      // Every internet address open now; connected computers keep them as backup routes.
      publicRoutes: dependencies.tunnels.publicHostOrigins(),
      persistence: dependencies.engine.store.db.persistenceHealth(),
      gitRewindExecution: "host",
      // Only the caller's own credential: the principal id is its hash, resolved per request.
      credential,
      methods: advertisedRpcMethods(),
      ...(dependencies.buildIdentity ? { buildIdentity: dependencies.buildIdentity } : {}),
      // Older clients validate this list against Codex and Claude only.
      providers: [
        ...new Set([...dependencies.providers, ...(acpProfiles.length ? ["acp" as const] : [])]),
      ],
      capabilities: [
        "liveStream.v1",
        "models.routing.v1",
        "provider.defaults.v1",
        "browser.sessionScopes.v1",
        "browser.ownerPresentationScopes.v1",
        "browser.holder.v1",
        // `browser.status` with `activityOnly` is a passive read (see rpc-browser).
        "browser.activityRead.v1",
        "devices.holder.v1",
        "assistant.v1",
        ASSISTANT_BACKGROUND_SNAPSHOT,
        ASSISTANT_PASSIVE_PROFILE,
        VOICE_ROUTING_CAPABILITY,
        "desktop.control.v1",
        HOST_WS_READ_CAPABILITY,
        "transport.ws.sessions.v2",
        "transport.ws.devices.video.v1",
        DEVICE_MEDIA_CAPABILITY,
        "devices.touch.v1",
        "transport.ws.sessions.tail.v1",
        STREAM_REWIND_KEPT_CAPABILITY,
        "transport.ws.projects.delta.v1",
        SESSION_ROWS_CAPABILITY,
        SESSION_ROW_EXTRAS_CAPABILITY,
        MODEL_TRANSPORT_LIMITS_CAPABILITY,
        "sessions.approvalOccurrence.v1",
        "sessions.approvalGrants.v1",
        "sessions.desktopControlReceipts.v1",
        PROJECTLESS_SESSIONS_CAPABILITY,
        "transport.ws.queue.v2",
        "transport.ws.files.v2",
        "transport.ws.terminals.v2",
        "transport.ws.terminals.command.v1",
        "transport.ws.git.v2",
        "transport.ws.notes.v2",
        "transport.ws.tasks.v2",
        "transport.ws.epics.v2",
        "transport.ws.stewards.v2",
        "transport.ws.crews.v2",
        "transport.ws.devServers.v2",
        "transport.ws.sprints.v2",
        "transport.ws.automations.v2",
        "transport.ws.health.v2",
        "transport.ws.streams.v2",
        "transport.ws.bulk.v2",
        DEVICE_PROOF_CAPABILITY,
        WORKSPACE_CAPABILITIES.managed,
        WORKSPACE_CAPABILITIES.policy,
        WORKSPACE_CAPABILITIES.creationV2,
        "workspaces.delivery.v1",
        "workspaces.pr-publication.v1",
        "workspaces.lifecycle.v1",
        "workspaces.pinning.v1",
        ...(exactGitRewind
          ? [
              "sessions.git-rewind.experimental.v1",
              "sessions.git-rewind.v1",
              "sessions.git-rewind-undo.v1",
              "sessions.native-execution.v1",
              "sessions.native-rewind.v1",
            ]
          : []),
        "sessions.managedCreation.v1",
        "workspaces.native-activity.v1",
        "transport.ws.models.v1",
        "transport.ws.devices.v1",
        "transport.ws.devices.preview.mobile.v1",
        "transport.ws.voice.v1",
        "native.services.v1",
        "native.workspaces.v1",
        "native.services.delivery.v1",
        "native.services.workspace.format.bounded.v1",
        "native.services.delivery.ack.v1",
        "native.services.delivery.admission.v1",
        // An idle desktop take may be held open for `waitMs` (see the desktop relay).
        "native.services.conversation.desktop.take.wait.v1",
        "native.delivery.epochs.v2",
        "native.delivery.epochs.gaps.v1",
        "transport.ws.workspaces.cleanup.v1",
        // Decision models CRUD and install control (owner RPC; see the contract).
        "decisionModels.v1",
        DECISION_INSTALL_CAPABILITY,
        DECISION_OWNERSHIP_CAPABILITY,
        DECISION_ASSIST_CAPABILITY,
        ...(dependencies.buildIdentity ? ["build.identity.v1"] : []),
        // Offered only while a desktop window that can verify the password is beating.
        ...(dependencies.desktop.live.groupLock.ready() ? [GROUP_LOCK_REMOTE_CAPABILITY] : []),
        "terminals.v1",
        "mobile.pairing",
        "mobile.access",
        "desktop.access.v1",
        "push.expo.v1",
        // `push.register` honours `showDetails: false` and `channels: true`.
        "push.details.v1",
        // External MCP clients sign in through the Host's OAuth server; owners answer here.
        "mcp.oauth.consents.v1",
        // Sessions' MCP sign-ins wait for an owner device to claim them.
        "mcp.oauth.pending.v1",
        "tunnels.manage",
        "sessions",
        "sessions.references.v1",
        "sessions.createFirstTurn",
        "sessions.contextReplay.v1",
        "sessions.pages",
        "sessions.clientMessageId.v1",
        "sessions.sideQuestion",
        MESSAGE_SUGGESTION_CAPABILITY,
        "sessions.sideThreads.v1",
        "sessions.subagentMessage.v1",
        "sessions.longPoll",
        "sessions.lazyHistory",
        "sessions.block",
        "sessions.inlineVisual",
        "sessions.mcpApp.v1",
        "sessions.digests",
        "machine.changes",
        "machine.changes.inlineSync",
        "git.watch",
        "commands.status",
        "sessions.harnessSwitch",
        "sessions.steer",
        ...dependencies.providers
          .filter((id) => dependencies.engine.supportsSteer(id))
          .map(providerSteerCapability),
        "sessions.queue.claimDispatch",
        "sessions.rewind",
        "sessions.checkpoint-review",
        "sessions.edit-from-here.v1",
        "sessions.plan.review",
        "sessions.contextual",
        HOST_ADDITIONAL_DIRS_CAPABILITY,
        ...(dependencies.providers.includes("claude") &&
        dependencies.engine.supportsItemStop("claude")
          ? ["sessions.stopItem.claude"]
          : []),
        "projects.browse",
        "projects.clone",
        "projects.clone.progress",
        "projects.clone.v1",
        "projects.clone.start",
        "projects.clone.status",
        "projects.clone.cancel",
        PROJECTS_CLONE_JOBS_CAPABILITY,
        "workspaces.list",
        "workspaces.delivery.review",
        "workspaces.delivery.merge",
        "projects.directory.v1",
        // The environment stream carries `directory` (groups, privacy proof) beside `projects`.
        "projects.directory.stream.v1",
        "projects.icons.v1",
        "projects.sessionLayout.v1",
        "projects.createDirectory",
        "models.list",
        "models.providerAccounts.v1",
        "models.catalog.stream.v1",
        DELEGATION_MESSAGES_STREAM,
        "sessions.configure.providerAccount.v1",
        "crews.v1",
        "crews.tasks.v1",
        "crews.delete.v1",
        "crews.agent.delete-revision.v1",
        "crews.run-delete.v1",
        "crews.agent-groups.v1",
        "crews.agent-group-update.v1",
        "crews.access.v1",
        "crews.identity.v1",
        "crews.active.v1",
        "crews.managed-list.v1",
        "crews.member.ask.v1",
        "crews.tools.v1",
        CREW_MESSAGE_TRUNCATION_CAPABILITY,
        "approvals",
        "secrets.remoteAnswer.v1",
        "questions",
        "diff",
        "git.branches",
        "git.switch",
        "git.createBranch",
        "git.worktrees",
        "git.worktrees.light.v1",
        "git.worktreeCreate",
        "git.worktreeRemoval.v1",
        "files.read",
        "files.list",
        "files.index",
        "workspace.run",
        "workspace.browseDir",
        "files.search",
        "files.searchContent",
        "files.create",
        "files.write",
        "git.index",
        "git.fileDiff",
        "git.action",
        "git.actions",
        "git.stash.clearSnapshot",
        "git.management.snapshot.v1",
        "git.conflicts",
        "attachments.upload",
        "sessions.questionAttachments",
        "sessions.questionAttachments.v2",
        "attachments.resume",
        "attachments.ownership.v1",
        "attachments.read",
        "attachments.binary.v1",
        // `files.readGrant`, and `attachments.readGrant` by transcript path.
        "files.binary.v1",
        // Both grants take `preview: true` and then serve a small copy of a large PNG or JPEG.
        "files.imagePreview.v1",
        "sessions.draft",
        "sessions.plan",
        "sessions.shell",
        "shell.profiles",
        "shell.profile.compare.v1",
        "sessions.desktop",
        "sessions.desktopLive",
        "assistant.ownerActive",
        "drafts.presence.list.v1",
        "sessions.host-writer-retirement.v1",
        "sessions.queue",
        "sessions.queue.lease",
        "sync",
        "automations",
        "automations.host-migration",
        "automations.room.v1",
        "automations.project-tasks",
        "automations.project-scan",
        "automations.recipes",
        "automations.decision-guard",
        WORKFLOW_DETAILS_CAPABILITY,
        "automations.titles.v1",
        "automations.triggers.v1",
        "automations.events.v1",
        AUTOMATION_POST_EVENTS_CAPABILITY,
        AUTOMATION_NO_ELIGIBLE_MODEL_CAPABILITY,
        "tasks",
        "tasks.todo",
        "tasks.history.v1",
        "tasks.sprints.v1",
        "tasks.workspaces",
        "tasks.provider-accounts",
        "epics.direct-checkout",
        "epics.settings",
        "epics.final-review",
        "epics.decision-guard",
        WORK_ATTACHMENTS_CAPABILITY,
        WORK_COMPOSE_CAPABILITY,
        SESSION_WORK_CAPABILITY,
        "tasks.run-budget",
        "tasks.preflight",
        "tasks.helpers.v1",
        "tasks.evaluation",
        "tasks.reviewer-profile",
        "tasks.notes",
        "tasks.review-recheck",
        "tasks.finish-with-findings",
        "tasks.reorder-guard",
        "tasks.blocked-takeover",
        "tasks.continue-until-done",
        "epics",
        "stewards",
        "host.settings",
        ...agentDefaultsCapabilities(),
        "notes",
        "notes.sessionFilter.v1",
        "sessions.noteContext.v1",
        "sessions.inboxCard.v1",
        "sessions.inboxAsk.v1",
        "sessions.handoffCard.v1",
        SESSION_BRANCH_CAPABILITY,
        "sessions.secondOpinion.v1",
        "sessions.ciContext.v1",
        "sessions.agentText.v1",
        "sessions.automaticSend.v1",
        // Each mode is announced exactly while its own switch is on.
        ...(dependencies.engine.orchestratorOn ? [HOST_ORCHESTRATE_CAPABILITY] : []),
        ...(dependencies.engine.operatorOn ? [HOST_OPERATOR_CAPABILITY] : []),
        "history.import.desktop.v1",
        "projects.organization.desktop.v1",
        "preferences.desktop.v1",
        "worktrees.removal.desktop.v1",
        "git.selective.review",
        GITHUB_WORK_ITEMS,
        "usage.sessions.read",
        "usage.limits.read",
        "usage.quota.read",
        "usage.cost.read",
        "usage.planShare.v1",
        "usage.quotaHistory.v1",
        HOST_USAGE_ROWS,
        HOST_USAGE_LEDGER_CAPABILITY,
        COMPOSER_DRAFTS_CAPABILITY,
        COMPOSER_DRAFTS_SCOPED_CAPABILITY,
        SESSION_REMINDERS_CAPABILITY,
        SESSION_REMINDERS_SNOOZE_CAPABILITY,
        NOTES_ASSETS_CAPABILITY,
        DESKTOP_IMPORT_CAPABILITY,
        EDITOR_DRAFTS_CAPABILITY,
        SESSIONS_SEARCH_CAPABILITY,
        SESSIONS_FEED_CAPABILITY,
        HARNESS_COMMAND_CAPABILITY,
        USAGE_TURNS_CAPABILITY,
        ORCHESTRATION_RUNS_CAPABILITY,
        WORKTREE_SESSIONS_CAPABILITY,
        WORKTREE_REATTACH_CAPABILITY,
        SESSIONS_IMPORT_CAPABILITY,
        "pullRequests.link.v1",
        PULL_REQUESTS_SERVICE_CAPABILITY,
        PULL_REQUESTS_STREAM_CAPABILITY,
        PULL_REQUESTS_WRITE_CAPABILITY,
        PULL_REQUESTS_GUIDE_CAPABILITY,
        "providers.center.read",
        "providers.desktop.v1",
        "providers.desktop.metadata.v1",
        "providers.desktop.accountKind.v1",
        "ssh.workspace.desktop.v1",
        "terminals.pty.desktop.v1",
        "providers.desktop.quotaRefresh.v1",
        "providers.acp.patchMetadata",
        "host.access.read",
        "devices.paired",
        "devices.revokeOther",
        "devices.setManagement",
        "devices.setFileAccess",
        "devices.applyRecovery",
        "dev.servers.reviewed-impact",
        "inbox.attention",
        "inbox.providers.desktop",
        "inbox.messaging.v1",
        "inbox.messaging.compose.v1",
        "inbox.messaging.state.v1",
        "inbox.bundle.v1",
        "inbox.review.v1",
        "inbox.jiraBoard.v1",
        "device.host",
        "devices.preview.mobile.v1",
        DEVICE_VIEWER_CAPABILITY,
        "host.tools.machine-targets",
        "generic-acp-v1",
        "handoff-history-v1",
        "resources.diagnostics",
        "browser.shared.setup",
        "browser.shared",
        "browser.frames.binary.v1",
        "browser.embedded.v1",
        "browser.shared.viewport.v1",
        "browser.profiles.v1",
        BROWSER_DOWNLOADS_CAPABILITY,
        STUDIO_CAPABILITY,
        "conversation.tools.management.v1",
        "runtime.logs",
        "conversation.tools",
        "runtime.logs.monitors",
        "browser.annotation",
        "browser.input.v2",
        "browser.input.stream.v1",
        "browser.dialog.v1",
        "browser.wait.v1",
        "browser.appearance.v1",
        "browser.evaluate.v1",
        "browser.settings.v1",
        "devices.actions.v2",
        "devices.recording.v1",
        DEVICE_SOURCES_SSH_CAPABILITY,
        "dev.servers",
        "dev.servers.private-access",
        "dev.servers.tunnel.v1",
        "dev.servers.tunnel.v2",
        "voice.realtime.v1",
        "voice.realtime.v2",
        "voice.realtime.relay.v1",
        "voice.realtime.relay.v2",
        "voice.call.default.v1",
        "voice.realtime.typed-receipts.v1",
        "voice.realtime.work.v1",
        "voice.tools.v1",
        "personal.accounts.v1",
        "smartHome.v1",
        "webResearch.v1",
        "voice.diagnosis.v1",
        "voice.local.v1",
        "voice.cloud.v1",
        "voice.transcription-models.v1",
        // A paired phone may run the opt-in dictation cleanup (voice.dictation.process/cancel).
        "voice.dictation.cleanup.v1",
        "voice.local.setup.v1",
        "social.v1",
        "social.policy.reviewed.v1",
        "social.programs.v2",
      ],
    };
  }
  const environmentService = createEnvironmentService({ snapshot });
  return { advertisedRpcMethods, environmentService };
}
