// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../model/protocol";
import { SessionMachinePicker } from "./SessionMachinePicker";

const { inventory, connection, disabled, requestAdd } = vi.hoisted(() => ({
  inventory: vi.fn(),
  connection: vi.fn(),
  disabled: vi.fn(),
  requestAdd: vi.fn(),
}));

vi.mock("../model/connections", () => ({ useRemoteMachines: inventory }));
vi.mock("../model/machineAdd", () => ({ requestMachineAdd: requestAdd }));
vi.mock("../model/remoteHealth", () => ({
  readRemoteConnection: connection,
  subscribeChanges: () => () => undefined,
}));
vi.mock("../model/machineEnabled", () => ({
  isMachineEnabled: (id: string) => !disabled(id),
  subscribeDisabledMachines: () => () => undefined,
}));

const office: RemoteMachine = {
  id: "office",
  name: "Build box",
  endpoint: "http://office",
  environmentId: "office-env",
};
const home: RemoteMachine = {
  ...office,
  id: "home",
  endpoint: "http://home",
  environmentId: "home-env",
};
const local: RemoteMachine = {
  ...office,
  id: "local",
  name: "Laptop",
  endpoint: "http://127.0.0.1:3774",
  environmentId: "local-env",
  localHost: true,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  inventory.mockReturnValue({ machines: [local, office, home], loaded: true });
  connection.mockReturnValue({ status: "connected" });
  disabled.mockReturnValue(false);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const trigger = () => container.querySelector("button") as HTMLButtonElement;

async function render(props: Parameters<typeof SessionMachinePicker>[0]) {
  await act(async () => root.render(createElement(SessionMachinePicker, props)));
}

it("deduplicates the local machine and separates identically named remote machines", async () => {
  const onSelect = vi.fn();
  const triggerRef = createRef<HTMLButtonElement>();
  await render({ environmentId: local.environmentId, onSelect, triggerRef });
  expect(triggerRef.current).toBe(trigger());
  expect(trigger().textContent).toBe("This computer");
  await act(async () => trigger().click());
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  expect(options.map((option) => option.textContent)).toEqual([
    "This computer",
    "Build box (http://office)",
    "Build box (http://home)",
  ]);
  await act(async () => options[2]?.click());
  expect(onSelect).toHaveBeenCalledWith(home.environmentId);
});

it("keeps a disconnected selection visible and exposes usable alternatives", async () => {
  connection.mockImplementation((id: string) => ({
    status: id === office.environmentId ? "unreachable" : "connected",
  }));
  const onSelect = vi.fn();
  await render({ environmentId: office.environmentId, onSelect });
  expect(trigger().textContent).toBe("Build box (http://office) · Offline");
  await act(async () => trigger().click());
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  expect(options[1]?.getAttribute("aria-checked")).toBe("true");
  expect(options[1]?.disabled).toBe(true);
  await act(async () => options[0]?.click());
  expect(onSelect).toHaveBeenCalledWith(undefined);
});

it("renders an established machine as a read-only label", async () => {
  inventory.mockReturnValue({
    machines: [local, office, { ...home, name: "Home server" }],
    loaded: true,
  });
  await render({ environmentId: home.environmentId, disabled: true, onSelect: vi.fn() });
  expect(container.textContent).toBe("Home server");
  expect(container.querySelector("button")).toBeNull();
});

async function optionLabels(props: Parameters<typeof SessionMachinePicker>[0]) {
  await render(props);
  await act(async () => trigger().click());
  return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map(
    (option) => option.textContent,
  );
}

it("lists machines holding the project first and offers the rest as Add to", async () => {
  const labels = await optionLabels({
    environmentId: office.environmentId,
    projectMachines: [office.environmentId],
    onSelect: vi.fn(),
  });
  expect(labels).toEqual([
    "Build box (http://office)",
    "Add to this computer",
    "Add to Build box (http://home)",
  ]);
});

it("keeps this computer first when it holds the project", async () => {
  const onSelect = vi.fn();
  const labels = await optionLabels({ projectMachines: ["", home.environmentId], onSelect });
  expect(labels).toEqual([
    "This computer",
    "Build box (http://home)",
    "Add to Build box (http://office)",
  ]);
  const addGroup = document.querySelector('[role="group"][aria-label="Add project"]');
  expect(addGroup?.textContent).toContain("Add to Build box (http://office)");
  expect(addGroup?.textContent).not.toContain("This computer");
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  await act(async () => options[2]?.click());
  expect(onSelect).toHaveBeenCalledWith(office.environmentId);
});

it("adds a separator and Add computer action last, calling requestMachineAdd instead of onSelect", async () => {
  const onSelect = vi.fn();
  await render({ environmentId: undefined, onSelect });
  await act(async () => trigger().click());
  const separators = document.querySelectorAll('[role="separator"]');
  expect(separators.length).toBeGreaterThanOrEqual(1);
  const actions = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const addComputer = actions.at(-1);
  expect(addComputer?.textContent).toBe("Add computer…");
  await act(async () => addComputer?.click());
  expect(requestAdd).toHaveBeenCalledOnce();
  expect(onSelect).not.toHaveBeenCalled();
});

it("still offers Add computer when no other computer is connected", async () => {
  inventory.mockReturnValue({ machines: [local], loaded: true });
  const onSelect = vi.fn();
  await render({ environmentId: undefined, onSelect });
  await act(async () => trigger().click());
  const radios = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  expect(radios.map((option) => option.textContent)).toEqual(["This computer"]);
  expect(document.querySelectorAll('[role="separator"]').length).toBe(1);
  const addComputer = document.querySelector<HTMLButtonElement>('[role="menuitem"]');
  expect(addComputer?.textContent).toBe("Add computer…");
  await act(async () => addComputer?.click());
  expect(requestAdd).toHaveBeenCalledOnce();
  expect(onSelect).not.toHaveBeenCalled();
});
