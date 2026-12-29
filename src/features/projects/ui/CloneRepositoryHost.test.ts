// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../connections";
import { OPEN_PROJECT_PATH_EVENT } from "../model/contributeFlow";
import { CloneRepositoryDialog } from "./CloneRepositoryHost";

const mocks = vi.hoisted(() => ({
  machines: [] as RemoteMachine[],
  reasons: [] as string[],
  defaultParent: vi.fn(),
  startClone: vi.fn(),
  isDirectory: vi.fn(),
  pickFolders: vi.fn(),
}));

vi.mock("../../../platform/tauri/fs", () => ({
  isLocalDirectory: mocks.isDirectory,
  pickFolders: mocks.pickFolders,
}));
vi.mock("../../connections/public/connections", () => ({
  useRemoteMachines: () => ({ machines: mocks.machines, loaded: true }),
  machineLabel: (_all: RemoteMachine[], machine: RemoteMachine) => machine.name,
}));
vi.mock("../../connections/public/localSync", () => ({
  isLocalSyncMachine: (machine: RemoteMachine) => Boolean(machine.localHost),
}));
vi.mock("../../connections/public/machineAvailability", () => ({
  useMachineReasons: () => mocks.reasons,
}));
vi.mock("../../connections/public/projectClones", () => ({
  defaultCloneParent: mocks.defaultParent,
  startProjectClone: mocks.startClone,
}));

const localSync: RemoteMachine = {
  id: "local",
  name: "Local",
  endpoint: "http://127.0.0.1:3774",
  environmentId: "local-env",
  localHost: true,
};
const vps: RemoteMachine = {
  id: "vps",
  name: "Build VPS",
  endpoint: "https://vps.example",
  environmentId: "vps-env",
};
const offlineBox: RemoteMachine = {
  id: "offline",
  name: "Lab box",
  endpoint: "https://lab.example",
  environmentId: "lab-env",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.machines = [localSync, offlineBox, vps];
  mocks.reasons = ["offline", ""];
  mocks.defaultParent.mockImplementation(async (machine?: { id: string }) =>
    machine ? `/home/${machine.id}` : "C:/Users/owner",
  );
  mocks.isDirectory.mockResolvedValue(false);
  mocks.pickFolders.mockResolvedValue([]);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("orders this computer then connected then disabled offline, defaults folder, hides browse for remote, and closes immediately", async () => {
  let resolveClone!: (path: string | undefined) => void;
  mocks.startClone.mockImplementation(
    () => new Promise<string | undefined>((resolve) => (resolveClone = resolve)),
  );
  const opened: string[] = [];
  const onOpen = (event: Event) => {
    opened.push((event as CustomEvent<{ path: string }>).detail.path);
  };
  window.addEventListener(OPEN_PROJECT_PATH_EVENT, onOpen);
  const onClose = vi.fn();

  try {
    await act(async () => root.render(createElement(CloneRepositoryDialog, { onClose })));
    const folderInput = () =>
      document.querySelector<HTMLInputElement>('input[placeholder="Choose a parent folder"]') ??
      document.querySelectorAll<HTMLInputElement>("input")[1]!;
    expect(folderInput().value).toBe("C:/Users/owner");
    expect(
      [...document.querySelectorAll("button")].some((b) => b.textContent === "Choose folder…"),
    ).toBe(true);

    // Open Computer select and verify ordering + offline disabled state.
    const selectTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="listbox"]',
    )!;
    await act(async () => selectTrigger.click());
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(["This computer", "Build VPS", "Lab box"]);
    expect(options[2]?.getAttribute("aria-disabled")).toBe("true");

    // Pick Build VPS: folder updates to remote home and native folder button disappears.
    await act(async () => options[1]?.click());
    expect(mocks.defaultParent).toHaveBeenLastCalledWith({
      id: "vps",
      environmentId: "vps-env",
    });
    expect(folderInput().value).toBe("/home/vps");
    expect(
      [...document.querySelectorAll("button")].some((b) => b.textContent === "Choose folder…"),
    ).toBe(false);

    // Fill URL and submit: dialog closes at once and OPEN_PROJECT_PATH_EVENT fires when done.
    const urlInput = document.querySelector<HTMLInputElement>(
      'input[placeholder="https://github.com/org/repo.git"]',
    )!;
    await typeInto(urlInput, "https://github.com/bycoda/app.git");
    const cloneBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Clone",
    )!;
    await act(async () => cloneBtn.click());
    expect(mocks.startClone).toHaveBeenCalledWith({
      target: { machineId: "vps", environmentId: "vps-env", label: "Build VPS" },
      url: "https://github.com/bycoda/app.git",
      parent: "/home/vps",
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(opened).toEqual([]);

    await act(async () => {
      resolveClone("remote://vps-env/home/vps/app");
    });
    expect(opened).toEqual(["remote://vps-env/home/vps/app"]);
  } finally {
    window.removeEventListener(OPEN_PROJECT_PATH_EVENT, onOpen);
  }
});

it("shows a plain sentence and puts raw error text in details when a remote default folder cannot be read", async () => {
  mocks.defaultParent.mockImplementation(async (machine?: { id: string }) => {
    if (machine) throw new Error("RPC timeout: projects.browse");
    return "C:/Users/owner";
  });
  await act(async () => root.render(createElement(CloneRepositoryDialog, { onClose: vi.fn() })));

  const selectTrigger = document.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="listbox"]',
  )!;
  await act(async () => selectTrigger.click());
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  await act(async () => options[1]?.click());

  const alert = document.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(
    "Could not read your home folder. Retry or choose a folder.",
  );
  expect(alert?.textContent).not.toContain("RPC timeout: projects.browse");

  const detailsButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    /details/i.test(b.textContent ?? ""),
  );
  expect(detailsButton).toBeDefined();
  await act(async () => detailsButton!.click());
  expect(document.body.textContent).toContain("RPC timeout: projects.browse");
});

it("disables modal close controls while validating clone submission, then re-enables on failure", async () => {
  let failCheck!: (reason: Error) => void;
  mocks.isDirectory.mockImplementationOnce(
    () =>
      new Promise<boolean>((_, reject) => {
        failCheck = reject;
      }),
  );
  const onClose = vi.fn();
  await act(async () => root.render(createElement(CloneRepositoryDialog, { onClose })));

  const urlInput = document.querySelector<HTMLInputElement>(
    'input[placeholder="https://github.com/org/repo.git"]',
  )!;
  await typeInto(urlInput, "https://github.com/bycoda/app.git");

  const headerClose = () =>
    document.querySelector<HTMLButtonElement>('header button[aria-label="Close"]')!;
  const cloneBtn = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Clone",
    )!;
  const backdrop = () => document.querySelector<HTMLElement>("[data-modal-layer]")!;

  expect(headerClose().disabled).toBe(false);
  await act(async () => cloneBtn().click());

  expect(headerClose().disabled).toBe(true);
  await act(async () => {
    headerClose().click();
    backdrop().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => failCheck(new Error("Permission denied")));
  expect(headerClose().disabled).toBe(false);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onClose).toHaveBeenCalledOnce();
});
