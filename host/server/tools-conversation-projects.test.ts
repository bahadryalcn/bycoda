import { expect, it, vi } from "vitest";
import { newSession } from "../../src/features/sessions/model/session";
import {
  validateConversationTool,
  validateSessionConversationTool,
} from "../conversation/conversation-tools";
import { mcpCatalog } from "../mcp/mcp-http";
import { dispatchConversationTools } from "./tools-conversation";

const principal = {
  kind: "session" as const,
  projectId: "home",
  sessionId: "source",
  provider: "codex",
};
const projects = [
  { id: "home", cwd: "/home-project", name: "Home" },
  { id: "other", cwd: "C:\\Projects\\Other", name: "Other" },
  { id: "locked", cwd: "/locked-project", name: "Locked" },
  { id: "remote", cwd: "remote://another-host/project", name: "Remote" },
];
const visible = {
  environmentId: "host",
  coverage: "visible-desktop-projects",
  items: [
    { cwd: "/home-project", name: "Home" },
    { cwd: "c:/projects/other/", name: "Visible name" },
    { cwd: "/unregistered", name: "Unregistered" },
  ],
  total: 3,
  nextOffset: null,
};

function fixture() {
  const call = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => visible);
  const projectSessionList = vi.fn(async () => ({ list: [] }));
  const featureSession = vi.fn(async (id: string) => ({
    projectId: id === "target" ? "other" : "home",
    status: "idle",
    session: { ...newSession("codex", "/test"), id },
  }));
  const dependencies = {
    engine: {
      store: {
        environmentId: "host",
        db: { withAuthorization: (_authorization: unknown, run: () => Promise<void>) => run() },
        project: async (id: string) => {
          const row = projects.find((entry) => entry.id === id);
          if (!row) throw new Error("Unknown project");
          return row;
        },
        projects: async () => projects,
        session: featureSession,
      },
    },
    conversationAccess: {
      authorization: () => ({}),
      principalForToken: vi.fn(async (): Promise<typeof principal | undefined> => principal),
    },
    conversationDelegation: { agentRole: async () => "owner" },
    conversationDesktop: { call },
    featureSession,
    inHost: async () => true,
    projectSessionList,
    localSessionReference: async () => undefined,
  };
  async function dispatch(action: string, input: Record<string, unknown> = {}) {
    const request = {
      conversationPrincipal: principal,
      token: "fixture",
      params: { action, input },
      result: undefined,
      endResult: async (_value: unknown, authorize: () => Promise<void>) => authorize(),
    };
    await dispatchConversationTools(dependencies as never, request as never);
    return request.result;
  }
  return { call, dependencies, dispatch, projectSessionList, featureSession };
}

it("advertises the new discovery and read input only to coding sessions", () => {
  const projects = mcpCatalog("conversation", true).find(
    (entry) => entry.action === "sessions.projects.list",
  );
  expect(projects?.description.length).toBeGreaterThanOrEqual(100);
  expect(projects).toMatchObject({ annotations: { readOnlyHint: true } });
  expect(
    mcpCatalog("conversation").some((entry) => entry.action === "sessions.projects.list"),
  ).toBe(false);
  expect(() => validateConversationTool("sessions.projects.list", {})).toThrow();
  expect(() => validateConversationTool("sessions.list", { projectId: "other" })).toThrow();
  expect(() =>
    validateSessionConversationTool("sessions.list", { projectId: "other" }),
  ).not.toThrow();
});

it("finds a target on a later desktop page", async () => {
  const f = fixture();
  f.call
    .mockResolvedValueOnce({
      ...visible,
      items: Array.from({ length: 100 }, (_, index) => ({
        cwd: `/fixture-${index}`,
        name: "Fixture",
      })),
      total: 101,
      nextOffset: 100,
    })
    .mockResolvedValueOnce({ ...visible, items: [visible.items[1]], total: 101 });
  await expect(f.dispatch("sessions.list", { projectId: "other" })).resolves.toMatchObject({
    sessions: [],
  });
  expect(f.call.mock.calls[1]?.[1]).toMatchObject({ offset: 100 });
});

