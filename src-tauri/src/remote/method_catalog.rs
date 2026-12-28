/// The generic Inbox RPC can also read private messages or post comments. Only
/// the status discovery used by MCP settings is available through this bridge.
pub(super) fn allows_integration_discovery(
    method: &str,
    params: &serde_json::Value,
    environment: Option<&str>,
) -> bool {
    if !method.starts_with("inbox.provider.") {
        return true;
    }
    let Some(fields) = params.as_object() else {
        return false;
    };
    if environment.is_none_or(|id| id.trim().is_empty()) {
        return false;
    }
    if method == "inbox.provider.status" {
        return fields.is_empty();
    }
    let Some(id) = params["requestId"]
        .as_str()
        .and_then(|id| id.strip_prefix("mcp_managed_"))
    else {
        return false;
    };
    if id.is_empty()
        || id.len() > 108
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return false;
    }
    match method {
        "inbox.provider.request" => {
            params["action"] == "providers"
                && params["managed"] == true
                && fields.keys().all(|key| {
                    matches!(
                        key.as_str(),
                        "requestId" | "action" | "managed" | "projectId"
                    )
                })
                && fields
                    .get("projectId")
                    .is_none_or(|value| value.as_str().is_some_and(|id| !id.trim().is_empty()))
        }
        "inbox.provider.result" => fields.len() == 1,
        _ => false,
    }
}

