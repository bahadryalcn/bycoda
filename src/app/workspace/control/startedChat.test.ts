import { beforeEach, expect, it, vi } from "vitest";
import type { HostSession } from "../../../features/connections/model/protocol";
import { newSession, type Session } from "../../../features/sessions/model/session";

const host = vi.hoisted(() => ({
  request: vi.fn(),
  rows: new Map<string, { cwd: string }>(),
}));
vi.mock("../../../features/connections/model/connections", () => ({
  remoteRequest: host.request,
}));
vi.mock("../../../features/connections/model/localHost", () => ({
  refreshLocalHostSessions: async () => {},
}));
vi.mock("../../../features/connections/model/localHostState", () => ({
  localHostSessionRow: (id: string) => host.rows.get(id),
  // `shop` and `shop-again` are two registrations of one folder.
  sameLocalHostFolder: (a: string, b: string) =>
    a === b || [a, b].every((id) => id.startsWith("shop")),
}));
vi.mock("../../../features/connections/model/machineEnabled", () => ({
  isMachineEnabled: () => true,
}));
vi.mock("../../../features/connections/model/sessionExecutionBinding", () => ({
  hostSessionBinding: (session: { id: string }) => ({
    machineId: "machine",
    environmentId: "here",
    sessionId: session.id,
    projectId: "shop",
    created: true,
  }),
}));
vi.mock("../../../features/connections/model/sessionMachineTarget", () => ({
  remoteSessionProject: () => undefined,
  remoteSessionProjectKey: () => "",
}));
import { findStartedChat, readStartedChat, readStartedChatState } from "./startedChat";

/** Like `sessions.get`: the Host's `cwd` is the folder that the chat works in. */
const reply = (session: Partial<Session>, projectId = "shop"): HostSession => ({
  session: { ...newSession("codex", "/shop"), id: "chat", ...session },
  projectId,
  revision: 4,
  status: "idle",
  updatedAt: 1,
});
const chat = (cwd: string): Session => ({ ...newSession("codex", cwd), id: "chat" });
const read = async (session: Session) => {
  const { cwd, worktreeCwd } = (await readStartedChat((await findStartedChat(session))!)).session;
  return { cwd, worktreeCwd };
};

beforeEach(() => {
  host.request.mockReset();
  host.rows.clear();
  host.rows.set("chat", { cwd: "/shop" });
});

it("gives a worktree chat its project folder, however the app found the chat", async () => {
  const expected = { cwd: "/shop", worktreeCwd: "/shop-wt/a" };
  for (const saved of [
    // A worktree that the Host manages, one that the composer made, and one that was chosen.
    { cwd: "/shop-wt/a", worktreeCwd: "/shop-wt/a", workspaceId: "workspace" },
    { cwd: "/shop-wt/a", worktreeCwd: "/shop-wt/a" },
    { cwd: "/shop-wt/a" },
  ]) {
    host.request.mockResolvedValue(reply(saved));
    // An open or sleeping tab has the project folder; a closed chat can have the worktree.
    expect(await read(chat("/shop"))).toEqual(expected);
    expect(await read(chat("/shop-wt/a"))).toEqual(expected);
  }
  host.request.mockResolvedValue(reply({}));
  expect(await read(chat("/shop"))).toEqual({ cwd: "/shop", worktreeCwd: undefined });
  // The pane saves its unconfirmed messages under the project folder.
  expect((await findStartedChat(chat("/shop-wt/a")))?.outboxKey).toBe("/shop");
});

it("takes a second registration of the same folder", async () => {
  host.request.mockResolvedValue(reply({ cwd: "/shop-wt/a" }, "shop-again"));
  expect(await read(chat("/shop"))).toEqual({ cwd: "/shop", worktreeCwd: "/shop-wt/a" });
});

it("gives another project's chat no folder, also when it works in this project's folder", async () => {
  for (const cwd of ["/bakery", "/bakery-wt/a", "/shop", "/shop-wt/a"]) {
    host.request.mockResolvedValue(reply({ cwd }, "bakery"));
    expect(await read(chat("/shop"))).toEqual({ cwd: "", worktreeCwd: undefined });
  }
});

it("reads only the state, and nothing when it did not change", async () => {
  const found = (await findStartedChat(chat("/shop")))!;
  host.request.mockResolvedValueOnce(reply({ cwd: "/shop-wt/a" })).mockResolvedValueOnce(null);
  expect((await readStartedChatState(found))?.session.cwd).toBe("/shop");
  expect(await readStartedChatState(found, 4)).toBeUndefined();
  expect(host.request.mock.calls.map(([, method, params]) => [method, params])).toEqual([
    ["sessions.get", { sessionId: "chat", preview: true, summary: true }],
    ["sessions.get", { sessionId: "chat", preview: true, summary: true, revision: 4 }],
  ]);
});