it("pages registered projects matched to the live, privacy-filtered desktop directory", async () => {
  const f = fixture();
  await expect(f.dispatch("sessions.projects.list", { limit: 1 })).resolves.toEqual({
    items: [{ projectId: "home", cwd: "/home-project", name: "Home" }],
    total: 2,
    nextOffset: 1,
  });
  await expect(f.dispatch("sessions.projects.list", { offset: 1, limit: 1 })).resolves.toEqual({
    items: [{ projectId: "other", cwd: "C:\\Projects\\Other", name: "Visible name" }],
    total: 2,
    nextOffset: null,
  });
  expect(f.call).toHaveBeenCalledWith(
    "organization.visibleProjects",
    { sessionId: "source", offset: 0, limit: 100 },
    "/home-project",
    principal,
    expect.any(Function),
    undefined,
    expect.any(AbortSignal),
  );
});

it("lists and reads a reachable project and keeps own-project calls independent of desktop", async () => {
  const f = fixture();
  await f.dispatch("sessions.list");
  await f.dispatch("sessions.read", { projectId: "home", sessionId: "source" });
  expect(f.call).not.toHaveBeenCalled();
  await expect(f.dispatch("sessions.list", { projectId: "other" })).resolves.toMatchObject({
    cwd: "C:\\Projects\\Other",
    sessions: [],
  });
  expect(f.projectSessionList).toHaveBeenLastCalledWith("other");
  await expect(
    f.dispatch("sessions.read", { projectId: "other", sessionId: "target" }),
  ).resolves.toMatchObject({});
  await expect(
    f.dispatch("sessions.read", { projectId: "other", sessionId: "source" }),
  ).rejects.toThrow("another project");
});

it.each(["missing", "locked", "remote"])(
  "refuses a %s project before loading its sessions",
  async (projectId) => {
    const f = fixture();
    await expect(f.dispatch("sessions.list", { projectId })).rejects.toThrow(
      "Project is not reachable",
    );
    expect(f.projectSessionList).not.toHaveBeenCalled();
    if (projectId !== "locked") expect(f.call).not.toHaveBeenCalled();
  },
);

it.each([
  { ...visible, environmentId: "another-host" },
  { ...visible, coverage: "one-project" },
  {
    ...visible,
    items: [...visible.items, { cwd: "remote://other/machine", name: "Remote" }],
    total: 4,
  },
  { ...visible, nextOffset: 4 },
  { ...visible, items: [{ cwd: "c:/projects/other/" }] },
])("refuses a malformed visibility page before loading sessions", async (reply) => {
  const f = fixture();
  f.call.mockResolvedValue(reply);
  await expect(f.dispatch("sessions.list", { projectId: "other" })).rejects.toThrow(
    /visibility page/,
  );
  expect(f.projectSessionList).not.toHaveBeenCalled();
});

it.each(["Desktop relay is offline", "Desktop rendering failed"])(
  "fails closed when the relay says %s",
  async (error) => {
    const f = fixture();
    f.call.mockRejectedValue(new Error(error));
    await expect(f.dispatch("sessions.list", { projectId: "other" })).rejects.toThrow(
      "Project visibility is unavailable",
    );
    expect(f.projectSessionList).not.toHaveBeenCalled();
  },
);

it("fails closed at the visibility deadline and when authority is revoked", async () => {
  const f = fixture();
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  try {
    f.call.mockImplementationOnce(async () => {
      deadline.abort();
      throw new Error("Desktop request cancelled");
    });
    await expect(f.dispatch("sessions.list", { projectId: "other" })).rejects.toThrow(
      "visibility timed out",
    );
    f.call.mockImplementationOnce(async () => {
      f.dependencies.conversationAccess.principalForToken.mockResolvedValue(undefined);
      return visible;
    });
    await expect(f.dispatch("sessions.list", { projectId: "other" })).rejects.toThrow(
      "authority revoked",
    );
    expect(f.projectSessionList).not.toHaveBeenCalled();
  } finally {
    timeout.mockRestore();
  }
});