pub(super) fn supported_remote_method(method: &str) -> bool {
    matches!(
        method,
        "social.request"
            | "personal.accounts"
            | "smartHome.status"
            | "smartHome.save"
            | "smartHome.test"
            | "smartHome.remove"
            | "smartHome.everyday"
            | "webResearch.status"
            | "modelRouting.catalogFacts"
            | "modelRouting.get"
            | "modelRouting.resolve"
            | "modelRouting.save"
            | "modelRouting.status"
            | "providerDefaults.get"
            | "providerDefaults.save"
            | "usage.planShare.read"
            | "usage.quota.read"
            | "usage.limits.read"
            | "usage.rows.read"
            | "usage.ledger.query"
            | "studio.capabilities"
            | "studio.status"
            | "studio.settings.get"
            | "studio.settings.update"
            | "studio.jobs.list"
            | "studio.jobs.cancel"
            | "assistant.request"
            | "assistant.ownerActive"
            | "approvals.mirror"
            | "approvals.list"
            | "approvals.decide"
            | "approvals.decisions"
            | "desktop.request"
            | "desktop.helper.request"
            | "workspaces.prepare"
            | "workspaces.prepare.status"
            | "workspaces.prepare.cancel"
            | "workspaces.renameBranch"
            | "workspaces.get"
            | "workspaces.list"
            | "workspaces.resume"
            | "workspaces.finish"
            | "workspaces.close"
            | "workspaces.exactGitRewind.get"
            | "workspaces.exactGitRewind.set"
            | "projects.workspacePolicy.get"
            | "projects.workspacePolicy.update"
            | "workspaces.featureClaims.list"
            | "workspaces.featureClaims.acquire"
            | "workspaces.featureClaims.release"
            | "sessions.rewind.plan"
            | "sessions.rewind.apply"
            | "sessions.rewind.undo"
            | "sessions.files.revertPlan"
            | "sessions.files.revert"
            | "workspaces.delivery.review"
            | "workspaces.delivery.merge"
            | "workspaces.delivery.publish"
            | "workspaces.delivery.publish.abandon"
            | "workspaces.cleanup.plan"
            | "workspaces.cleanup.apply"
            | "workspaces.cleanup.status"
            | "workspaces.storage.status"
            | "workspaces.pin"
            | "voice.local.inspect"
            | "voice.local.setup"
            | "voice.local.setupStatus"
            | "voice.local.models"
            | "voice.local.modelAction"
            | "voice.local.modelStatus"
            | "voice.local.modelCancel"
            | "voice.local.start"
            | "voice.local.transcribe"
            | "voice.local.keepAlive"
            | "voice.local.release"
            | "voice.local.speak"
            | "voice.local.speechNext"
            | "voice.local.speechCancel"
            | "voice.realtime.secret"
            | "voice.call.desktopDefault"
            | "voice.tools.list"
            | "voice.tools.call"
            | "voice.tools.cancelDesktop"
            | "voice.cloud.status"
            | "voice.cloud.setKey"
            | "voice.cloud.transcribe"
            | "voice.dictation.process"
            | "voice.dictation.cancel"
            | "voice.cloud.models"
            | "social.oauth.availability"
            | "social.oauth.begin"
            | "social.oauth.status"
            | "social.oauth.select"
            | "social.x.liveKey.store"
            | "social.token.connect"
            | "social.token.inspect"
            | "social.tiktok.creator"
            | "social.browser.availability"
            | "social.browser.begin"
            | "social.browser.status"
            | "social.browser.profile.read"
            | "social.browser.profile.update"
            | "social.browser.profile.follow"
            // Instagram owner operations use exact names.
            | "social.browser.instagram.recipient"
            | "social.browser.instagram.live"
            | "social.browser.instagram.post"
            | "social.browser.instagram.followers"
            | "social.browser.instagram.follow"
            | "social.browser.instagram.mentions"
            | "social.browser.instagram.comment-like"
            | "social.browser.instagram.earnings"
            | "social.browser.instagram.highlights"
            | "social.browser.instagram.highlight-change"
            | "social.browser.workflow.begin"
            | "social.browser.workflow.status"
            | "social.browser.workflow.cancel"
            | "social.browser.registration.advance"
            | "social.browser.registration.review"
            | "social.browser.registration.submit"
            | "social.browser.registration.reconcile"
            | "social.browser.view.frame"
            | "social.browser.view.input"
            | "social.browser.linkedin.analytics.profile"
            | "social.browser.linkedin.manage"
            | "social.monitoring.status"
            // Facebook owner requests still pass through Host admission.
            | "social.browser.facebook.monetization"
            | "social.facebook.live.encoder"
            | "social.media.upload"
            | "social.media.claim"
            | "social.media.transfer"
            | "social.media.releaseLogical"
            | "browser.claim"
            | "browser.close"
            | "browser.frame"
            | "browser.input"
            | "browser.dialog"
            | "browser.appearance"
            | "browser.open"
            | "browser.resize"
            | "browser.release"
            | "browser.status"
            | "browser.profiles.list"
            | "browser.profiles.sources"
            | "browser.profiles.update"
            | "browser.setup"
            | "browser.annotation.start"
            | "browser.annotation.hover"
            | "browser.annotation.select"
            | "browser.annotation.parent"
            | "browser.annotation.traverse"
            | "browser.annotation.clear"
            | "browser.annotation.read"
            | "browser.annotation.cancel"
            | "devServers.list"
            | "devServers.details"
            | "devServers.start"
            | "devServers.stop"
            | "devServers.kill"
            | "devServers.restart"
            | "devServers.logs"
            | "devServers.openExternal"
            | "devServers.linkTarget"
            | "devServers.tunnelAccess"
            | "devServers.setTunnelAccess"
            | "terminals.list"
            | "terminals.create"
            | "terminals.read"
            | "terminals.write"
            | "terminals.resize"
            | "terminals.interrupt"
            | "terminals.close"
            | "runtimeLogs.read"
            | "runtimeLogs.sources"
            | "runtimeLogs.monitors.list"
            | "runtimeLogs.monitors.start"
            | "runtimeLogs.monitors.stop"
            | "resources.read"
            | "diagnostics.logs.read"
            | "ollama.status"
            | "ollama.start"
            | "ollama.pull.start"
            | "ollama.pull.cancel"
            | "ollama.port.set"
            | "ollama.opencode.save"
            | "devices.status"
            | "devices.preflight"
            | "devices.preview"
            | "devices.preview.status"
            | "devices.setup"
            | "devices.start"
            | "devices.stop"
            | "devices.list"
            | "devices.paired"
            | "devices.revokeOther"
            | "devices.setManagement"
            | "devices.setFileAccess"
            | "devices.applyRecovery"
            | "host.access.read"
            | "devices.boot"
            | "devices.capture"
            | "devices.sources.list"
            | "devices.sources.save"
            | "devices.sources.remove"
            | "devices.sources.connect"
            | "devices.stream"
            | "devices.touch"
            | "devices.control.status"
            | "devices.control.claim"
            | "devices.control.release"
            | "devices.control.renew"
            | "devices.inspect"
            | "devices.action"
            | "environment.describe"
            | "mobile.access.status"
            | "mobile.access.enable"
            | "mobile.access.disable"
            | "desktop.access.status"
            | "desktop.access.setEnabled"
            | "desktop.nearby.list"
            | "desktop.nearby.answer"
            | "tunnels.status"
            | "tunnels.start"
            | "tunnels.stop"
            | "tunnels.credential"
            | "tunnels.phones"
            | "devices.bindProofKey"
            | "mobile.pairing.create"
            | "mobile.pairing.status"
            | "mobile.pairing.cancel"
            | "machine.changes"
            | "commands.status"
            | "projects.list"
            | "workItems.search"
            | "workItems.get"
            | "pullRequests.snapshot"
            | "pullRequests.forBranch"
            | "pullRequests.detail"
            | "pullRequests.activity"
            | "pullRequests.threadComments"
            | "pullRequests.diff"
            | "pullRequests.checkLog"
            | "pullRequests.checksRerun"
            | "pullRequests.filesViewed"
            | "pullRequests.setFilesViewed"
            | "pullRequests.action"
            | "pullRequests.comment"
            | "pullRequests.resolveThread"
            | "pullRequests.reaction"
            | "pullRequests.reviewers"
            | "pullRequests.labels"
            | "pullRequests.review.draft.get"
            | "pullRequests.review.draft.set"
            | "pullRequests.review.draft.discard"
            | "pullRequests.review.submit"
            | "pullRequests.links"
            | "pullRequests.linkSet"
            | "pullRequests.linkRemove"
            | "pullRequests.watchSet"
            | "pullRequests.guide.get"
            | "pullRequests.guide.write"
            | "pullRequests.guide.settings.get"
            | "pullRequests.guide.settings.set"
            | "pullRequests.quota"
            | "mcp.hub.loading.get"
            | "mcp.hub.servers"
            | "mcp.hub.probe"
            | "mcp.config.call"
            | "mcp.projectCredentials.status"
            | "mcp.projectCredentials.set"
            | "mcp.projectCredentials.clear"
            | "mcp.hub.loading.set"
            | "mcp.oauth.start"
            | "mcp.oauth.complete"
            | "mcp.oauth.cancel"
            | "mcp.oauth.status"
            | "mcp.oauth.signOut"
            | "mcp.oauth.consents.list"
            | "mcp.oauth.consents.decide"
            | "mcp.oauth.pending.list"
            | "mcp.oauth.pending.claim"
            | "mcp.oauth.pending.dismiss"
            | "mcp.tokens.create"
            | "mcp.tokens.list"
            | "mcp.tokens.revoke"
            | "mcp.remote.status"
            | "mcp.remote.set"
            | "inbox.provider.status"
            | "inbox.provider.request"
            | "inbox.provider.result"
            | "projects.browse"
            | "projects.createDirectory"
            | "projects.open"
            | "projects.clone"
            | "projects.clone.progress"
            | "projects.clone.start"
            | "projects.sessionLayout.read"
            | "projects.sessionLayout.apply"
            | "projects.clone.status"
            | "projects.clone.cancel"
            | "models.list"
            | "appearance.backgroundSuggestions"
            | "appearance.jobs.start"
            | "appearance.jobs.list"
            | "appearance.jobs.result"
            | "appearance.jobs.cancel"
            | "appearance.jobs.dismiss"
            | "assistant.builder.interview"
            | "assistant.builder.avatarGenerate"
            | "assistant.builder.avatarRead"
            | "sessions.list"
            | "sessions.deletedIds"
            | "projects.rebase"
            | "notes.get"
            | "notes.upsert"
            | "notes.delete"
            | "sessions.update"
            | "sessions.pin.state"
            | "sessions.pin.apply"
            | "sessions.pin.receipt"
            | "sessions.delete"
            | "sessions.sync"
            | "sessions.page"
            | "sessions.sideQuestion"
            | "sessions.sideThreads.read"
            | "sessions.sideThreads.change"
            | "sessions.subagentMessage"
            | "sessions.approvalGrants.list"
            | "sessions.approvalGrants.revoke"
            | "sessions.contextual.preview"
            | "sessions.block"
            | "sessions.inlineVisual"
            | "sessions.mcpApp.callTool"
            | "sessions.mcpApp.readResource"
            | "sessions.mcpApp.modelContext"
            | "sessions.workedTime"
            | "sessions.syncChunk"
            | "sessions.adopted"
            | "sessions.desktopLive"
            | "sessions.queue.get"
            | "sessions.queue.change"
            | "sessions.queue.claim"
            | "sessions.queue.finish"
            | "sessions.queue.lease"
            | "sessions.queue.release"
            | "sessions.runLease"
            | "commands.dispatch"
            | "attachments.upload"
            | "attachments.status"
            | "attachments.read"
            | "attachments.claim"
            | "attachments.claims"
            | "attachments.release"
            | "devices.revokeSelf"
            | "git.diff"
            | "git.branches"
            | "git.switch"
            | "git.createBranch"
            | "git.worktrees"
            | "git.worktreeCreate"
            | "git.worktreeRemovalReview"
            | "git.worktreeRemove"
            | "files.read"
            | "files.list"
            | "files.index"
            | "workspace.run"
            | "files.search"
            | "files.searchContent"
            | "files.create"
            | "files.write"
            | "git.index"
            | "git.generateText"
            | "git.fileDiff"
            | "git.action"
            | "sync.pull"
            | "sync.push"
            | "shell.profiles"
            | "shell.setProfile"
            | "sessions.get"
            | "automations.list"
            | "automations.preview"
            | "automations.propose"
            | "automations.save"
            | "automations.delete"
            | "automations.runs"
            | "automations.runNow"
            | "automations.stopRun"
            | "automations.decide"
            | "crews.active.list"
            | "crews.member.ask"
            | "crews.list"
            | "crews.schema"
            | "crews.inspect"
            | "crews.save"
            | "crews.delete"
            | "crews.deleteRun"
            | "crews.agent.save"
            | "crews.agent.delete"
            | "crews.agent.group.update"
            | "crews.pools.list"
            | "crews.pools.save"
            | "crews.pools.delete"
            | "crews.start"
            | "crews.get"
            | "crews.assign"
            | "crews.request"
            | "crews.resolve"
            | "crews.respond"
            | "crews.answer"
            | "crews.pause"
            | "crews.stop"
            | "crews.resume"
            | "crews.accept"
            | "crews.finish"
            | "tasks.list"
            | "tasks.snapshotWithCursor"
            | "tasks.events"
            | "tasks.preflight"
            | "tasks.helpers"
            | "tasks.evaluation.save"
            | "tasks.save"
            | "tasks.move"
            | "tasks.start"
            | "tasks.finishWithFindings"
            | "tasks.reorder"
            | "tasks.retarget"
            | "tasks.notes.read"
            | "tasks.notes.resolve"
            | "tasks.review.recheck"
            | "tasks.delete"
            | "sprints.list"
            | "sprints.get"
            | "sprints.create"
            | "sprints.update"
            | "sprints.start"
            | "sprints.complete"
            | "sprints.archive"
            | "sprints.plan"
            | "sprints.report"
            | "sprints.ingest"
            | "sprints.epicContext"
            | "epics.list"
            | "epics.final-review.recheck"
            | "epics.create"
            | "epics.update"
            | "epics.approve"
            | "epics.replan"
            | "epics.cancel"
            | "epics.delete"
            | "work.compose"
            | "work.forSession"
            | "stewards.list"
            | "stewards.save"
            | "stewards.delete"
            | "stewards.runNow"
            | "stewards.decline"
            | "decisionModels.catalog.get"
            | "liveStream.status"
            | "liveStream.start"
            | "liveStream.stop"
            | "liveStream.demo"
            | "liveStream.report"
            | "liveStream.obsSetup"
            | "liveStream.obsStream"
            | "liveStream.obsCredentials"
            | "liveStream.eulerKey"
            | "liveStream.live.accounts"
            | "liveStream.live.status"
            | "liveStream.live.start"
            | "liveStream.live.stop"
            | "decisionModels.decide"
            | "decision.assist"
            | "decisionModels.discovery.results"
            | "decisionModels.discovery.scan"
            | "decisionModels.discovery.cancel"
            | "decisionModels.discovery.settings.get"
            | "decisionModels.discovery.settings.set"
            | "decisionModels.firstRun.get"
            | "decisionModels.firstRun.set"
            | "decisionModels.local.hardware"
            | "decisionModels.local.recommend"
            | "decisionModels.local.plan"
            | "decisionModels.local.install"
            | "decisionModels.local.installStart"
            | "decisionModels.local.installProgress"
            | "decisionModels.local.cancelInstall"
            | "decisionModels.local.start"
            | "decisionModels.local.stop"
            | "decisionModels.local.uninstall"
            | "decisionModels.local.status"
            | "decisionModels.manual.verify"
            | "decisionModels.routing.get"
            | "decisionModels.routing.set"
            | "activity.record"
            | "activity.days"
            | "activity.summary"
            | "secrets.owner.list"
            | "secrets.input.list"
            | "secrets.input.answer"
            | "drafts.presence.report"
            | "projects.groups.unlock"
            | "projects.groups.authorizeHidden"
            | "projects.groups.lock"
            | "projects.groups.setHidden"
            | "secrets.owner.revoke"
            | "sessions.lifecycle.get"
            | "sessions.lifecycle.list"
            | "sessions.lifecycle.settle"
            | "sessions.lifecycle.unsettle"
            | "sessions.lifecycle.configure"
            | "sessions.taskLink.get"
            | "sessions.taskLink.link"
            | "sessions.taskLink.unlink"
            | "decisionModels.sources.list"
            | "decisionModels.sources.add"
            | "decisionModels.sources.update"
            | "decisionModels.sources.remove"
            | "decisionModels.sources.test"
            | "decisionModels.sources.evaluate"
            | "host.settings.get"
            | "host.settings.save"
            | "bykit.update.check"
            | "bykit.update.install"
            // Owner RPCs the Host answers by name (no dot or a different spelling), also for a
            // remote project: ACP agent settings and the handoff archive of a conversation.
            | "generic_acp_list"
            | "generic_acp_registry"
            | "generic_acp_install"
            | "generic_acp_cancel_install"
            | "generic_acp_remove"
            | "generic_acp_save"
            | "handoff_history_save"
            // A reminder lives on the Host that owns its session, on any computer.
            | "sessionReminders.list"
            | "sessionReminders.set"
            | "sessionReminders.clear"
            // The desktop's own records live on this computer's Host; `local_host_only_method`
            // keeps every one of these away from other machines.
            | "harness.command"
            | "assistantDrafts.backups.list"
            | "assistantDrafts.backups.read"
            | "assistantDrafts.backups.save"
            | "composerDrafts.list"
            | "composerDrafts.set"
            | "composerDrafts.clear"
            | "editorDrafts.put"
            | "editorDrafts.read"
            | "editorDrafts.clear"
            | "editorDrafts.inventory"
            | "editorDrafts.hide"
            | "notes.list"
            | "notes.search"
            | "notes.images.save"
            | "notes.images.read"
            | "notes.images.discard"
            | "orchestration.runs.save"
            | "orchestration.runs.load"
            | "queues.attachmentIds"
            | "sessions.import"
            | "sessions.importKeys"
            | "sessions.search"
            | "sessions.searchContent"
            | "usage.turns.read"
            | "usage.quotaHistory.read"
            | "usage.quotaHistory.import"
            | "worktrees.reattach"
            | "worktrees.sessions"
    )
}

