import { beforeEach, expect, it, vi } from "vitest";
import type { LocalHostSessionRow } from "../../connections/model/localHostState";

const host = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));
vi.mock("../../connections/public/localHost", () => ({
  ensureLocalHost: vi.fn(),
  forgetLocalHostSession: vi.fn(),
  localHostRequest: vi.fn(),
  localHostSessionRow: (id: string) => host.rows.get(id),
  localHostSessionRows: () => host.rows,
  patchLocalHostSession: vi.fn(),
  refreshLocalHostSessions: async () => {},
  whenLocalHostIndexed: async () => {},
}));
import {
  countSessionsByProject,
  getSession,
  listRecentSessions,
  listSessionsByProject,
} from "./sessionStore";

/** Like the Host's list: the row has the project folder, its summary the chat's own folder. */
const add = (
  id: string,
  cwd: string,
  summary: {
    cwd?: string;
    worktreeCwd?: string;
    inboxAsk?: string;
    status?: string;
    crewRunId?: string;
    pinned?: boolean;
  },
) => {
  const row = {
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
  } as unknown as LocalHostSessionRow;
  host.rows.set(id, row);
};
const folders = async (id: string) => {
  const session = await getSession(id);
  return [session?.cwd, session?.worktreeCwd];
};

beforeEach(() => host.rows.clear());

it("marks a loaded discussion, and lists it only while it runs or waits", async () => {
  add("chat", "/shop", {});
  add("idle", "/shop", { inboxAsk: "jira:SHOP-1" });
  add("running", "/shop", { inboxAsk: "jira:SHOP-2", status: "running" });
  expect((await getSession("idle"))?.inboxAsk).toEqual({
    key: "jira:SHOP-1",
    title: "",
    url: "",
    provider: "jira",
    fromList: true,
  });
  expect(await getSession("chat")).not.toHaveProperty("inboxAsk");
  const listed = await listSessionsByProject("/shop");
  expect(listed.map(({ id }) => id).sort()).toEqual(["chat", "running"]);
});

it("lists a turn that was cut off as interrupted", async () => {
  add("cut", "/shop", { status: "interrupted" });
  add("idle", "/shop", {});
  const listed = await listSessionsByProject("/shop");
  expect(listed.map(({ id, interrupted }) => [id, !!interrupted]).sort()).toEqual([
    ["cut", true],
    ["idle", false],
  ]);
});

it("leaves out what a crew runs for itself, unless the owner pinned it", async () => {
  add("chat", "/shop", {});
  add("crew", "/shop", { crewRunId: "run" });
  add("pinned", "/shop", { crewRunId: "run", pinned: true });
  for (const listed of [await listRecentSessions(10), await listSessionsByProject("/shop")])
    expect(listed.map(({ id }) => id).sort()).toEqual(["chat", "pinned"]);
});

it("finds a closed worktree chat in its project, and keeps its worktree", async () => {
  add("named", "/shop", { cwd: "/shop-wt/a", worktreeCwd: "/shop-wt/a" });
  add("plain", "/shop", { cwd: "/shop-wt/b" });
  add("main", "/shop", { cwd: "/shop" });
  add("old", "/shop", {});
  add("other", "/bakery", { cwd: "/bakery-wt/a", worktreeCwd: "/bakery-wt/a" });
  add("inside", "/bakery", { cwd: "/shop" });
  add("projectless", "~", { cwd: "~" });
  expect(await folders("named")).toEqual(["/shop", "/shop-wt/a"]);
  expect(await folders("plain")).toEqual(["/shop", "/shop-wt/b"]);
  expect(await folders("main")).toEqual(["/shop", undefined]);
  expect(await folders("old")).toEqual(["/shop", undefined]);
  expect(await folders("projectless")).toEqual(["~", undefined]);
  // Another project's chat stays there, also when it works in this project's folder.
  expect(await folders("other")).toEqual(["/bakery", "/bakery-wt/a"]);
  expect(await folders("inside")).toEqual(["/bakery", "/shop"]);

  const listed = await listSessionsByProject("/shop");
  expect(listed.map(({ id, cwd }) => [id, cwd]).sort()).toEqual(
    ["main", "named", "old", "plain"].map((id) => [id, "/shop"]),
  );
});

it("matches Windows project paths case-insensitively without mixing same-name folders", async () => {
  add("app-session", "C:\\Users\\kraba\\AppData\\Local\\bycoda", {});
  add("bench-session", "C:\\Users\\kraba\\AppData\\Local\\Temp\\bench\\bycoda", {});

  const listed = await listSessionsByProject("c:/users/kraba/appdata/local/bycoda");
  expect(listed.map(({ id }) => id)).toEqual(["app-session"]);
  expect(await countSessionsByProject("c:/users/kraba/appdata/local/bycoda")).toBe(1);
});
