/** The owner's external MCP connections (GitHub, Jira and others). Calls and connection
 * changes keep their native owner approval; without a project only user-level connections exist. */
export function voiceExternalMcpAction(action: string) {
  return [
    "mcp.servers.list",
    "mcp.servers.describe",
    "mcp.tools.call",
    "mcp.list",
    "mcp.apply",
    "mcp.setEnabled",
    "mcp.signIn",
  ].includes(action);
}

export const PROJECT_VOICE_DEVICE_ACTIONS = [
  "devices.status",
  "devices.preflight",
  "devices.preview",
  "devices.preview.status",
  "devices.start",
  "devices.boot",
  "devices.capture",
  "devices.control.status",
  "devices.control.claim",
  "devices.control.release",
  "devices.control.renew",
  "devices.inspect",
  "devices.action",
] as const;
export type ProjectVoiceDeviceAction = (typeof PROJECT_VOICE_DEVICE_ACTIONS)[number];
const projectVoiceDeviceActions: ReadonlySet<string> = new Set(PROJECT_VOICE_DEVICE_ACTIONS);
export const projectVoiceDeviceAction = (action: string): action is ProjectVoiceDeviceAction =>
  projectVoiceDeviceActions.has(action);

/** Global Inbox targets come from native visible-project discoveries and Jira board snapshots. */
export function voiceRoomInboxAction(action: string) {
  return [
    "inbox.list",
    "inbox.providers.status",
    "inbox.providers.connections",
    "inbox.providers.list",
    "inbox.details",
    "inbox.thread",
    "inbox.comment",
    "inbox.reviewContext",
    "inbox.review",
    "inbox.prAction",
    "inbox.result",
    "inbox.jira.boards",
    "inbox.jira.board",
    "inbox.jira.transitions",
    "inbox.jira.transition",
    "inbox.jira.move",
  ].includes(action);
}

/** Remote Host grants and social sends run through the Room dispatcher in the Global scope. */
export function voiceRoomRelayAction(action: string) {
  return [
    "remote.grants.list",
    "remote.call",
    "remote.result",
    "social.send.propose",
    "social.send.status",
  ].includes(action);
}

/** Social tools of the Global scope that name no single account: discovery and owner operations. */
export function voiceSocialAccountless(action: string) {
  return [
    "accounts.list",
    "accounts.directory",
    "owner.operations",
    "owner.read",
    "owner.run",
  ].includes(action);
}

/** Desktop writes retain their exact native approval, allowlist and ref gates. */
export function voiceGlobalToolAllowed(family: string, action: string) {
  if (family === "conversation" && voiceRoomInboxAction(action)) return true;
  if (family === "conversation" && voiceExternalMcpAction(action)) return true;
  if (family === "conversation" && voiceRoomRelayAction(action)) return true;
  if (
    family === "conversation" &&
    ["environment.describe", "environment.persistence.status", "sync.status"].includes(action)
  )
    return true;
  if (
    family === "conversation" &&
    [
      // Owner-chosen Assistant folders only: reads need no approval, writes and every
      // command run keep their exact native approval (or the owner's explicit setting).
      "files.roots",
      "files.inspect",
      "files.list",
      "files.index",
      "files.search",
      "files.searchContent",
      "files.read",
      "files.create",
      "files.write",
      "files.rename",
      "files.move",
      "files.copy",
      "files.delete",
      "files.operation.status",
      "commands.run",
      "commands.run.status",
      "commands.run.cancel",
    ].includes(action)
  )
    return true;
  if (family === "social")
    return (
      voiceSocialAccountless(action) ||
      [
        "inbox.list",
        "thread.read",
        "thread.page",
        "policy.get",
        "capabilities.get",
        "replies.draft",
        "messages.draft",
        "comments.draft",
        "drafts.read",
        "drafts.update",
      ].includes(action)
    );
  if (
    family === "conversation" &&
    ["observations.read", "observations.ack", "observations.resnapshot"].includes(action)
  )
    return true;
  // Computer use acts on owner-approved apps, not on a project; the owner's permission mode,
  // app approvals, presence and Stop gate every call in both scopes.
  if (
    family === "conversation" &&
    (voiceDesktopObservation(action) || voiceDesktopInputAction(action))
  )
    return true;
  if (
    family === "conversation" &&
    [
      "notebook.list",
      "notebook.get",
      "notebook.create",
      "notebook.update",
      "notebook.delete",
    ].includes(action)
  )
    return true;
  return (
    family === "conversation" &&
    [
      "tools.list",
      "tools.search",
      "tools.describe",
      "tools.status",
      "tools.selfCheck",
      "mail.accounts",
      "mail.list",
      "mail.search",
      "mail.read",
      "mail.draft",
      "mail.send",
      "mail.reply",
      "mail.archive",
      "mail.markRead",
      "calendar.list",
      "calendar.events",
      "calendar.free",
      "calendar.create",
      "calendar.update",
      "calendar.delete",
      "home.status",
      "home.devices",
      "home.state",
      "home.scenes",
      "home.control",
      "web.search",
      "web.read",
      "tools.diagnose",
      "tools.repair",
      "voice.window.tools",
      "voice.window.read",
      "voice.window.call",
      "models.pool.list",
      // Host-wide reads: no project identity involved.
      "host.limits.status",
      "shell.profiles",
      "devices.list",
      "preferences.read",
      "preferences.patch",
      "preferences.status",
      "providers.status",
      "providers.quota.refresh",
      "providers.operation.status",
      "projects.organization.read",
      "projects.organization.register",
      "servers.list",
      "servers.get",
      "servers.ssh.execute",
      "servers.ssh.status",
      "servers.ssh.cancel",
      "servers.ssh.save",
      "servers.ssh.remove",
    ].includes(action)
  );
}