/// Methods only this computer's Host may answer: the desktop keeps its drafts, notes,
/// imports, usage and provider commands there, and only this machine's provider binaries,
/// credentials and checkouts are meant by them. A remote machine never receives them.
pub(super) fn local_host_only_method(method: &str) -> bool {
    matches!(
        method,
        "personal.accounts"
            | "smartHome.status"
            | "smartHome.save"
            | "smartHome.test"
            | "smartHome.remove"
            | "smartHome.everyday"
            | "webResearch.status"
            | "harness.command"
            | "assistantDrafts.backups.list"
            | "assistantDrafts.backups.read"
            | "assistantDrafts.backups.save"
            | "composerDrafts.list"
            | "composerDrafts.set"
            | "composerDrafts.clear"
            | "editorDrafts.put"
            | "editorDrafts.read"
            | "editorDrafts.clear"
            | "editorDrafts.inventory"
            | "editorDrafts.hide"
            | "notes.list"
            | "notes.search"
            | "notes.images.save"
            | "notes.images.read"
            | "notes.images.discard"
            | "orchestration.runs.save"
            | "orchestration.runs.load"
            | "queues.attachmentIds"
            | "sessions.import"
            | "sessions.importKeys"
            | "sessions.search"
            | "sessions.searchContent"
            | "usage.turns.read"
            | "usage.quotaHistory.read"
            | "usage.quotaHistory.import"
            | "worktrees.reattach"
            | "worktrees.sessions"
    )
}

