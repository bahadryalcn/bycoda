// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ machines: [] as unknown[], projects: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => mocks.machines) }));
vi.mock("../../../automations/public/hostMachines", async (original) => ({
  ...(await original<object>()),
  machineProjects: mocks.projects,
}));

import { useCrewsPageScope } from "./useCrewsPageScope";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = {
  id: "here",
  name: "This computer (local sync)",
  endpoint: "http://127.0.0.1:4100",
  environmentId: "env-here",
  localHost: true,
};
const mac = { id: "mac", name: "Mac", endpoint: "http://10.0.0.2:4100", environmentId: "env-mac" };
const opened = "remote://env-mac/Users/me/app";

let root: Root;
let scope: ReturnType<typeof useCrewsPageScope>;
function Probe({ cwd }: { cwd: string }) {
  const current = useCrewsPageScope(cwd);
  scope = current;
  return null;
}
async function open(cwd: string) {
  root = createRoot(document.createElement("div"));
  const client = new QueryClient();
  await act(async () =>
    root.render(createElement(QueryClientProvider, { client }, createElement(Probe, { cwd }))),
  );
}
const settled = (check: () => void) => act(async () => vi.waitFor(check));

beforeEach(() => {
  mocks.machines = [mac, here];
  mocks.projects.mockReset().mockImplementation(async (machine: { id: string }) => {
    if (machine.id === "mac") throw new Error("Mac did not answer");
    return [
      { id: "p1", name: "other", cwd: "/work/other" },
      { id: "p2", name: "app", cwd: "/work/app" },
    ];
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
});

it("opens on this computer's matching project while a server project is open", async () => {
  await open(opened);
  await settled(() => expect(scope.cwd).toBe("/work/app"));
  expect(scope.machineId).toBe("here");
  expect(scope.machines.map((machine) => machine.id)).toEqual(["here", "mac"]);
  // The server is never asked before the owner chooses it.
  expect(mocks.projects.mock.calls.map(([machine]) => machine.id)).toEqual(["here"]);
});

it("follows the chosen server, and reports one that does not answer", async () => {
  await open("/work/app");
  expect(scope.cwd).toBe("/work/app");
  await act(async () => scope.choose("mac"));
  await settled(() => expect(scope.failure).toBeTruthy());
  expect(scope.cwd).toBe("");
  expect(scope.machineId).toBe("mac");
});

it("falls back to the opened server project when this computer has no project", async () => {
  mocks.projects.mockResolvedValue([]);
  await open(opened);
  await settled(() => expect(scope.cwd).toBe(opened));
  expect(scope.machineId).toBe("mac");
});
