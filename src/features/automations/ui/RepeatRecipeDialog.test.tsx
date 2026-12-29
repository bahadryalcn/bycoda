// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as hostAutomationClient from "../model/hostAutomationClient";
import { RepeatRecipeDialog, type RepeatSource } from "./RepeatRecipeDialog";

vi.mock("../hooks/useAutomationRoutingHost", () => ({
  useAutomationRoutingHost: () => ({ machineId: "local", supported: false }),
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const LOCAL_MACHINE = {
  id: "local",
  name: "This computer",
  endpoint: "http://127.0.0.1:3774",
  environmentId: "env-local",
  localHost: true,
};

const sampleTask: RepeatSource = {
  id: "task-1",
  projectId: "proj-1",
  title: "Nightly audit",
  prompt: "Run the nightly audit and report issues",
  harness: "codex",
  model: "codex:default",
  modelSettings: {},
  runtimeMode: "supervised",
  status: "done",
  createdAt: 1,
  updatedAt: 2,
  machineId: "local",
  cwd: "/work/app",
} as RepeatSource;

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function findButton(label: string) {
  return [...document.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => void (await Promise.resolve()));
  }
}

it("shows first-load discovery error with Retry, preserves edits, and restores actions on retry", async () => {
  const discover = vi
    .spyOn(hostAutomationClient, "backgroundMachines")
    .mockRejectedValueOnce(new Error("Host IPC offline"))
    .mockResolvedValueOnce([LOCAL_MACHINE]);
  const client = makeClient();

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose: vi.fn() }),
      ),
    ),
  );
  await flush();

  await vi.waitFor(() => {
    expect(discover).toHaveBeenCalledTimes(1);
    expect(findButton("Retry")).toBeTruthy();
  });
  expect(document.body.textContent).toMatch(/Could not load (machines|computers)\./);
  expect(document.body.textContent).not.toContain("Loading…");
  expect(findButton("Save recipe")?.getAttribute("aria-disabled")).toBe("true");
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).toBe("true");

  // Edit the recipe name while discovery has failed.
  const nameInput = document.querySelector<HTMLInputElement>("input")!;
  expect(nameInput).toBeTruthy();
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(nameInput, "Edited nightly audit");
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(nameInput.value).toBe("Edited nightly audit");

  // Click Retry to refetch machines.
  const retryBtn = findButton("Retry");
  expect(retryBtn).toBeTruthy();
  await act(async () => retryBtn!.click());
  await vi.waitFor(() => {
    expect(discover).toHaveBeenCalledTimes(2);
    expect(findButton("Save recipe")?.getAttribute("aria-disabled")).not.toBe("true");
  });
  expect(nameInput.value).toBe("Edited nightly audit");
  expect(findButton("Retry")).toBeUndefined();
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true");
});

it("keeps usable cached machine data when a background refresh fails", async () => {
  vi.spyOn(hostAutomationClient, "backgroundMachines").mockRejectedValue(
    new Error("Transient IPC error"),
  );
  const client = makeClient();
  client.setQueryData(["recipe-machines"], [LOCAL_MACHINE]);

  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RepeatRecipeDialog, { task: sampleTask, onClose: vi.fn() }),
      ),
    ),
  );
  await act(async () => void (await client.invalidateQueries({ queryKey: ["recipe-machines"] })));
  await flush();

  expect(document.body.textContent).not.toContain("Could not load computers.");
  expect(findButton("Save recipe")?.getAttribute("aria-disabled")).not.toBe("true");
  expect(findButton("Save and run")?.getAttribute("aria-disabled")).not.toBe("true");
});