pub(super) fn local_host_method_allowed(method: &str, local_host: bool) -> bool {
    !local_host_only_method(method) || local_host
}

/// Source edits without credentials may target any Host. Keys stay on the desktop's local Host.
pub(super) fn decision_model_key_allowed(
    method: &str,
    has_api_key: bool,
    local_host: bool,
) -> bool {
    !matches!(
        method,
        "decisionModels.sources.add" | "decisionModels.sources.update"
    ) || !has_api_key
        || local_host
}

pub(super) fn live_stream_method_allowed(method: &str, local_host: bool) -> bool {
    !matches!(
        method,
        "liveStream.eulerKey"
            | "liveStream.obsCredentials"
            | "liveStream.live.accounts"
            | "liveStream.live.status"
            | "liveStream.live.start"
            | "liveStream.live.stop"
    ) || local_host
}

#[cfg(test)]
mod tests {
    use super::{
        decision_model_key_allowed, live_stream_method_allowed, local_host_method_allowed,
        supported_remote_method,
    };

    const LOCAL_HOST_ONLY: [&str; 36] = [
        "personal.accounts",
        "smartHome.status",
        "smartHome.save",
        "smartHome.test",
        "smartHome.remove",
        "smartHome.everyday",
        "webResearch.status",
        "harness.command",
        "assistantDrafts.backups.list",
        "assistantDrafts.backups.read",
        "assistantDrafts.backups.save",
        "composerDrafts.list",
        "composerDrafts.set",
        "composerDrafts.clear",
        "editorDrafts.put",
        "editorDrafts.read",
        "editorDrafts.clear",
        "editorDrafts.inventory",
        "editorDrafts.hide",
        "notes.list",
        "notes.search",
        "notes.images.save",
        "notes.images.read",
        "notes.images.discard",
        "orchestration.runs.save",
        "orchestration.runs.load",
        "queues.attachmentIds",
        "sessions.import",
        "sessions.importKeys",
        "sessions.search",
        "sessions.searchContent",
        "usage.turns.read",
        "usage.quotaHistory.read",
        "usage.quotaHistory.import",
        "worktrees.reattach",
        "worktrees.sessions",
    ];

