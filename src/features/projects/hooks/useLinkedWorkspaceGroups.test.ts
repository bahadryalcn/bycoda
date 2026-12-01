// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { parseCodeWorkspace } from "../model/codeWorkspace";
import { projectDisplayName } from "../model/projectNames";
import { loadRecents, rememberImportedProjects } from "../model/recents";
import {
  importWorkspaceGroup,
  loadProjectGroups,
  projectGroupMembers,
  loadProjectGroupAssignments,
  saveProjectGroupAssignments,
  saveProjectGroups,
} from "../model/projectGroups";
import { saveWorkspaceProjectNames, saveAutoTabGroupLabel } from "../../workspace/model/tabGroups";
import { computeLockSnapshot } from "../../group-lock/model/lockState";
import { effectiveProjectKinds } from "../model/projectKinds";
import { toast } from "../../../shared/ui/ToastRegion";
import { syncLinkedGroup } from "./useLinkedWorkspaceGroups";

const { readTextFile, listDir } = vi.hoisted(() => ({
  readTextFile: vi.fn(),
  listDir: vi.fn(async () => []),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  readTextFile,
  listDir,
  basename: (path: string) => path.split("/").pop(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: vi.fn(async () => {}) }));
vi.mock("../../files/model/fileWatch", () => ({ watchFile: vi.fn(() => () => {}) }));

const lock = vi.hoisted(() => ({
  lockedGroupIds: new Set<string>(),
  lockedProjectKeys: new Set<string>(),
}));
vi.mock("../../group-lock/public/projectLock", () => ({ getGroupLockView: () => ({ lock }) }));

const file = "/work/wallet.code-workspace";
const a = "/work/pf-account/srv";
const b = "/work/pf-payment/srv";
beforeEach(() => {
  localStorage.clear();
  lock.lockedGroupIds.clear();
  lock.lockedProjectKeys.clear();
  vi.restoreAllMocks();
  readTextFile.mockReset();
  listDir.mockReset().mockResolvedValue([]);
});

it("files only unfiled folders, so a sync never moves a project, a root or its workspace", async () => {
  saveProjectGroups([
    { id: "team", name: "Team", collapsed: false, kind: "work" },
    { id: "secret", name: "Secret", collapsed: false },
    { id: "wallet", name: "wallet", collapsed: false, workspaceFile: file, workspaceFolders: [] },
  ]);
  saveProjectGroupAssignments({ "/work": "team", [a]: "team", [b]: "secret" });
  lock.lockedProjectKeys.add(b);
  readTextFile.mockResolvedValue(
    JSON.stringify({
      folders: [
        { path: "." },
        { path: "pf-account/srv" },
        { name: "renamed", path: "pf-payment/srv" },
        { path: "new" },
      ],
    }),
  );
  const name = projectDisplayName(b);
  await syncLinkedGroup("wallet", vi.fn());
  expect(loadProjectGroupAssignments()).toEqual({
    "/work": "team",
    [a]: "team",
    [b]: "secret",
    "/work/new": "wallet",
  });
  expect(projectDisplayName(b)).toBe(name);
});

it.each([
  ["locked", true],
  ["hidden", true],
  ["open but lockable", false],
])("keeps a removed folder filed in a %s, tagged workspace", async (_case, isProtected) => {
  saveProjectGroups([
    {
      id: "wallet",
      name: "Shop",
      collapsed: false,
      kind: "work",
      lockable: true,
      workspaceFile: file,
      workspaceFolders: [a, b],
    },
  ]);
  saveProjectGroupAssignments({ [a]: "wallet", [b]: "wallet" });
  if (isProtected) {
    lock.lockedGroupIds.add("wallet");
    lock.lockedProjectKeys.add(a).add(b);
  }
  const show = vi.spyOn(toast, "show").mockImplementation(() => "");
  readTextFile.mockResolvedValue(JSON.stringify({ folders: [{ path: "pf-account/srv" }] }));
  await syncLinkedGroup("wallet", vi.fn());

  expect(loadProjectGroupAssignments()).toEqual({ [a]: "wallet", [b]: "wallet" });
  expect(loadProjectGroups()[0].workspaceFolders).toEqual([a]);
  expect(effectiveProjectKinds()).toEqual({ [a]: "work", [b]: "work" });
  const { lockedProjectKeys } = computeLockSnapshot({
    groups: loadProjectGroups(),
    assignments: loadProjectGroupAssignments(),
    hasPassword: true,
    unlocked: new Set(),
  });
  expect(lockedProjectKeys.has(b)).toBe(true);

  // Notification history keeps this text, so it never names anything, even while it is open.
  expect(show).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(show.mock.calls)).not.toMatch(/Shop|wallet|pf-|\/work/);
  await syncLinkedGroup("wallet", vi.fn());
  expect(show).toHaveBeenCalledTimes(1);
});

it("keeps aliases across import, reopen and sync without replacing project/session records", async () => {
  rememberImportedProjects([{ path: a, lastUsedAt: 123 }]);
  localStorage.setItem("existing-session-record", JSON.stringify({ id: "session-1", cwd: a }));
  saveAutoTabGroupLabel(a, "srv 3");
  const text = JSON.stringify({
    folders: [{ name: "pf-account-srv", path: "pf-account/srv" }, { path: "pf-payment/srv" }],
  });
  const workspace = parseCodeWorkspace(text, file);
  saveWorkspaceProjectNames(workspace.folders, workspace.folderNames);
  rememberImportedProjects(workspace.folders.map((path) => ({ path, lastUsedAt: 456 })));
  const group = importWorkspaceGroup(workspace.name, file, workspace.folders, {
    lockedGroupIds: new Set(),
    lockedProjectKeys: new Set(),
  })!;
  expect(projectDisplayName(a)).toBe("pf-account-srv");
  expect(projectDisplayName(b)).toBe("srv");
  expect(loadRecents().find((item) => item.path === a)?.openedAt).toBe(123);
  // Startup sync re-reads the file for already-linked members, including name-only edits.
  readTextFile.mockResolvedValue(
    JSON.stringify({
      folders: [
        { name: "account-api", path: "pf-account/srv" },
        { name: "payment-api", path: "pf-payment/srv" },
      ],
    }),
  );
  const added = vi.fn();
  await syncLinkedGroup(loadProjectGroups()[0].id, added);
  expect(projectDisplayName(a)).toBe("account-api");
  expect(projectDisplayName(b)).toBe("payment-api");
  expect(added).not.toHaveBeenCalled();
  expect(projectGroupMembers(group.id, loadProjectGroupAssignments())).toEqual(
    expect.arrayContaining([a, b]),
  );
  readTextFile.mockResolvedValue(
    JSON.stringify({
      folders: [
        { path: "pf-account/srv" },
        { path: "pf-payment/srv" },
        { name: "third-api", path: "third/srv" },
      ],
    }),
  );
  await syncLinkedGroup(group.id, added);
  expect(projectDisplayName(a)).toBe("srv");
  expect(projectDisplayName(b)).toBe("srv");
  expect(projectDisplayName("/work/third/srv")).toBe("third-api");
  expect(loadRecents()).toHaveLength(3);
  expect(localStorage.getItem("existing-session-record")).toBe(
    JSON.stringify({ id: "session-1", cwd: a }),
  );
});
