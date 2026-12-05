import { expect, it } from "vitest";
import { newSession } from "../../src/features/sessions/model/session";
import { listRunningBackgroundCommands } from "./running-background-commands";
import type {
  HostSession,
  HostSessionSummary,
} from "../../src/features/connections/model/protocol";

it("lists running background commands across projects with project and session attribution", async () => {
  const s1 = newSession("claude", "/projects/alpha");
  s1.id = "s-alpha";
  s1.title = "Alpha work";
  s1.blocks = [
    {
      id: "b1",
      role: "tool",
      text: "",
      tool: {
        callId: "background:t1",
        title: "node vite --port 3000",
        kind: "execute",
        status: "in_progress",
        background: true,
      },
    },
    {
      id: "b2",
      role: "tool",
      text: "",
      tool: {
        callId: "background:t2",
        title: "finished cmd",
        kind: "execute",
        status: "completed",
        background: true,
      },
    },
    {
      id: "b3",
      role: "tool",
      text: "",
      agentRun: { name: "Subagent", steps: [] },
      tool: {
        callId: "agent:a1",
        title: "Subagent",
        kind: "agent",
        status: "running",
      },
    },
  ];
  s1.backgroundTasks = ["node vite --port 3000", "unrendered background server"];

  const s2 = newSession("claude", "/projects/beta");
  s2.id = "s-beta";
  s2.title = "Beta work";
  s2.worktreeCwd = "/projects/beta-wt";
  s2.blocks = [
    {
      id: "b4",
      role: "tool",
      text: "",
      tool: {
        callId: "background:t3",
        title: "pnpm dev --port 3001",
        kind: "execute",
        status: "running",
        background: true,
      },
    },
  ];

  const sessions = new Map<string, HostSession>([
    [
      "s-alpha",
      { session: s1, projectId: "p-alpha", revision: 1, updatedAt: 1, status: "running" },
    ],
    ["s-beta", { session: s2, projectId: "p-beta", revision: 1, updatedAt: 1, status: "running" }],
  ]);

  const store = {
    async summaries(projectId: string): Promise<HostSessionSummary[]> {
      return [...sessions.values()]
        .filter((entry) => entry.projectId === projectId)
        .map((entry) => ({ id: entry.session.id, status: entry.status }) as HostSessionSummary);
    },
    async session(id: string): Promise<HostSession> {
      const value = sessions.get(id);
      if (!value) throw new Error("not found");
      return value;
    },
  };

  const rows = await listRunningBackgroundCommands(store, [
    { id: "p-alpha", name: "Alpha", path: "/projects/alpha" },
    { id: "p-beta", name: "Beta", path: "/projects/beta" },
  ]);

  expect(rows).toEqual([
    {
      projectId: "p-alpha",
      projectName: "Alpha",
      cwd: "/projects/alpha",
      sessionId: "s-alpha",
      sessionTitle: "Alpha work",
      callId: "background:t1",
      command: "node vite --port 3000",
      status: "in_progress",
    },
    {
      projectId: "p-alpha",
      projectName: "Alpha",
      cwd: "/projects/alpha",
      sessionId: "s-alpha",
      sessionTitle: "Alpha work",
      command: "unrendered background server",
      status: "running",
    },
    {
      projectId: "p-beta",
      projectName: "Beta",
      cwd: "/projects/beta-wt",
      sessionId: "s-beta",
      sessionTitle: "Beta work",
      callId: "background:t3",
      command: "pnpm dev --port 3001",
      status: "running",
    },
  ]);
});