    #[test]
    fn desktop_records_pass_to_this_computers_host_only() {
        for method in LOCAL_HOST_ONLY {
            assert!(supported_remote_method(method), "{method}");
            assert!(!local_host_method_allowed(method, false), "{method}");
            assert!(local_host_method_allowed(method, true), "{method}");
        }
        for method in [
            "harness.command.anything",
            "sessionReminders.takeDue",
            "smartHome.anything",
        ] {
            assert!(!supported_remote_method(method), "{method}");
        }
    }

    #[test]
    fn reminders_acp_settings_and_handoff_archive_pass_to_any_machine() {
        for method in [
            "sessionReminders.list",
            "sessionReminders.set",
            "sessionReminders.clear",
            "generic_acp_list",
            "generic_acp_registry",
            "generic_acp_install",
            "generic_acp_cancel_install",
            "generic_acp_remove",
            "generic_acp_save",
            "handoff_history_save",
        ] {
            assert!(supported_remote_method(method), "{method}");
            assert!(local_host_method_allowed(method, false), "{method}");
        }
        assert!(!supported_remote_method("generic_acp_anything"));
        assert!(!supported_remote_method("handoff_history_read"));
    }

    #[test]
    fn mcp_oauth_consents_pass_to_any_machine_by_exact_name() {
        for method in ["mcp.oauth.consents.list", "mcp.oauth.consents.decide"] {
            assert!(supported_remote_method(method), "{method}");
            assert!(local_host_method_allowed(method, false), "{method}");
        }
        assert!(!supported_remote_method("mcp.oauth.consents.anything"));
    }

