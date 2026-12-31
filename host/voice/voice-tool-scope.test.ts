import { expect, it } from "vitest";
import {
  PROJECT_VOICE_DEVICE_ACTIONS,
  voiceGlobalToolAllowed,
  voiceThreadToolAllowed,
} from "../../src/shared/model/voiceToolScope";
import { roomManagementToolAllowed } from "../assistant/management/assistant-management-dispatch";
import {
  isRoomOnlyConversationAction,
  sessionConversationToolCatalog,
} from "../conversation/conversation-tools";
import { isLiveStreamConversationTool } from "../live-stream/tools";
import { voiceToolsForScope } from "./voice-tool-scope";
import { voiceToolCatalog } from "./voice-tools";

const ids = (tools: { family: string; action: string }[]) =>
  tools.map((tool) => `${tool.family}:${tool.action}`);

it("lists only tools the global thread may call, marking project tools", () => {
  const listed = voiceToolsForScope({ threadId: "thread" });
  expect(listed.length).toBeGreaterThan(0);
  const projectTools = new Set(ids(voiceToolsForScope({ projectId: "project", threadId: "t" })));
  for (const tool of listed)
    if ("requiresProject" in tool)
      expect(projectTools.has(`${tool.family}:${tool.action}`)).toBe(true);
    else expect(voiceGlobalToolAllowed(tool.family, tool.action)).toBe(true);
  expect(listed.find((tool) => tool.action === "tasks.create")).toMatchObject({
    requiresProject: true,
  });
  expect(listed.length).toBeLessThan(voiceToolCatalog().length);
});

it("lists exactly the Room-callable tools for a project thread", () => {
  const scope = { projectId: "project", threadId: "thread" };
  const listed = voiceToolsForScope(scope);
  // The desktop routes a thread call by voiceThreadToolAllowed and otherwise demands a
  // focused session, so a session-less thread lists only tools that pass both gates.
  const expected = voiceToolCatalog().filter(
    (tool) =>
      voiceThreadToolAllowed(tool.family, tool.action) &&
      !(tool.family === "conversation" && isLiveStreamConversationTool(tool.action)) &&
      ((tool.family === "conversation" && tool.action === "desktop.status") ||
        roomManagementToolAllowed(tool.family, tool.action, "project")),
  );
  expect(ids(listed)).toEqual(ids(expected));
  for (const action of ["preferences.patch", "social.send.propose", "observations.read"])
    expect(ids(listed)).not.toContain(`conversation:${action}`);
});

it("never lists the live-stream tools the voice boundary excludes", () => {
  for (const scope of [
    { threadId: "thread" },
    { projectId: "project", threadId: "thread" },
    { projectId: "project", sessionId: "session" },
    { projectId: "project", threadId: "thread", sessionId: "session" },
  ])
    expect(
      voiceToolsForScope(scope).filter(
        (tool) => tool.family === "conversation" && isLiveStreamConversationTool(tool.action),
      ),
    ).toEqual([]);
});

const OPENED_PROJECT_TOOLS = [
  ...PROJECT_VOICE_DEVICE_ACTIONS,
  "git.index",
  "git.fileDiff",
  "git.branches",
  "git.worktrees",
  "models.list",
  "usage.sessions.read",
  "skills.search",
  "skills.read",
  "logs.monitors.list",
  "attachments.list",
  "attachments.read",
  "tasks.delete",
  "tasks.transfer",
  "tasks.queue.pause",
  "tasks.review.recheck",
  "tasks.reorder",
  "crews.answer",
  "tasks.notes.read",
  "stewards.list",
  "stewards.get",
  "stewards.runNow",
  "tasks.notes.resolve",
];
it("lists the newly opened reads and reviewed writes for a project thread and marks them for the global thread", () => {
  const project = ids(voiceToolsForScope({ projectId: "project", threadId: "thread" }));
  const global = voiceToolsForScope({ threadId: "thread" });
  for (const action of [...OPENED_PROJECT_TOOLS, "devices.list"]) {
    expect(project, action).toContain(`conversation:${action}`);
    expect(roomManagementToolAllowed("conversation", action, "project"), action).toBe(true);
  }
  for (const action of OPENED_PROJECT_TOOLS) {
    expect(
      global.find((tool) => tool.action === action),
      action,
    ).toMatchObject({
      requiresProject: true,
    });
    expect(roomManagementToolAllowed("conversation", action), action).toBe(false);
  }
  // The Host-wide device list needs no project.
  expect(global.find((tool) => tool.action === "devices.list")).not.toHaveProperty(
    "requiresProject",
  );
  expect(roomManagementToolAllowed("conversation", "devices.list")).toBe(true);
});

