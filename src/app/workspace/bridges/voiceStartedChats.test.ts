// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalHostSessionRow } from "../../../features/connections/model/localHostState";
import type { Session } from "../../../features/sessions/model/session";

// Voice with closed chats as the Host's list has them. The real chat store reads the rows.
const host = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  send: vi.fn(
    async (_message: { session: Session; text: string; admit: () => void }): Promise<unknown> => ({
      requestId: "request",
      earlier: false,
    }),
  ),
}));
vi.mock("../../../features/connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../../features/connections/public/localHost")>()),
  localHostSessionRow: (id: string) => host.rows.get(id),
  localHostSessionRows: () => host.rows,
  refreshLocalHostSessions: async () => {},
  whenLocalHostIndexed: async () => {},
}));
vi.mock("../control/messageWithoutPane", () => ({
  goesWithoutPane: async () => true,
  sendWithoutPane: host.send,
}));
import { useVoiceAppBridge } from "./useVoiceAppBridge";

/** Like the Host's list: the row has the project folder, its summary the chat's own folder. */
const add = (id: string, cwd: string, summary: { cwd?: string; worktreeCwd?: string }) =>
  host.rows.set(id, {
    projectId: cwd,
    cwd,
    summary: {
      id,
      title: id,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
      projectId: cwd,
      revision: 1,
      status: "idle",
      updatedAt: 1,
      ...summary,
    },
  } as unknown as LocalHostSessionRow);

let projects: { path: string }[];
let bridge: ReturnType<typeof useVoiceAppBridge>;
let root: Root;
const onSubmit = vi.fn(async () => true);
function Probe() {
  bridge = useVoiceAppBridge({
    projects,
    sessions: [],
    projectPath: "/shop",
    launch: vi.fn(async () => {}),
    appendEmpty: vi.fn(),
    onSubmit,
  });
  return null;
}
const render = () => act(async () => root.render(createElement(Probe)));
const submit = (sessionId: string, projectPath = "/shop") =>
  bridge.workspace.execute("workspace.sessions.submit", {
    sessionId,
    projectPath,
    requestId: `${sessionId}-${projectPath}`,
    text: "Check it",
  });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host.rows.clear();
  host.send.mockClear();
  onSubmit.mockClear();
  add("named", "/shop", { cwd: "/shop-wt/a", worktreeCwd: "/shop-wt/a" });
  add("plain", "/shop", { cwd: "/shop-wt/b" });
  add("other", "/bakery", { cwd: "/bakery-wt/a", worktreeCwd: "/bakery-wt/a" });
  add("inside", "/bakery", { cwd: "/shop" });
  projects = [{ path: "/shop" }];
  root = createRoot(document.createElement("div"));
  await render();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("sends work to a closed worktree chat of the project", async () => {
  for (const [id, worktreeCwd] of [
    ["named", "/shop-wt/a"],
    ["plain", "/shop-wt/b"],
  ]) {
    expect(await submit(id)).toMatchObject({ status: "accepted", sessionId: id });
    const message = host.send.mock.lastCall![0];
    expect(message).toMatchObject({ session: { id, cwd: "/shop", worktreeCwd }, text: "Check it" });
    // The project is in the list, not the worktree.
    expect(() => message.admit()).not.toThrow();
  }
  // Voice's own turns use the same lookup.
  expect(await bridge.onSubmit("named", "Again")).toBe(true);
  expect(host.send).toHaveBeenCalledTimes(3);
  expect(onSubmit).not.toHaveBeenCalled();
});

it("refuses another project's chat, also one that works in this project's folder", async () => {
  for (const id of ["other", "inside"])
    expect(await submit(id)).toMatchObject({ status: "rejected" });
  // Also when both projects are in the list and only the request names the wrong one.
  projects = [{ path: "/shop" }, { path: "/bakery" }];
  await render();
  for (const id of ["other", "inside"])
    expect(await submit(id, "/shop/")).toMatchObject({ status: "rejected" });
  expect(host.send).not.toHaveBeenCalled();
  expect(await submit("inside", "/bakery")).toMatchObject({ status: "accepted" });
});

it("refuses the send when the project is locked during it", async () => {
  expect(await submit("named")).toMatchObject({ status: "accepted" });
  const { admit } = host.send.mock.lastCall![0];
  // A locked project is not in voice's list.
  projects = [];
  await render();
  expect(admit).toThrow("locked or unavailable");
  expect(await submit("plain")).toMatchObject({ status: "rejected" });
  expect(host.send).toHaveBeenCalledOnce();
});