    #[test]
    fn mcp_sign_in_requests_pass_to_any_machine_by_exact_name() {
        for method in [
            "mcp.oauth.pending.list",
            "mcp.oauth.pending.claim",
            "mcp.oauth.pending.dismiss",
        ] {
            assert!(supported_remote_method(method), "{method}");
            assert!(local_host_method_allowed(method, false), "{method}");
        }
        assert!(!supported_remote_method("mcp.oauth.pending.anything"));
    }

    #[test]
    fn mcp_remote_access_setting_passes_by_exact_name() {
        for method in ["mcp.remote.status", "mcp.remote.set"] {
            assert!(supported_remote_method(method), "{method}");
            assert!(local_host_method_allowed(method, false), "{method}");
        }
        assert!(!supported_remote_method("mcp.remote.anything"));
    }

    #[test]
    fn live_stream_admits_exact_names_and_keeps_sensitive_operations_local() {
        for method in [
            "liveStream.eulerKey",
            "liveStream.obsCredentials",
            "liveStream.live.accounts",
            "liveStream.live.status",
            "liveStream.live.start",
            "liveStream.live.stop",
        ] {
            assert!(supported_remote_method(method));
            assert!(!live_stream_method_allowed(method, false));
            assert!(live_stream_method_allowed(method, true));
        }
        for method in [
            "liveStream.status",
            "liveStream.obsStream",
            "liveStream.report",
        ] {
            assert!(supported_remote_method(method));
            assert!(live_stream_method_allowed(method, false));
        }
        assert!(!supported_remote_method("liveStream.anything"));
        assert!(!supported_remote_method("liveStream.live.anything"));
    }

