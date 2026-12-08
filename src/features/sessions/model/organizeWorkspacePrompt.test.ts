import { describe, expect, it } from "vitest";
import {
  buildOrganizeWorkspacePrompt,
  type OrganizeWorkspaceRequest,
} from "./organizeWorkspacePrompt";

function baseProjectRequest(
  overrides: Partial<OrganizeWorkspaceRequest> = {},
): OrganizeWorkspaceRequest {
  return {
    scope: "project",
    projectName: "Bycoda",
    projectCwd: "/projects/bycoda",
    organizeFolders: true,
    styleFolders: true,
    renameSessions: true,
    organizeProjects: false,
    styleProjects: false,
    customInstructions: "",
    ...overrides,
  };
}

function baseWorkspaceRequest(
  overrides: Partial<OrganizeWorkspaceRequest> = {},
): OrganizeWorkspaceRequest {
  return {
    scope: "workspace",
    target: "both",
    organizeFolders: true,
    styleFolders: true,
    renameSessions: true,
    organizeProjects: true,
    styleProjects: true,
    customInstructions: "",
    ...overrides,
  };
}

describe("buildOrganizeWorkspacePrompt", () => {
  it("builds a complete project organization prompt with tool discovery, batching, safety, and summary", () => {
    const prompt = buildOrganizeWorkspacePrompt(baseProjectRequest());

    expect(prompt).toContain('"Bycoda" (/projects/bycoda)');
    expect(prompt).toContain("conversation_tools_search");
    expect(prompt).toContain("projects.organization.read");
    expect(prompt).toContain("projects.organization.patch");
    expect(prompt).toContain("sessions.projects.list");
    expect(prompt).toContain("sessions.list");
    expect(prompt).toContain("sessions.read");
    expect(prompt).toContain("folderCreate");
    expect(prompt).toContain("ref");
    expect(prompt).toContain("sessionMove");
    expect(prompt).toContain("folderSessions");
    expect(prompt).toContain("appearanceOptions.icons");
    expect(prompt).toContain("{ color, opacity }");
    expect(prompt).toContain("sessionName");
    expect(prompt).toContain("do not regenerate");
    expect(prompt).toContain("batch");
    expect(prompt).toContain("Never delete any conversations/sessions, projects, or code files.");
    expect(prompt).toContain("folderDelete");
    expect(prompt).toContain("summary table");

    expect(prompt).not.toContain("User instructions:");
    expect(prompt).not.toContain("allProjects");
    expect(prompt).not.toContain("groupCreate");
    expect(prompt).not.toContain("projectGroup");
    expect(prompt).not.toContain("projectTag");
  });

  it("omits unchecked project session actions", () => {
    const noStyle = buildOrganizeWorkspacePrompt(baseProjectRequest({ styleFolders: false }));
    expect(noStyle).toContain("folderCreate");
    expect(noStyle).toContain("sessionName");
    expect(noStyle).not.toContain("folderColor");
    expect(noStyle).not.toContain("folderIcon");
    expect(noStyle).not.toContain("folderBackground");

    const noRename = buildOrganizeWorkspacePrompt(baseProjectRequest({ renameSessions: false }));
    expect(noRename).toContain("folderCreate");
    expect(noRename).not.toContain("sessionName");

    const noFolders = buildOrganizeWorkspacePrompt(
      baseProjectRequest({ organizeFolders: false, styleFolders: false }),
    );
    expect(noFolders).toContain("sessionName");
    expect(noFolders).not.toContain("folderCreate");
    expect(noFolders).not.toContain("sessionMove");
  });

  it("defaults workspace target to both and includes project and session sections", () => {
    const prompt = buildOrganizeWorkspacePrompt(baseWorkspaceRequest({ target: undefined }));

    expect(prompt).toContain("allProjects");
    expect(prompt).toContain("groupCreate");
    expect(prompt).toContain("projectGroup");
    expect(prompt).toContain("targetProjectCwd");
    expect(prompt).toContain("projectName");
    expect(prompt).toContain("projectTag");
    expect(prompt).toContain("groupTag");
    expect(prompt).toContain("personal");
    expect(prompt).toContain("work");
    expect(prompt).toContain("folderCreate");
    expect(prompt).toContain("sessionName");
    expect(prompt).toContain("batch");
  });

  it("limits workspace prompt to projects when target is projects", () => {
    const prompt = buildOrganizeWorkspacePrompt(baseWorkspaceRequest({ target: "projects" }));

    expect(prompt).toContain("allProjects");
    expect(prompt).toContain("groupCreate");
    expect(prompt).toContain("projectGroup");
    expect(prompt).toContain("projectTag");
    expect(prompt).not.toContain("folderCreate");
    expect(prompt).not.toContain("folderColor");
    expect(prompt).not.toContain("sessionName");
  });

  it("limits workspace prompt to sessions when target is sessions", () => {
    const prompt = buildOrganizeWorkspacePrompt(baseWorkspaceRequest({ target: "sessions" }));

    expect(prompt).toContain("folderCreate");
    expect(prompt).toContain("folderColor");
    expect(prompt).toContain("sessionName");
    expect(prompt).not.toContain("groupCreate");
    expect(prompt).not.toContain("projectGroup");
    expect(prompt).not.toContain("projectTag");
    expect(prompt).not.toContain("groupTag");
  });

  it("omits project styling instructions when styleProjects is false", () => {
    const prompt = buildOrganizeWorkspacePrompt(
      baseWorkspaceRequest({ target: "projects", styleProjects: false }),
    );

    expect(prompt).toContain("groupCreate");
    expect(prompt).toContain("projectGroup");
    expect(prompt).toContain("projectName");
    expect(prompt).not.toContain("projectTag");
    expect(prompt).not.toContain("groupTag");
    expect(prompt).not.toContain("railBackground");
  });

  it("prominently includes trimmed custom instructions with priority", () => {
    const prompt = buildOrganizeWorkspacePrompt(
      baseProjectRequest({
        customInstructions: "  Keep release threads in a top-level Releases folder.  ",
      }),
    );

    expect(prompt).toContain("User instructions:");
    expect(prompt).toContain("Keep release threads in a top-level Releases folder.");
    expect(prompt.indexOf("User instructions:")).toBeLessThan(prompt.indexOf("Tool discovery:"));
  });

  it("omits User instructions when customInstructions is whitespace only", () => {
    const prompt = buildOrganizeWorkspacePrompt(
      baseProjectRequest({ customInstructions: "   \n\t  " }),
    );

    expect(prompt).not.toContain("User instructions:");
  });

  it("strips internal remote:// machine prefixes from the project path label", () => {
    const prompt = buildOrganizeWorkspacePrompt(
      baseProjectRequest({
        projectName: "Bycoda",
        projectCwd: "remote://win-host-1/G:/Projects/bycoda",
      }),
    );

    expect(prompt).toContain('"Bycoda" (G:/Projects/bycoda)');
    expect(prompt).not.toContain("remote://win-host-1");
  });
});
