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
import { getSession, listSessionsByProject } from "./sessionStore";

/** Like the Host's list: the row has the project folder, its summary the chat's own folder. */
const add = (id: string, cwd: string, summary: { cwd?: string; worktreeCwd?: string }) => {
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