    #[test]
    fn plan_share_read_is_allowed_by_the_native_bridge() {
        assert!(supported_remote_method("usage.planShare.read"));
        assert!(supported_remote_method("usage.quota.read"));
        assert!(!supported_remote_method("usage.planShare.write"));
    }

    #[test]
    fn every_manifest_appearance_method_is_admitted() {
        let manifest: serde_json::Value = serde_json::from_str(include_str!(
            "../../../src/shared/model/host-contracts/generated/manifest.json"
        ))
        .unwrap();
        let methods = manifest["methods"].as_object().unwrap();
        let appearance: Vec<_> = methods
            .keys()
            .filter(|name| name.starts_with("appearance."))
            .collect();
        assert!(!appearance.is_empty());
        for name in appearance {
            assert!(supported_remote_method(name), "{name}");
        }
    }

    #[test]
    fn secret_inputs_use_exact_owner_method_names() {
        assert!(supported_remote_method("secrets.input.list"));
        assert!(supported_remote_method("secrets.input.answer"));
        assert!(!supported_remote_method("secrets.input.anything"));
    }

    #[test]
    fn git_generation_forwards_only_the_named_operation() {
        assert!(supported_remote_method("git.generateText"));
        assert!(!supported_remote_method("git.generateAnything"));
    }

    #[test]
    fn decision_source_edits_preserve_credential_locality() {
        for method in [
            "decisionModels.sources.add",
            "decisionModels.sources.update",
        ] {
            assert!(supported_remote_method(method));
            assert!(decision_model_key_allowed(method, false, false));
            assert!(decision_model_key_allowed(method, false, true));
            assert!(!decision_model_key_allowed(method, true, false));
            assert!(decision_model_key_allowed(method, true, true));
        }
        assert!(!supported_remote_method("decisionModels.sources.anything"));
    }

    #[test]
    fn decision_assist_admits_exact_method_name_only() {
        assert!(supported_remote_method("decision.assist"));
        assert!(local_host_method_allowed("decision.assist", false));
        assert!(!supported_remote_method("decision.anything"));
    }