function voiceDesktopObservation(action: string) {
  return [
    "desktop.status",
    "desktop.snapshot",
    "desktop.windows.list",
    "desktop.find",
    "desktop.screenshot",
    "desktop.wait",
    "desktop.ocr",
    "desktop.apps.list",
    "desktop.files.find",
    "desktop.monitors.list",
    "desktop.waitFor",
  ].includes(action);
}

export function voiceDesktopInputAction(action: string) {
  return [
    "desktop.launch",
    "desktop.clipboard",
    "desktop.act",
    "desktop.click",
    "desktop.setValue",
    "desktop.press",
    "desktop.window",
    "desktop.pointer",
    "desktop.open",
    "desktop.files.manage",
    "desktop.workflow",
    "desktop.system",
  ].includes(action);
}
export function voiceThreadToolAllowed(family: string, action: string) {
  if (family === "conversation" && action === "browser.operation.status") return true;
  if (
    family === "conversation" &&
    [
      "terminals.list",
      "terminals.read",
      "terminals.create",
      "terminals.write",
      "terminals.interrupt",
      "terminals.close",
      "terminals.operation.status",
      "commands.run",
      "commands.run.status",
      "commands.run.cancel",
      "browser.status",
      "browser.claim",
      "browser.release",
      "browser.open",
      "browser.frame",
      "browser.read",
      "browser.resize",
      "browser.preview",
      "browser.input",
      "browser.dialog",
      "browser.wait",
      "browser.appearance",
      "browser.close",
      "browser.recording.start",
      "browser.recording.stop",
      "browser.recording.status",
      "pullRequests.assistantWatch",
      "pullRequests.assistantUnwatch",
      "pullRequests.assistantWatches",
      "sessions.follow",
      "sessions.unfollow",
    ].includes(action)
  )
    return true;
  if (
    family === "conversation" &&
    [
      "files.inspect",
      "files.list",
      "files.index",
      "files.search",
      "files.searchContent",
      "files.read",
      "files.create",
      "files.write",
      "files.rename",
      "files.move",
      "files.copy",
      "files.delete",
      "files.operation.status",
      "devServers.list",
      "devServers.details",
      "devServers.logs",
      "devServers.start",
      "devServers.stop",
      "devServers.restart",
      "devServers.operation.status",
    ].includes(action)
  )
    return true;
  if (
    family === "conversation" &&
    ["sessions.create", "sessions.submit", "sessions.submit.status", "sessions.stop"].includes(
      action,
    )
  )
    return true;
  if (
    family === "conversation" &&
    [
      "notebook.list",
      "notebook.get",
      "notebook.create",
      "notebook.update",
      "notebook.delete",
      "workspace.projects.select",
      "workspace.operation.status",
      "workspace.sessions.create",
      "workspace.sessions.open",
      "workspace.sessions.submit",
      "workspace.sessions.submit.status",
      "workspace.sessions.stop",
    ].includes(action)
  )
    return true;
  if (family === "social" || family === "runtime-logs") return true;
  if (family !== "conversation") return false;
  if (projectVoiceDeviceAction(action)) return true;
  return (
    [
      "crews.list",
      "crews.schema",
      "crews.inspect",
      "crews.get",
      "crews.definitions.list",
      "crews.definition.get",
      "crews.agents.list",
      "crews.agent.get",
      "crews.runs.list",
      "crews.active.list",
      "crews.save",
      "crews.agent.save",
      "crews.start",
      "crews.member.ask",
      "crews.assign",
      "crews.request",
      "crews.resolve",
      "crews.pause",
      "crews.stop",
      "crews.resume",
      "crews.accept",
      "crews.finish",
      "crews.answer",
    ].includes(action) ||
    [
      // Read-only project views; no approval needed.
      "git.index",
      "git.fileDiff",
      "git.branches",
      "git.worktrees",
      "models.list",
      "usage.sessions.read",
      "skills.search",
      "skills.read",
      "devices.list",
      "logs.monitors.list",
      "attachments.list",
      "attachments.read",
      // runNow is natively reviewed with the stored steward; changing one stays in a session.
      "stewards.list",
      "stewards.get",
      "stewards.runNow",
    ].includes(action) ||
    [
      "projects.browse",
      "projects.createDirectory",
      "projects.open",
      "git.stash",
      "git.pull",
      "git.pushPreview",
      "git.push",
      "git.mergePreview",
      "git.merge",
    ].includes(action) ||
    [
      "environment.describe",
      "environment.persistence.status",
      "sync.status",
      "tunnels.status",
      "mobile.access.status",
      "events.subscribe",
    ].includes(action) ||
    [
      "sessions.configuration",
      "sessions.message",
      "sessions.cancel",
      "sessions.configure",
      "sessions.contextual.preview",
      "sessions.contextual.create",
      "sessions.draft",
    ].includes(action) ||
    [
      "sprints.list",
      "sprints.get",
      "sprints.report",
      "sprints.create",
      "sprints.update",
      "sprints.start",
      "sprints.complete",
      "sprints.archive",
      "sprints.plan",
      "workspaces.list",
      "workspaces.get",
      "workspaces.prepare",
      "workspaces.resume",
      "workspaces.finish",
      "workspaces.close",
      "workspaces.featureClaims.list",
      "workspaces.featureClaims.acquire",
      "workspaces.featureClaims.release",
      "workspaces.cleanup.plan",
      "workspaces.cleanup.status",
      "workspaces.delivery.review",
    ].includes(action) ||
    [
      "projects.get",
      "projects.workspacePolicy.get",
      "projects.organization.read",
      "projects.organization.register",
      "projects.organization.patch",
      "projects.organization.status",
      "git.status",
      "git.stage",
      "git.unstage",
      "git.commit",
      "commands.status",
      "commands.dispatch",
      "ownerQuestions.list",
      "ownerQuestions.answer",
      "events.read",
      "sessions.list",
      "sessions.read",
      "tools.list",
      "tools.search",
      "tools.describe",
      "tools.status",
      "tools.selfCheck",
      "mail.accounts",
      "mail.list",
      "mail.search",
      "mail.read",
      "mail.draft",
      "mail.send",
      "mail.reply",
      "mail.archive",
      "mail.markRead",
      "calendar.list",
      "calendar.events",
      "calendar.free",
      "calendar.create",
      "calendar.update",
      "calendar.delete",
      "home.status",
      "home.devices",
      "home.state",
      "home.scenes",
      "home.control",
      "web.search",
      "web.read",
      "tools.diagnose",
      "tools.repair",
      "voice.window.tools",
      "voice.window.read",
      "voice.window.call",
      "tasks.list",
      "tasks.get",
      "tasks.create",
      "tasks.start",
      "tasks.stop",
      "tasks.retry",
      "tasks.update",
      "tasks.delete",
      "tasks.transfer",
      "tasks.queue.pause",
      "tasks.review.recheck",
      "tasks.reorder",
      "tasks.notes.read",
      "tasks.notes.resolve",
      "epics.list",
      "epics.get",
      "epics.create",
      "epics.replan",
      "epics.cancel",
      "epics.update",
      "epics.delete",
      "automations.list",
      "automations.get",
      "automations.create",
      "automations.update",
      "automations.pause",
      "automations.resume",
      "automations.delete",
      "automations.runs",
      "automations.runNow",
      "automations.stopRun",
      "work.compose",
    ].includes(action) ||
    voiceDesktopInputAction(action) ||
    voiceDesktopObservation(action) ||
    voiceExternalMcpAction(action) ||
    /^(notes|inbox)\./.test(action) ||
    ["host.limits.status", "models.pool.list", "shell.profiles"].includes(action)
  );
}
