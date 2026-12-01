// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { rememberRemotePendingWorktree } from "../../connections/model/connections";
import { setLocalHostMachine } from "../../connections/model/localHostState";
import type { RemoteMachine } from "../../connections/model/protocol";
import { remotePath } from "../../connections/model/remoteProjects";
import { sessionTerminalCwd } from "./sessionTerminal";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

const folder = (session: object) => sessionTerminalCwd({ id: "chat", ...session } as never);
const remoteShop = remotePath("build", "/work/shop");

beforeEach(() => {
  localStorage.clear();
  setLocalHostMachine({
    id: "m",
    environmentId: "home",
    kind: "local-sync",
  } as unknown as RemoteMachine);
});

it("opens in the chat's worktree, otherwise in its project", () => {
  expect(folder({ cwd: "G:/work/shop", worktreeCwd: "G:/trees/shop-1" })).toBe("G:/trees/shop-1");
  expect(folder({ cwd: "G:/work/shop" })).toBe("G:/work/shop");
  rememberRemotePendingWorktree("chat", "G:/trees/picked");
  expect(folder({ cwd: "G:/work/shop" })).toBe("G:/trees/picked");
  expect(folder({ cwd: "G:/work/shop", worktreeRemoved: true })).toBeUndefined();
});

it("keeps a folder on another computer on that computer", () => {
  expect(folder({ cwd: remoteShop })).toBe(remoteShop);
  expect(folder({ cwd: remoteShop, worktreeCwd: "/trees/shop-1" })).toBe(
    remotePath("build", "/trees/shop-1"),
  );
  expect(
    folder({ cwd: remoteShop, worktreeCwd: remotePath("other", "/trees/shop-1") }),
  ).toBeUndefined();
});

it("has no folder for a chat without a project on another computer", () => {
  expect(
    folder({ cwd: "~", scratchWorkspace: true, remoteExecutionEnvironmentId: "build" }),
  ).toBeUndefined();
});