it("lists the Host-level PR watch tools for a project thread only, never in a session", () => {
  const actions = [
    "pullRequests.assistantWatch",
    "pullRequests.assistantUnwatch",
    "pullRequests.assistantWatches",
    "sessions.follow",
    "sessions.unfollow",
  ];
  const project = ids(voiceToolsForScope({ projectId: "project", threadId: "thread" }));
  const global = voiceToolsForScope({ threadId: "thread" });
  const session = ids(voiceToolsForScope({ projectId: "project", sessionId: "session" }));
  for (const action of actions) {
    expect(project, action).toContain(`conversation:${action}`);
    expect(roomManagementToolAllowed("conversation", action, "project"), action).toBe(true);
    expect(
      global.find((tool) => tool.action === action),
      action,
    ).toMatchObject({
      requiresProject: true,
    });
    expect(roomManagementToolAllowed("conversation", action), action).toBe(false);
    expect(isRoomOnlyConversationAction(action), action).toBe(true);
    expect(session, action).not.toContain(`conversation:${action}`);
  }
});

it("keeps desktop-relay, per-session and approval-bypass tools out of Room scopes", () => {
  const project = ids(voiceToolsForScope({ projectId: "project", threadId: "thread" }));
  const global = ids(voiceToolsForScope({ threadId: "thread" }));
  for (const action of [
    "machines.list",
    "resources.read",
    "pullRequests.watch",
    "pullRequests.unwatch",
    "pullRequests.watches",
    "browser.annotation.start",
    "ui.workspace.open",
    "ui.tools.open",
    "stewards.update",
    "crews.respond",
  ]) {
    expect(project, action).not.toContain(`conversation:${action}`);
    expect(global, action).not.toContain(`conversation:${action}`);
  }
});

it("keeps focused-session tools except Room-only actions", () => {
  const listed = voiceToolsForScope({ projectId: "project", sessionId: "session" });
  for (const tool of listed)
    if (tool.family === "conversation")
      expect(isRoomOnlyConversationAction(tool.action)).toBe(false);
});

it("uses coding-session schemas only for actions routed through the session", () => {
  const session = voiceToolsForScope({ projectId: "project", sessionId: "session" });
  const mixed = voiceToolsForScope({
    projectId: "project",
    sessionId: "session",
    threadId: "room",
  });
  const room = voiceToolCatalog();
  for (const action of ["terminals.create", "files.read", "tasks.create"]) {
    const codingTool = sessionConversationToolCatalog().find((tool) => tool.action === action);
    expect(codingTool).toBeDefined();
    expect(session.find((tool) => tool.action === action)?.inputSchema).toEqual(
      codingTool?.inputSchema,
    );
    const expected = voiceThreadToolAllowed("conversation", action)
      ? room.find((tool) => tool.action === action)
      : codingTool;
    expect(mixed.find((tool) => tool.action === action)?.inputSchema).toEqual(
      expected?.inputSchema,
    );
  }
});

it("lists focused desktop tools alongside Room operations when both sources are verified", () => {
  const listed = ids(
    voiceToolsForScope({ projectId: "project", threadId: "thread", sessionId: "session" }),
  );
  expect(listed).toContain("conversation:desktop.click");
  expect(listed).toContain("conversation:commands.run");
  expect(listed.filter((id) => id === "conversation:desktop.status")).toHaveLength(1);
});