    #[test]
    fn every_manifest_decision_method_is_admitted() {
        let manifest: serde_json::Value = serde_json::from_str(include_str!(
            "../../../src/shared/model/host-contracts/generated/manifest.json"
        ))
        .unwrap();
        let methods = manifest["methods"].as_object().unwrap();
        let decision_methods: Vec<_> = methods
            .keys()
            .filter(|name| name.starts_with("decision.") || name.starts_with("decisionModels."))
            .collect();
        assert!(!decision_methods.is_empty());
        for name in decision_methods {
            assert!(supported_remote_method(name), "{name}");
            assert!(local_host_method_allowed(name, false), "{name}");
        }
        assert!(!supported_remote_method("decisionModels.anything"));
    }

    #[test]
    fn media_custody_uses_exact_method_names_without_a_prefix_grant() {
        for method in [
            "social.media.claim",
            "social.media.transfer",
            "social.media.releaseLogical",
        ] {
            assert!(supported_remote_method(method));
        }
        assert!(!supported_remote_method("social.media.releaseAll"));
        assert!(!supported_remote_method("social.media.claim.anything"));
    }

    #[test]
    fn instagram_management_only_forwards_named_operations() {
        for method in [
            "social.browser.instagram.recipient",
            "social.browser.instagram.live",
            "social.browser.instagram.post",
            "social.browser.instagram.followers",
            "social.browser.instagram.follow",
            "social.browser.instagram.mentions",
            "social.browser.instagram.comment-like",
            "social.browser.instagram.earnings",
            "social.browser.instagram.highlights",
            "social.browser.instagram.highlight-change",
        ] {
            assert!(supported_remote_method(method));
        }
        assert!(!supported_remote_method(
            "social.browser.instagram.stream-key"
        ));
        assert!(!supported_remote_method(
            "social.browser.instagram.recipient.anything"
        ));
    }

    #[test]
    fn every_manifest_pull_request_method_is_admitted() {
        let manifest: serde_json::Value = serde_json::from_str(include_str!(
            "../../../src/shared/model/host-contracts/generated/manifest.json"
        ))
        .unwrap();
        let methods = manifest["methods"].as_object().unwrap();
        let pull_requests: Vec<_> = methods
            .keys()
            .filter(|name| name.starts_with("pullRequests."))
            .collect();
        assert!(!pull_requests.is_empty());
        for name in pull_requests {
            assert!(supported_remote_method(name), "{name}");
            assert!(local_host_method_allowed(name, false), "{name}");
        }
        assert!(!supported_remote_method("pullRequests.anything"));
    }

    #[test]
    fn device_sources_browser_and_session_methods_use_exact_names() {
        for method in [
            "devices.sources.list",
            "devices.sources.save",
            "devices.sources.remove",
            "devices.sources.connect",
            "browser.dialog",
            "browser.appearance",
            "browser.annotation.parent",
            "browser.annotation.traverse",
            "sessions.approvalGrants.list",
            "sessions.approvalGrants.revoke",
            "sessions.contextual.preview",
        ] {
            assert!(supported_remote_method(method), "{method}");
            assert!(local_host_method_allowed(method, false), "{method}");
        }
        assert!(!supported_remote_method("devices.sources.anything"));
        assert!(!supported_remote_method("sessions.approvalGrants.anything"));
    }

    #[test]
    fn inbox_provider_discovery_is_status_only() {
        use super::allows_integration_discovery as allows;
        use serde_json::json;
        let request = "inbox.provider.request";
        let result = "inbox.provider.result";
        let env = Some("remote");
        let mut input = json!({"requestId":"mcp_managed_test","managed":true,"action":"providers"});
        assert!(allows(request, &input, env));
        assert!(!allows(request, &input, None));
        assert!(allows(
            result,
            &json!({"requestId":"mcp_managed_test"}),
            env
        ));
        assert!(!allows(result, &json!({"requestId":"unrelated"}), env));
        for action in [
            "list",
            "message-page",
            "message-reply",
            "message-mark-read",
            "message-archive",
            "message-unarchive",
            "comment",
        ] {
            input["action"] = json!(action);
            assert!(!allows(request, &input, env));
        }
    }

    #[test]
    fn inbox_provider_methods_use_exact_names() {
        for method in [
            "inbox.provider.status",
            "inbox.provider.request",
            "inbox.provider.result",
        ] {
            assert!(supported_remote_method(method), "{method}");
            assert!(local_host_method_allowed(method, false), "{method}");
        }
        assert!(!supported_remote_method("inbox.provider.anything"));
    }
}
