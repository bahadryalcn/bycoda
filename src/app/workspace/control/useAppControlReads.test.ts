// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostSession } from "../../../features/connections/model/protocol";
import type { Block, Session } from "../../../features/sessions/model/session";

// Runs the real `bycoda app` read and wait handlers. Only the Host and Tauri are replaced.
const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
  invoke: vi.fn(),
  request: vi.fn(),
  getSession: vi.fn(),
  rows: new Map<string, { cwd: string }>(),
  locked: new Set<string>(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, isTauri: () => false }));
vi.mock("../../../features/orchestration/model/orchestration", () => ({
  orchestrator: { handle: vi.fn(), run: () => null },
}));
vi.mock("../../../features/group-lock/model/groupLock", async (original) => ({
  ...(await original<typeof import("../../../features/group-lock/model/groupLock")>()),
  getGroupLockView: () => ({ lock: { lockedProjectKeys: mocks.locked } }),
}));
vi.mock("../../../features/sessions/data/sessionStore", async (original) => ({
  ...(await original<typeof import("../../../features/sessions/data/sessionStore")>()),
  getSession: mocks.getSession,
}));
vi.mock("../../../features/connections/model/connections", async (original) => ({
  ...(await original<typeof import("../../../features/connections/model/connections")>()),
  remoteRequest: mocks.request,
  sessionExecutionClientForMachine: () => ({ commandStatus: async () => null }),
  // The Host sends the newest messages with the folder that the chat works in.
  loadRemoteSession: async (_machine: string, id: string) => hostChat(id),
}));
vi.mock("../../../features/connections/model/localHost", async (original) => ({
  ...(await original<typeof import("../../../features/connections/model/localHost")>()),
  refreshLocalHostSessions: async () => {},
}));
vi.mock("../../../features/connections/model/localHostState", async (original) => ({
  ...(await original<typeof import("../../../features/connections/model/localHostState")>()),
  localHostIdentity: () => ({ machineId: "machine", environmentId: "here" }),
  localHostSessionRow: (id: string) => mocks.rows.get(id),
  sameLocalHostFolder: (a: string, b: string) => a === b,
}));
vi.mock("../../../features/projects/model/mobileProjectDirectory", () => ({
  buildMobileProjectDirectory: () => ({
    projects: [
      { cwd: "/shop", name: "Shop" },
      { cwd: "/bakery", name: "Bakery" },
    ],
  }),
}));
vi.mock("../../../features/connections/model/sessionExecutionBinding", async (original) => ({
  ...(await original<
    typeof import("../../../features/connections/model/sessionExecutionBinding")
  >()),
  hostSessionBinding: (session: Session) => ({
    machineId: "machine",
    environmentId: "here",
    sessionId: session.id,
    projectId: "shop",
    created: true,
  }),
}));
vi.mock("./useHistorySourceRegistration", () => ({ useHistorySourceRegistration: () => {} }));

import { newSession } from "../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../features/sessions/model/sessionsStore";
import { useAppControlRequests, type AppControlRequestDeps } from "./useAppControlRequests";

const blocks: Block[] = [
  { id: "question", role: "user", text: "Check the shop" },
  { id: "answer", role: "assistant", text: "The shop is fine" },
];
/** Like `sessions.get`: `cwd` is the folder that the chat works in, here a worktree. */
const hosted: Record<string, { cwd: string; projectId: string }> = {
  sleeping: { cwd: "/shop-wt/a", projectId: "shop" },
  closed: { cwd: "/shop-wt/b", projectId: "shop" },
  // This app still lists it in /shop, but the Host has it in another project.
  moved: { cwd: "/shop", projectId: "bakery" },
};
const hostChat = (id: string): HostSession => ({
  session: { ...newSession("codex", hosted[id].cwd), id, blocks },
  projectId: hosted[id].projectId,
  revision: 1,
  status: "idle",
  updatedAt: 1,
});

type Reply = { ok: boolean; error?: string; result?: unknown };
let deliver: (event: { payload: unknown }) => void;
let root: Root;
let next = 0;

/** Runs one agent call and returns the reply that the agent gets. */
async function call(action: string, sessionId: string): Promise<Reply> {
  const input = action === "sessions.wait" ? { sessionId, timeoutSeconds: 1 } : { sessionId };
  return relay("app", action, input);
}

