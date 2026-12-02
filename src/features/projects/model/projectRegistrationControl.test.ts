// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { createPath, resolveProjectLocation } from "../../../platform/tauri/fs";
import { pathKey } from "../../../shared/lib/paths";
import { ensureLocalHostProject } from "../../connections/public/localHost";
import { loadRecents } from "./recents";
import { registerDesktopProject } from "./projectRegistrationControl";

const { locked } = vi.hoisted(() => ({ locked: new Set<string>() }));
vi.mock("../../group-lock/model/groupLock", () => ({
  getGroupLockView: () => ({ lock: { lockedProjectKeys: locked } }),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  createPath: vi.fn(),
  homeDir: vi.fn(async () => "/home/owner"),
  resolveProjectLocation: vi.fn(),
}));
vi.mock("../../connections/public/localHost", () => ({ ensureLocalHostProject: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  locked.clear();
  vi.resetAllMocks();
  vi.mocked(ensureLocalHostProject).mockImplementation(async (cwd) => ({
    id: "host-project",
    cwd,
    name: "Registered",
  }));
});

it("registers an existing owner-approved folder without creating a new directory", async () => {
  vi.mocked(resolveProjectLocation).mockResolvedValue({ path: "/projects/design", identity: "1" });
  const result = await registerDesktopProject(
    { operationId: "existing", mode: "existing", path: "/projects/design" },
    async () => true,
  );
  expect(result).toEqual({
    projectPath: "/projects/design",
    registered: true,
    projectId: "host-project",
  });
  expect(resolveProjectLocation).toHaveBeenCalledWith("/projects/design", undefined, true);
  expect(createPath).not.toHaveBeenCalled();
  expect(loadRecents().map(({ path }) => path)).toContain("/projects/design");
});

it("creates a named folder through the normal native create operation", async () => {
  vi.mocked(createPath).mockResolvedValue("/projects/snake-game");
  vi.mocked(resolveProjectLocation).mockResolvedValue({
    path: "/projects/snake-game",
    identity: "2",
  });
  await registerDesktopProject(
    { operationId: "new", mode: "new", parentPath: "/projects", name: "Snake Game" },
    async () => true,
  );
  expect(createPath).toHaveBeenCalledWith("/projects", "snake-game", true, true);
  expect(loadRecents().map(({ path }) => path)).toContain("/projects/snake-game");
});

it("refuses locked descendants and rechecks authorization before registering", async () => {
  locked.add(pathKey("/projects/locked"));
  await expect(
    registerDesktopProject(
      { operationId: "locked", mode: "existing", path: "/projects/locked/child" },
      async () => true,
    ),
  ).rejects.toThrow("private");
  expect(resolveProjectLocation).not.toHaveBeenCalled();
  vi.mocked(resolveProjectLocation).mockResolvedValue({ path: "/projects/design", identity: "1" });
  const authorized = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  await expect(
    registerDesktopProject(
      { operationId: "revoked", mode: "existing", path: "/projects/design" },
      authorized,
    ),
  ).rejects.toThrow("authority changed");
  expect(loadRecents()).toEqual([]);
});

it("reports durable rail registration separately when the Host cannot confirm an ID", async () => {
  vi.mocked(resolveProjectLocation).mockResolvedValue({ path: "/projects/design", identity: "1" });
  vi.mocked(ensureLocalHostProject).mockRejectedValue(new Error("Host offline"));
  const result = await registerDesktopProject(
    { operationId: "offline", mode: "existing", path: "/projects/design" },
    async () => true,
  );
  expect(result).toMatchObject({
    registered: true,
    projectPath: "/projects/design",
    next: expect.any(String),
  });
  expect(result).not.toHaveProperty("projectId");
});