it("lists the folder file tools and commands.run for the global thread without a project", () => {
  const listed = voiceToolsForScope({ threadId: "thread" });
  for (const action of ["files.roots", "files.read", "files.write", "commands.run"])
    expect(
      listed.find((tool) => tool.action === action),
      action,
    ).toBeDefined();
  expect(listed.find((tool) => tool.action === "files.read")).not.toHaveProperty("requiresProject");
  expect(listed.find((tool) => tool.action === "commands.run")).not.toHaveProperty(
    "requiresProject",
  );
  const project = ids(voiceToolsForScope({ projectId: "project", threadId: "thread" }));
  expect(project).toContain("conversation:commands.run");
  expect(project).not.toContain("conversation:files.roots");
  for (const action of [
    "files.roots",
    "commands.run",
    "commands.run.status",
    "commands.run.cancel",
  ])
    expect(isRoomOnlyConversationAction(action), action).toBe(true);
  // The folder choice and the run-without-asking switch are not model tools.
  const all = voiceToolCatalog().map((tool) => tool.action);
  expect(all.filter((action) => action.startsWith("folders."))).toEqual([]);
});

it("keeps request ids stable for status and cancel and Host-assigned for runs", async () => {
  const { roomManagementInput } =
    await import("../assistant/management/assistant-management-dispatch");
  const input = { command: "node", requestId: "model" };
  expect(roomManagementInput("conversation", "commands.run", input, "room-1").requestId).toBe(
    "room-1",
  );
  expect(
    roomManagementInput("conversation", "commands.run.cancel", { requestId: "room-0" }, "room-9")
      .requestId,
  ).toBe("room-0");
  expect(
    roomManagementInput("conversation", "commands.run.status", { requestId: "room-0" }, "room-9")
      .requestId,
  ).toBe("room-0");
});

it("lists MCP tools without a project and Inbox tools marked for an explicit one", () => {
  const global = voiceToolsForScope({ threadId: "thread" });
  const project = ids(voiceToolsForScope({ projectId: "project", threadId: "thread" }));
  for (const action of [
    "mcp.servers.list",
    "mcp.servers.describe",
    "mcp.tools.call",
    "mcp.list",
    "mcp.apply",
    "mcp.setEnabled",
    "mcp.signIn",
  ]) {
    const tool = global.find((item) => item.action === action);
    expect(tool, action).toBeDefined();
    expect(tool, action).not.toHaveProperty("requiresProject");
    expect(project, action).toContain(`conversation:${action}`);
    expect(roomManagementToolAllowed("conversation", action), action).toBe(true);
    expect(roomManagementToolAllowed("conversation", action, "project"), action).toBe(true);
  }
  for (const action of ["inbox.list", "inbox.providers.list", "inbox.comment", "inbox.jira.move"]) {
    const tool = global.find((item) => item.action === action);
    expect(tool, action).toBeDefined();
    expect(tool, action).not.toHaveProperty("requiresProject");
    expect(roomManagementToolAllowed("conversation", action), action).toBe(true);
    expect(roomManagementToolAllowed("conversation", action, "project"), action).toBe(true);
  }
});

it("lists the Host-wide reads for a global and a project thread", () => {
  for (const action of ["host.limits.status", "shell.profiles"]) {
    for (const scope of [{ threadId: "thread" }, { projectId: "project", threadId: "thread" }]) {
      const tool = voiceToolsForScope(scope).find((item) => item.action === action);
      expect(tool, action).toBeDefined();
      expect(tool, action).not.toHaveProperty("requiresProject");
    }
    expect(roomManagementToolAllowed("conversation", action), action).toBe(true);
    expect(roomManagementToolAllowed("conversation", action, "project"), action).toBe(true);
  }
});

it("lists the read-only tools.selfCheck for a global and a project thread", () => {
  for (const scope of [{ threadId: "thread" }, { projectId: "project", threadId: "thread" }])
    expect(ids(voiceToolsForScope(scope))).toContain("conversation:tools.selfCheck");
});
