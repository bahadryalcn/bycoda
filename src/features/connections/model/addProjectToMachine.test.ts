import { beforeEach, expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({
  gitRemotes: vi.fn(),
  homeDir: vi.fn(),
  listDir: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFileChecked: vi.fn(),
}));
const pickFolderOnMachine = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/tauri/fs", () => fs);
vi.mock("./machineFolderPick", () => ({ pickFolderOnMachine }));
vi.mock("./connections", () => ({ remoteRequest: vi.fn() }));

import {
  ADD_PROJECT_TO_MACHINE_EVENT,
  addProjectToMachine,
  cloneDestination,
  cloneUrlChoices,
  copiedByDefault,
  copyIgnoredFiles,
  listIgnoredFiles,
  repositoryNames,
  type AddProjectToMachineRequest,
} from "./addProjectToMachine";

const MAC = { kind: "remote", machineId: "m2" } as const;

beforeEach(() => {
  vi.stubGlobal("window", new EventTarget());
  for (const mock of [...Object.values(fs), pickFolderOnMachine]) mock.mockReset();
});

it("offers the same repository over SSH and HTTPS", () => {
  expect(cloneUrlChoices("git@github.com:owner/clinic.git")).toEqual({
    ssh: "git@github.com:owner/clinic.git",
    https: "https://github.com/owner/clinic.git",
    current: "ssh",
  });
  expect(cloneUrlChoices("https://github.com/owner/clinic")).toEqual({
    ssh: "git@github.com:owner/clinic.git",
    https: "https://github.com/owner/clinic",
    current: "https",
  });
  expect(repositoryNames("git@github.com:owner/clinic.git")).toEqual({
    label: "owner/clinic",
    folder: "clinic",
  });
  expect(repositoryNames("https://example.org/owner/clinic.git?ref=main#branch")).toEqual({
    label: "owner/clinic",
    folder: "clinic",
  });
  expect(cloneDestination("C:\\Users\\me\\", "git@github.com:owner/clinic.git")).toBe(
    "C:\\Users\\me\\clinic",
  );
  expect(cloneDestination("/Users/me", "git@github.com:owner/clinic.git")).toBe("/Users/me/clinic");
});

it("goes straight to the folder browser when the source has no hosted remote", async () => {
  fs.gitRemotes.mockResolvedValue([{ name: "origin", url: "C:/repos/clinic" }]);
  pickFolderOnMachine.mockResolvedValue("remote://env/Users/me/clinic");
  await expect(addProjectToMachine(MAC, "G:/clinic")).resolves.toBe("remote://env/Users/me/clinic");
});

it("asks the mounted dialog and resolves with its answer", async () => {
  fs.gitRemotes.mockResolvedValue([{ name: "origin", url: "git@github.com:owner/clinic.git" }]);
  window.addEventListener(ADD_PROJECT_TO_MACHINE_EVENT, (event) => {
    const request = (event as CustomEvent<AddProjectToMachineRequest>).detail;
    request.claim();
    expect(request.url).toBe("git@github.com:owner/clinic.git");
    request.settle("remote://env/Users/me/clinic");
  });
  await expect(addProjectToMachine(MAC, "G:/clinic")).resolves.toBe("remote://env/Users/me/clinic");
  expect(pickFolderOnMachine).not.toHaveBeenCalled();
});

it("lists ignored files and leaves out folders git ignores whole", async () => {
  fs.listDir.mockImplementation(async (path: string) =>
    path === "G:/clinic"
      ? [
          { name: ".env", path: "G:/clinic/.env", isDir: false, ignored: true },
          { name: "README.md", path: "G:/clinic/README.md", isDir: false, ignored: false },
          { name: "node_modules", path: "G:/clinic/node_modules", isDir: true, ignored: true },
          { name: ".git", path: "G:/clinic/.git", isDir: true, ignored: false },
          { name: "apps", path: "G:/clinic/apps", isDir: true, ignored: false },
        ]
      : [{ name: ".env.local", path: `${path}/.env.local`, isDir: false, ignored: true }],
  );
  await expect(listIgnoredFiles("G:/clinic")).resolves.toEqual([".env", "apps/.env.local"]);
  expect(fs.listDir).toHaveBeenCalledTimes(2);
  expect(copiedByDefault("apps/.env.local")).toBe(true);
  expect(copiedByDefault("PRIVATE-NOTES.md")).toBe(false);
});

it("copies the chosen files and reports the ones that fail", async () => {
  fs.readTextFile.mockImplementation(async (path: string) => {
    if (path.endsWith("logo.png")) throw new Error("not text");
    return "KEY=1";
  });
  fs.writeTextFileChecked.mockResolvedValue({});
  await expect(
    copyIgnoredFiles("G:/clinic/", "remote://env/Users/me/clinic", [".env", "logo.png"]),
  ).resolves.toEqual(["logo.png"]);
  expect(fs.writeTextFileChecked).toHaveBeenCalledWith(
    "remote://env/Users/me/clinic/.env",
    "KEY=1",
  );
});
