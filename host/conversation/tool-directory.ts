import type { ManagedTool } from "./tool-management";

// Labels explain namespaces, never advertise actions that a restricted caller might lack.
const purposes = new Map(
  Object.entries({
    agents: "Subagents and delegation",
    attachments: "Conversation files",
    automations: "Schedules and triggers",
    browser: "Shared page control",
    checkpoints: "File changes and recovery",
    commands: "Session commands",
    crews: "Coordinated agent teams",
    desktop: "Native app control",
    devices: "Emulators and simulators",
    devServers: "Development processes",
    environment: "Host environment",
    epics: "Multi-step workflows",
    events: "Recent activity",
    files: "Project filesystem",
    git: "Repository operations",
    headless: "Private browser checks",
    history: "History import",
    host: "Host limits",
    images: "Image generation",
    inbox: "Issues and reviews",
    liveStream: "Live broadcasts",
    logs: "Diagnostics and monitoring",
    machines: "Connected computers",
    mcp: "Integrations and data queries",
    mobile: "Mobile access",
    models: "Model selection",
    notebook: "Personal assistant notes",
    notes: "Project notes",
    organization: "Workspace organization",
    ownerQuestions: "Owner input",
    preferences: "App settings",
    projects: "Project management",
    providers: "Agent providers",
    pullRequests: "PRs and checks",
    remote: "Remote operations",
    resources: "Resource diagnostics",
    secrets: "Private credentials",
    servers: "Remote servers and SSH",
    sessions: "Conversations",
    shell: "Shell profiles",
    skills: "Agent skills",
    social: "Social delivery",
    sprints: "Work cycles",
    stewards: "Recurring maintenance",
    studio: "Google AI Ultra & Media Studio",
    sync: "Synchronization",
    tasks: "Work board",
    terminals: "Terminal sessions",
    tools: "Tool discovery",
    tunnels: "Network tunnels",
    ui: "Tool panels",
    usage: "Session consumption",
    visuals: "Charts and HTML previews",
    voice: "The owner's open voice window",
    work: "Work planning",
    workspace: "Desktop workspace",
    workspaces: "Managed checkouts",
  }),
);

