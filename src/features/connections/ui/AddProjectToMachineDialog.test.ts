// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { AddProjectToMachineDialog } from "./AddProjectToMachineDialog";
import type { AddProjectToMachineRequest } from "../model/addProjectToMachine";
import { pickFolderOnMachine } from "../model/machineFolderPick";
import * as model from "../model/addProjectToMachine";
import { startProjectClone } from "../model/projectClones";
import { AddProjectToMachineHost } from "./AddProjectToMachineHost";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../model/machineFolderPick", () => ({ pickFolderOnMachine: vi.fn() }));
vi.mock("../model/addProjectToMachine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/addProjectToMachine")>()),
  defaultCloneParent: vi.fn(),
  listIgnoredFiles: vi.fn(),
}));

vi.mock("../model/projectClones", () => ({
  startProjectClone: vi.fn(),
  useCloneAnnouncement: () => "",
}));

const URL = "git@github.com:acme/app.git";
let root: Root;
let container: HTMLDivElement;
const done = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  done.mockReset();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "remote_machines")
      return [{ id: "m", name: "Home server", endpoint: "ssh://home", environmentId: "env" }];
    throw new Error(`Unexpected ${String(command)}`);
  });
  vi.mocked(model.defaultCloneParent).mockResolvedValue("/home/me");
  vi.mocked(model.listIgnoredFiles).mockResolvedValue([".env", "notes.txt"]);
  vi.mocked(startProjectClone).mockReset();
  vi.mocked(pickFolderOnMachine).mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const flush = async () => {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

async function render() {
  const request: AddProjectToMachineRequest = {
    target: { kind: "remote", machineId: "m" },
    sourceCwd: "/work/app",
    url: URL,
    claim: () => undefined,
    settle: () => undefined,
  };
  await act(async () =>
    root.render(createElement(AddProjectToMachineDialog, { request, onDone: done })),
  );
  await flush();
}

const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.includes(text),
  ) as HTMLButtonElement;

it("closes immediately and keeps the draft waiting for the selected copy", async () => {
  let complete!: (path: string) => void;
  vi.mocked(startProjectClone).mockReturnValue(new Promise((resolve) => (complete = resolve)));
  await act(async () => root.render(createElement(AddProjectToMachineHost)));
  let claimed = false;
  const answer = new Promise<string | undefined>((resolve) => {
    const request: AddProjectToMachineRequest = {
      target: { kind: "remote", machineId: "m" },
      sourceCwd: "/work/app",
      sessionId: "draft",
      url: URL,
      claim: () => {
        claimed = true;
      },
      settle: resolve,
    };
    act(() => {
      window.dispatchEvent(
        new CustomEvent(model.ADD_PROJECT_TO_MACHINE_EVENT, { detail: request }),
      );
    });
  });
  const result = answer.then(done);
  await flush();
  expect(claimed).toBe(true);
  expect(document.body.textContent).toContain("Add to Home server");
  await act(async () => button("HTTPS").click());
  await act(async () => button("Clone").click());
  await flush();
  expect(document.body.textContent).not.toContain("Add to Home server");
  expect(startProjectClone).toHaveBeenCalledExactlyOnceWith({
    target: { machineId: "m", environmentId: "env", label: "Home server" },
    url: "https://github.com/acme/app.git",
    parent: "/home/me",
    sessionId: "draft",
    copyFrom: { cwd: "/work/app", files: [".env"] },
  });
  expect(done).not.toHaveBeenCalled();
  complete("remote://env/home/me/app");
  await result;
  expect(done).toHaveBeenCalledWith("remote://env/home/me/app");
});

it("settles with the located folder and returns when the pick is cancelled", async () => {
  await render();
  vi.mocked(pickFolderOnMachine).mockResolvedValueOnce(undefined);
  await act(async () => button("Locate folder").click());
  await flush();
  expect(pickFolderOnMachine).toHaveBeenCalledWith({ kind: "remote", machineId: "m" });
  expect(done).not.toHaveBeenCalled();
  expect(button("Clone")).toBeTruthy();
  vi.mocked(pickFolderOnMachine).mockResolvedValueOnce("remote://env/srv/app");
  await act(async () => button("Locate folder").click());
  await flush();
  expect(done).toHaveBeenCalledWith("remote://env/srv/app");
});

it("keeps a folder picker failure behind Details and allows another choice", async () => {
  vi.mocked(pickFolderOnMachine).mockRejectedValue(new Error("Permission denied"));
  await render();
  await act(async () => button("Locate folder").click());
  await flush();
  expect(document.body.textContent).toContain("Could not add the project to this computer.");
  // The raw text is behind Details, not in the line.
  expect(document.body.textContent).not.toContain("Permission denied");
  await act(async () => button("Details").click());
  expect(document.body.textContent).toContain("Permission denied");
  expect(done).not.toHaveBeenCalled();
  expect(button("Clone").disabled).toBe(false);
});
