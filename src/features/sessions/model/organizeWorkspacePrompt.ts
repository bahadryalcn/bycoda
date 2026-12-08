export type OrganizeScope = "project" | "workspace";
export type WorkspaceOrganizeTarget = "projects" | "sessions" | "both";
export type OrganizeWorkspaceRequest = {
  scope: OrganizeScope;
  /** Only used when scope === "workspace". Defaults to "both". */
  target?: WorkspaceOrganizeTarget;
  projectName?: string;
  projectCwd?: string;
  organizeFolders: boolean;
  styleFolders: boolean;
  renameSessions: boolean;
  organizeProjects: boolean;
  styleProjects: boolean;
  customInstructions: string;
};

function formatProjectLabel(projectName?: string, projectCwd?: string): string | undefined {
  const name = projectName?.trim();
  const rawCwd = projectCwd?.trim();
  const cwd = rawCwd ? rawCwd.replace(/^remote:\/\/[^/]+\//, "") : undefined;
  if (name && cwd) return `"${name}" (${cwd})`;
  if (name) return `"${name}"`;
  if (cwd) return `(${cwd})`;
  return undefined;
}

export function buildOrganizeWorkspacePrompt(request: OrganizeWorkspaceRequest): string {
  const target: WorkspaceOrganizeTarget =
    request.scope === "workspace" ? (request.target ?? "both") : "sessions";
  const includeSessions = request.scope === "project" || target !== "projects";
  const includeProjects = request.scope === "workspace" && target !== "sessions";

  const doOrganizeFolders = includeSessions && request.organizeFolders;
  const doStyleFolders = includeSessions && request.styleFolders;
  const doRenameSessions = includeSessions && request.renameSessions;
  const doSessionWork = doOrganizeFolders || doStyleFolders || doRenameSessions;

  const doOrganizeProjects = includeProjects && request.organizeProjects;
  const doStyleProjects = includeProjects && request.styleProjects;
  const doProjectWork = doOrganizeProjects || doStyleProjects;

  const projectLabel = formatProjectLabel(request.projectName, request.projectCwd);
  const sections: string[] = [];

  if (request.scope === "project") {
    sections.push(
      projectLabel
        ? `Organize the sessions in project ${projectLabel} using Bycoda's organization and session tools.`
        : "Organize the sessions in this project using Bycoda's organization and session tools.",
    );
  } else {
    const scopeSummary =
      target === "projects"
        ? "Organize visible, unlocked projects and project groups across this Bycoda workspace."
        : target === "sessions"
          ? "Organize sessions and folders across visible, unlocked projects in this Bycoda workspace."
          : "Organize visible, unlocked projects, project groups, sessions, and folders across this Bycoda workspace.";
    sections.push(
      projectLabel ? `${scopeSummary}\nCurrent project context: ${projectLabel}.` : scopeSummary,
    );
  }

  const trimmedInstructions = request.customInstructions.trim();
  if (trimmedInstructions) {
    sections.push(
      `User instructions:\nFollow these instructions first — they take priority over the default guidelines below.\n${trimmedInstructions}`,
    );
  }

  sections.push(
    [
      "Tool discovery:",
      "- First call `conversation_tools_search` to discover Bycoda's organization and session tools: `projects.organization.read`, `projects.organization.patch`, `sessions.projects.list`, `sessions.list`, and `sessions.read`.",
    ].join("\n"),
  );

  if (doProjectWork) {
    const projectSteps: string[] = [
      "Workspace projects & groups:",
      "- Read `allProjects` from `projects.organization.read` and inspect visible projects with `sessions.projects.list`.",
      "- Only touch visible, unlocked projects.",
    ];
    if (doOrganizeProjects) {
      projectSteps.push(
        "- Group related visible unlocked projects into meaningful project groups using `groupCreate` (assign a `ref` when referencing a newly created group in the same batch) and `projectGroup` (with `targetProjectCwd`).",
        "- Tidy unclear or noisy project display names with `projectName` (with `targetProjectCwd`).",
      );
    }
    if (doStyleProjects) {
      projectSteps.push(
        "- Style groups and projects with distinct, harmonious palette colors (`groupColor`, `projectColor`), icons from `appearanceOptions.icons` (`groupIcon`, `projectIcon`), subtle rail backgrounds (`railBackground` with `{ color, opacity }`), and `personal` or `work` tags (`projectTag`, `groupTag`) where clear.",
      );
    }
    sections.push(projectSteps.join("\n"));
  }

  if (doSessionWork) {
    const sessionSteps: string[] = [
      request.scope === "workspace"
        ? "Workspace sessions & folders:"
        : "Project sessions & folders:",
      request.scope === "workspace"
        ? "- Read current folders, sessions, `revision`, and `appearanceOptions` with `projects.organization.read`. Discover visible projects via `sessions.projects.list` / `allProjects` and inspect their sessions via `sessions.list` (pass `targetProjectCwd` when patching another project)."
        : "- Read current folders, sessions, `revision`, and `appearanceOptions` with `projects.organization.read`, and inspect all sessions in the project via `sessions.list`.",
      "- Call `sessions.read` to inspect message contents whenever a session title is generic, imported, or ambiguous so every change reflects the real conversation.",
    ];
    if (doOrganizeFolders) {
      sessionSteps.push(
        "- Group related sessions into logical, concise folders using `folderCreate` (with `ref` when referencing a newly created folder in the same batch) and `sessionMove` or `folderSessions`.",
      );
    }
    if (doStyleFolders) {
      sessionSteps.push(
        "- Apply distinct, harmonious palette colors (`folderColor`), meaningful icons from `appearanceOptions.icons` (`folderIcon`), and subtle folder backgrounds (`folderBackground` with `{ color, opacity }`).",
      );
    }
    if (doRenameSessions) {
      sessionSteps.push(
        "- Rename unclear, generic, or imported session titles directly using `sessionName` (do not regenerate titles). Use concise, descriptive titles matching each conversation's language.",
      );
    }
    sections.push(sessionSteps.join("\n"));
  }

  sections.push(
    [
      "Applying changes:",
      "- Apply updates cleanly in `projects.organization.patch` using `batch` (connecting newly created groups or folders via `ref`) so the user does not have to approve dozens of separate requests.",
      "- Always pass a unique `requestId` and the latest `expectedRevision` from `projects.organization.read`.",
    ].join("\n"),
  );

  sections.push(
    [
      "Safety rules:",
      "- Never delete any conversations/sessions, projects, or code files.",
      "- Use `folderDelete` only to clean up empty obsolete folders while reorganizing — never delete sessions or files.",
    ].join("\n"),
  );

  sections.push(
    [
      "Summary:",
      "- After applying changes, reply with a concise summary table of what was organized.",
    ].join("\n"),
  );

  return sections.join("\n\n");
}