async function relay(
  namespace: string,
  action: string,
  input: Record<string, unknown>,
): Promise<Reply> {
  const id = `call-${(next += 1)}`;
  deliver({
    payload: { id, namespace, sessionId: "source", requestId: id, action, input },
  });
  const reply = () =>
    mocks.invoke.mock.calls.find(
      ([method, args]) => method === "control_reply" && (args as { id?: string })?.id === id,
    )?.[1];
  await vi.waitFor(() => expect(reply()).toBeDefined(), { timeout: 4_000 });
  return (reply() as { response: Reply }).response;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.locked.clear();
  mocks.rows.clear();
  for (const id of Object.keys(hosted)) mocks.rows.set(id, { cwd: "/shop" });
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.request.mockReset().mockImplementation(async (_machine, _method, params) => {
    const { sessionId } = params as { sessionId: string };
    return hostChat(sessionId);
  });
  // A closed chat comes from the Host's list, which names its project folder.
  mocks.getSession.mockReset().mockImplementation(async (id: string) => {
    if (id === "other") return { ...newSession("codex", "/bakery"), id, worktreeCwd: "/shop" };
    return hosted[id] ? { ...newSession("codex", "/shop"), id, worktreeCwd: hosted[id].cwd } : null;
  });
  resetSessionsStore([
    { ...newSession("codex", "/shop"), id: "source" },
    // A sleeping tab has the chat, but no pane keeps it current.
    { ...newSession("codex", "/shop"), id: "sleeping", worktreeCwd: "/shop-wt/a" },
  ]);
  mocks.listen.mockImplementation(async (_event: string, callback: typeof deliver) => {
    deliver = callback;
    return vi.fn();
  });
  const deps = {
    launchQuickSessionRef: { current: vi.fn() },
    openChatRef: { current: vi.fn() },
  } as unknown as AppControlRequestDeps;
  function Harness() {
    useAppControlRequests(deps);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
});

it("gives a session only unlocked desktop projects on this Host", async () => {
  const request = { sessionId: "source", environmentId: "here", projectCwd: "/shop", limit: 100 };
  mocks.invoke.mockImplementation(
    async (method) => method === "control_desktop_authorize_effect" || undefined,
  );
  mocks.locked.add("/bakery");
  expect(await relay("conversation-ui", "organization.visibleProjects", request)).toEqual({
    ok: true,
    result: {
      items: [{ cwd: "/shop", name: "Shop" }],
      total: 1,
      nextOffset: null,
      coverage: "visible-desktop-projects",
      environmentId: "here",
    },
  });
  expect(
    await relay("conversation-ui", "organization.visibleProjects", {
      ...request,
      environmentId: "other-host",
    }),
  ).toMatchObject({ ok: false });
  mocks.invoke.mockResolvedValue(undefined);
  expect(await relay("conversation-ui", "organization.visibleProjects", request)).toMatchObject({
    ok: false,
    error: "Project directory authority revoked.",
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  resetSessionsStore([]);
  vi.unstubAllGlobals();
});

it("reads and waits for a worktree chat whose tab sleeps or is closed", async () => {
  for (const id of ["sleeping", "closed"]) {
    const read = await call("sessions.read", id);
    expect(read).toMatchObject({ ok: true });
    expect(JSON.stringify(read.result)).toContain("The shop is fine");
    expect(await call("sessions.wait", id)).toMatchObject({
      ok: true,
      result: { sessionId: id, settled: true, busy: false, turn: { turnId: "question" } },
    });
  }
});

it("refuses another project's chat, also one that works in this project's folder", async () => {
  for (const action of ["sessions.read", "sessions.wait"])
    for (const id of ["moved", "other", "missing"]) {
      const reply = await call(action, id);
      expect(reply.ok).toBe(false);
      expect(JSON.stringify(reply)).not.toContain("The shop is fine");
    }
  // The app already knows that this one is in another project, so it asks the Host nothing.
  expect(mocks.request.mock.calls.map(([, , params]) => params.sessionId)).not.toContain("other");
});

it("refuses a worktree chat when only its own folder is locked, also during the read", async () => {
  mocks.locked.add("/shop-wt/b");
  expect(await call("sessions.read", "closed")).toMatchObject({ ok: false });
  expect(mocks.request).not.toHaveBeenCalled();

  for (const action of ["sessions.read", "sessions.wait"]) {
    mocks.locked.clear();
    mocks.request.mockImplementationOnce(async () => {
      mocks.locked.add("/shop-wt/b");
      return hostChat("closed");
    });
    const reply = await call(action, "closed");
    expect(reply.ok).toBe(false);
    expect(JSON.stringify(reply)).not.toContain("The shop is fine");
  }
});