function words(value: string) {
  return value
    .replace(/[.-]/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
}

/** Only use entries already filtered for this caller. Server names are data, never object keys. */
export function toolDirectory(entries: readonly ManagedTool[]) {
  const groups = new Map<string, Set<string>>();
  for (const { group, family } of entries) {
    const names = groups.get(group) ?? new Set<string>();
    names.add(family);
    groups.set(group, names);
  }
  return Object.fromEntries(
    [...groups].map(([group, names]) => {
      const sorted = [...names].sort();
      return [
        group,
        group === "conversation"
          ? Object.fromEntries(sorted.map((name) => [name, purposes.get(name) ?? words(name)]))
          : sorted,
      ];
    }),
  );
}

// Actions whose contract starts with shared instructions or a long parameter list.
const shortActions = new Map(
  Object.entries({
    "attachments.read": "Read an accepted attachment as base64.",
    "automations.create": "Schedule a project automation or configure a trigger.",
    "automations.list": "List scheduled project automations.",
    "browser.evaluate": "Evaluate JavaScript in the current page.",
    "browser.recording.start": "Record the shared browser as WebM.",
    "browser.recording.status": "Check recording and encoding progress.",
    "checkpoints.diff": "Compare one file with its checkpoint.",
    "commands.run": "Run a command and return output and exit code.",
    "crews.active.list": "List working and waiting crew members.",
    "crews.agent.save": "Create or update a reusable crew agent.",
    "crews.assign": "Assign scoped work to a crew member.",
    "crews.save": "Create or update a project crew.",
    "devices.capture": "Take a screenshot of a running device.",
    "devices.control.claim": "Acquire exclusive device control.",
    "devices.control.release": "Release this session's device control.",
    "devices.control.renew": "Extend the current control lease.",
    "devices.control.status": "Check who controls the device.",
    "devices.list": "List available and running mobile devices.",
    "devices.open":
      "Open, boot and control an Android emulator or iOS simulator in the Devices panel.",
    "devices.recording.start": "Record the device screen.",
    "devices.recording.status": "Check device recording progress.",
    "devices.start": "Start the device hub on a selected machine.",
    "devices.status": "Check SDK and device hub readiness.",
    "devServers.list": "List project servers and background commands.",
    "devServers.start": "Start a persistent development server or watcher.",
    "environment.describe": "Inspect the Host environment and protocol.",
    "files.read": "Read workspace text with credentials redacted.",
    "git.fileDiff": "Compare original and current file text.",
    "git.status": "Inspect the working tree and changed files.",
    "headless.page": "Check a page in a private headless browser.",
    "images.status": "Check available image models.",
    "inbox.jira.move": "Move or rank a Jira issue with owner approval.",
    "liveStream.goLive": "Start a live broadcast.",
    "mcp.execute": "Run a read-only MCP query, join or aggregate.",
    "notebook.create": "Create a personal notebook entry.",
    "notebook.delete": "Delete a personal notebook entry.",
    "notebook.get": "Read one personal notebook entry.",
    "notebook.list": "List personal notebook entries.",
    "notebook.update": "Update a personal notebook entry.",
    "organization.patch": "Update desktop workspace organization.",
    "preferences.patch": "Update application preferences.",
    "preferences.read": "Read application preferences.",
    "projects.organization.read": "Read the project organization.",
    "projects.workspacePolicy.get": "Check checkout and managed workspace policy.",
    "pullRequests.checks.logs": "Read the log tail of a PR check.",
    "pullRequests.create": "Push the session branch and open a GitHub PR.",
    "pullRequests.guide.read": "Read the PR review guide.",
    "pullRequests.linked": "List PRs linked to this session.",
    "pullRequests.merge": "Merge the reviewed PR head.",
    "pullRequests.review": "Submit a review on the inspected PR head.",
    "pullRequests.update": "Edit PR details or readiness.",
    "pullRequests.watches": "List PR watches for this session.",
    "secrets.list": "Find saved project credentials by name without revealing values.",
    "secrets.request":
      "Reuse a credential or request a password, token or key in a secure owner card.",
    "secrets.run": "Run a command with injected credentials and redacted output.",
    "secrets.materialize":
      "Create a temporary owner-only credential file for commands that need one.",
    "secrets.revoke": "Delete a saved project credential.",
    "sessions.create": "Create a conversation in the target project.",
    "sessions.follow": "Follow an existing conversation from the Room.",
    "sessions.stop": "Stop a running conversation.",
    "sessions.wait": "Wait for conversations to finish or need input.",
    "sessions.submit": "Submit a message to a conversation.",
    "sessions.submit.status": "Check the original message submission.",
    "social.send.status": "Check a reviewed social operation from the Room.",
    "stewards.list": "List scheduled project stewards.",
    "studio.capabilities": "Inspect Google AI Ultra & Media Studio surfaces, models and rules.",
    "studio.status": "Check live Studio profile, API, FFmpeg, credits and active jobs.",
    "studio.gemini.run": "Run Gemini Web Deep Think, Deep Research, Canvas, Chat or usage check.",
    "studio.flow.video": "Generate or extend video in Google Flow (Omni Flash 1.2 / Veo 3.1 Lite).",
    "studio.flow.image": "Generate, remix or upscale images in Google Flow (Nano Banana / Whisk).",
    "studio.music.generate": "Generate or edit music in Flow Music (Lyria 4) or MusicFX DJ.",
    "studio.notebook.audio": "Create a Gemini Notebook Audio Overview or study brief.",
    "studio.voice.tts": "Generate single- or multi-speaker voiceovers via Gemini TTS v1beta.",
    "studio.compose":
      "Run local FFmpeg video/audio composition, ducking, subtitles or social export.",
    "studio.jobs.list": "List tracked Studio jobs.",
    "studio.jobs.status": "Inspect one tracked Studio job.",
    "studio.jobs.cancel": "Cancel a running or queued Studio job.",
    "tasks.list": "List tasks on the project board.",
    "ui.tools.open": "Open a conversation tool tab.",
    "ui.tools.status": "Inspect the active tool panel and tab.",
    "ui.workspace.list": "List supported desktop views and settings.",
    "ui.workspace.status": "Inspect visible views and open settings.",
    "visuals.applyBackground": "Apply a named HTML background.",
    "visuals.saveBackground": "Save a reusable HTML background.",
    "workspace.projects.select": "Select a project in the desktop workspace.",
    "workspace.sessions.create": "Create a conversation in the desktop workspace.",
    "workspace.sessions.open": "Open a conversation in the desktop workspace.",
    "workspace.sessions.stop": "Stop a desktop conversation.",
    "workspace.sessions.submit": "Submit a message in the desktop workspace.",
  }),
);

const socialLabels = new Map(
  Object.entries({
    "ai.report": "Read the social AI report.",
    "ai.summary": "Summarize social AI activity.",
    "ai.stop": "Stop social AI activity.",
    "browser.needsHuman.list": "Find browser tasks that need human input.",
    "browser.recipeSuggestions.list": "List suggested browser recipes.",
    "captureRules.setEnabled": "Enable or disable a capture rule.",
    "facebook.live.comments": "Read Facebook Live comments.",
    "inbox.replyOptions": "Check available reply options.",
    "inbox.setStatus": "Change inbox item status.",
    "inbox.timeline": "Read the inbox timeline.",
    "inbox.unified": "Read the unified social inbox.",
    "instagram.management.request":
      "Request owner review for Instagram edits, deletion or a message draft.",
    "lists.addMembers": "Add contacts to a list.",
    "lists.removeMembers": "Remove contacts from a list.",
    "lists.list": "Browse contact lists.",
    "people.matchSuggestions": "Find potential duplicate contacts.",
    "programs.preview-schedule": "Preview a program schedule.",
    "youtube.changes.request":
      "Request owner approval for a YouTube channel update or deletion of content.",
    "youtube.liveChat.ban": "Ban a user from YouTube live chat.",
    "youtube.liveChat.unban": "Unban a user from YouTube live chat.",
    "youtube.liveChat.delete": "Delete a YouTube live chat message.",
    "youtube.playlist.add": "Add a video to a YouTube playlist.",
    "youtube.playlist.move": "Move a video within a YouTube playlist.",
    "youtube.playlist.remove": "Remove a video from a YouTube playlist.",
  }),
);

/** The full description and constraints stay available through describe. */
export function actionSummary(entry: ManagedTool) {
  const { action, group, summary } = entry;
  const label =
    group === "conversation"
      ? shortActions.get(action)
      : group === "social" && socialLabels.get(action);
  if (label) return label;
  if (group === "runtime-logs")
    return action === "sources" ? "List log sources" : "Read runtime logs";
  if (group === "social" && summary.startsWith("project-scoped social host operation")) {
    const details = summary.slice("project-scoped social host operation.".length).trim();
    if (
      !details.startsWith("Returned social content") &&
      !details.startsWith("Check social_policy_get")
    )
      return brief(details);
    const parts = action.split(".");
    const verb = words(parts.pop()!);
    const subject = words(parts.join("."))
      .replace(/^youtube\b/, "YouTube")
      .replace(/^ai\b/, "AI")
      .replace(/^facebook\b/, "Facebook")
      .replace(/^tiktok\b/, "TikTok")
      .replace(/^pinterest\b/, "Pinterest")
      .replace(/^snapchat\b/, "Snapchat");
    if (["report", "stats", "status"].includes(verb)) return `Read ${subject} ${verb}.`;
    return `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${subject}.`;
  }
  return brief(summary);
}

function brief(summary: string) {
  const sentence = summary.match(/^.{1,139}?[.!?](?=\s|$)/u)?.[0];
  if (sentence) return sentence;
  if (summary.length < 140) return summary;
  return summary.slice(0, 139).replace(/\s+\S*$/u, "") + "…";
}
