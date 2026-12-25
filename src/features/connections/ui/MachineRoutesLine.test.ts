// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../model/protocol";
import { MachineRoutesLine } from "./MachineRoutesLine";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const machine = {
  id: "m1",
  name: "Mac",
  endpoint: "ssh://me@100.97.82.0",
  environmentId: "env",
  ssh: { target: "me@100.97.82.0", port: null, remotePort: 3776, alternate: "me@192.168.2.145" },
} as unknown as RemoteMachine;

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  invoke.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const open = () =>
  act(async () => {
    const details = container.querySelector("details")!;
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
const render = async (props: Partial<Parameters<typeof MachineRoutesLine>[0]> = {}) => {
  await act(async () => root.render(createElement(MachineRoutesLine, { machine, ...props })));
  await open();
};

const ROUTES = {
  routes: [
    { address: "100.97.82.0", kind: "tailscale", source: "saved", enabled: true },
    { address: "192.168.2.145", kind: "lan", source: "other", enabled: true },
    { address: "10.0.0.4", kind: "lan", source: "reported", enabled: true },
    { address: "192.168.95.2", kind: "lan", source: "reported", enabled: false },
  ],
  prefer: "saved",
  active: "192.168.2.145",
};
const CHECKS = [
  { address: "100.97.82.0", reachable: false },
  { address: "192.168.2.145", reachable: true },
  { address: "10.0.0.4", reachable: null },
  { address: "192.168.95.2", reachable: false },
];
const answer = (routes: unknown) => (command: string) =>
  Promise.resolve(command === "remote_machine_route_check" ? CHECKS : routes);
const row = (address: string) =>
  container.querySelector(`[data-route="${address}"]`)?.textContent ?? "";

it("asks for nothing until it is opened", async () => {
  invoke.mockImplementation(answer(ROUTES));
  await act(async () => root.render(createElement(MachineRoutesLine, { machine })));
  expect(invoke).not.toHaveBeenCalled();
  await open();
  expect(row("192.168.2.145")).toContain("In use");
});

it("explains failed route reads and retries without claiming an empty route store", async () => {
  invoke.mockRejectedValue(new Error("Host unavailable"));
  await render();
  expect(container.textContent).toContain("Addresses could not be loaded.");
  invoke.mockImplementation(answer(ROUTES));
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Try again")!
      .click(),
  );
  expect(row("100.97.82.0")).toContain("Tailscale");
});

it("reports unavailable probes without claiming no response", async () => {
  invoke.mockImplementation((command: string) =>
    command === "remote_machine_route_check"
      ? Promise.reject(new Error("Probe failed"))
      : Promise.resolve(ROUTES),
  );
  await render();
  expect(container.textContent).toContain("Address check unavailable.");
  expect(container.textContent).not.toContain("Not answering");
});

it("disables the preference while an address is saved", async () => {
  let finish!: (value: unknown) => void;
  invoke.mockImplementation(answer(ROUTES));
  await render();
  invoke.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-route="10.0.0.4"] [role="switch"]')!.click(),
  );
  expect(container.querySelector<HTMLButtonElement>('[aria-label^="Try first"]')!.disabled).toBe(
    true,
  );
  await act(async () => finish(ROUTES));
  expect(container.querySelector<HTMLButtonElement>('[aria-label^="Try first"]')!.disabled).toBe(
    false,
  );
});

it("says in words where every address leads and whether it works", async () => {
  invoke.mockImplementation(answer(ROUTES));
  await render();
  expect(invoke).toHaveBeenCalledWith("remote_machine_routes", {
    machineId: "m1",
    target: machine.ssh,
    environmentId: "env",
  });
  expect(invoke).toHaveBeenCalledWith("remote_machine_route_check", { target: machine.ssh });
  expect(row("100.97.82.0")).toContain("Tailscale · Not answering");
  expect(row("192.168.2.145")).toContain("Home network · In use");
  // Nothing is claimed about an address that could not be checked.
  expect(row("10.0.0.4")).toBe("Home network10.0.0.4");
  expect(row("192.168.95.2")).toContain("Home network · Off");
  // Only addresses the host found can be turned off; the owner edits the other two.
  expect(container.querySelectorAll('[role="switch"]')).toHaveLength(2);
  expect(container.querySelector('[data-route="192.168.2.145"] [role="switch"]')).toBeNull();
  expect(
    container
      .querySelector('[data-route="192.168.95.2"] [role="switch"]')
      ?.getAttribute("aria-checked"),
  ).toBe("false");
});

it("saves a turned-off address without moving the rows", async () => {
  invoke.mockImplementation(answer(ROUTES));
  await render();
  const order = () =>
    [...container.querySelectorAll("[data-route]")].map((item) => item.getAttribute("data-route"));
  const before = order();
  const after = {
    ...ROUTES,
    routes: ROUTES.routes.map((route) =>
      route.address === "10.0.0.4" ? { ...route, enabled: false } : route,
    ),
  };
  invoke.mockImplementation(answer(after));
  await act(async () =>
    (container.querySelector('[data-route="10.0.0.4"] [role="switch"]') as HTMLElement).click(),
  );
  expect(invoke).toHaveBeenCalledWith("remote_machine_route_settings", {
    machineId: "m1",
    target: machine.ssh,
    disabled: ["192.168.95.2", "10.0.0.4"],
    prefer: "saved",
  });
  expect(order()).toEqual(before);
});

it("shows the shared error message and keeps the confirmed setting when saving fails", async () => {
  invoke.mockImplementation(answer(ROUTES));
  await render();
  invoke.mockRejectedValue(new Error("Could not save the route preference"));
  const toggle = container.querySelector<HTMLButtonElement>(
    '[data-route="10.0.0.4"] [role="switch"]',
  )!;
  await act(async () => toggle.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not change this address.",
  );
  expect(container.querySelector('[role="alert"]')?.textContent).not.toContain(
    "Could not save the route preference",
  );
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

it("shows only the saved other address when the desktop lacks the route command", async () => {
  invoke.mockImplementation((command: string) =>
    command === "remote_machine_routes"
      ? Promise.reject("Command remote_machine_routes not found")
      : Promise.resolve([]),
  );
  await render();
  expect(row("100.97.82.0")).toContain("Tailscale");
  expect(row("192.168.2.145")).toContain("Home network");
  expect(container.textContent).not.toContain("could not be loaded");
  expect(container.querySelector("button")).toBeNull();
});

it("explains why a home address cannot work here, and never calls a dead connection in use", async () => {
  invoke.mockImplementation(
    answer({
      ...ROUTES,
      tailscaleHere: false,
      routes: [
        ROUTES.routes[0],
        { ...ROUTES.routes[1], onThisNetwork: false },
        { address: "studio", resolved: "10.0.0.4", kind: "lan", source: "reported", enabled: true },
      ],
    }),
  );
  await render({ connected: false });
  expect(row("192.168.2.145")).toContain("Its home network · Not reachable from here");
  expect(row("100.97.82.0")).toContain("Tailscale is off on this computer");
  expect(row("studio")).toContain("studio (10.0.0.4)");
  expect(container.textContent).not.toContain("In use");
});

it("shows the computer's own listener as the address it answers on", async () => {
  invoke.mockImplementation(
    answer({
      ...ROUTES,
      active: "192.168.2.145:3778",
      routes: [
        ...ROUTES.routes,
        { address: "192.168.2.145:3778", kind: "lan", source: "direct", enabled: true },
      ],
    }),
  );
  await render();
  expect(container.querySelectorAll("[data-route]")).toHaveLength(4);
  expect(row("192.168.2.145")).toContain("In use");
});

it("reports a real read failure whose text merely mentions a missing address", async () => {
  invoke.mockRejectedValue(new Error("SSH config entry not found for no desktop box"));
  await render();
  expect(container.textContent).toContain("Addresses could not be loaded.");
  expect(container.textContent).toContain("Try again");
});

it("lists an account Quick Tunnel as a public link, and marks it in use", async () => {
  const withTunnel = {
    ...ROUTES,
    routes: [
      ...ROUTES.routes,
      { address: "calm-river.trycloudflare.com", kind: "tunnel", source: "account", enabled: true },
    ],
    active: "calm-river.trycloudflare.com",
  };
  invoke.mockImplementation(answer(withTunnel));
  await render();
  expect(row("calm-river.trycloudflare.com")).toContain("Public link · In use");
  expect(row("192.168.2.145")).toContain("Home network · Available");
  // What the account taught cannot be switched off; the host's own addresses keep their switches.
  expect(
    container.querySelector('[data-route="calm-river.trycloudflare.com"] [role="switch"]'),
  ).toBeNull();
});

it("opens the matching address editor from each saved route", async () => {
  invoke.mockImplementation(answer(ROUTES));
  const onEditAddress = vi.fn();
  await render({ onEditAddress });
  const primary = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Edit SSH address"]',
  );
  const backup = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Edit backup address"]',
  );
  expect(primary?.closest("li")?.dataset.route).toBe("100.97.82.0");
  expect(backup?.closest("li")?.dataset.route).toBe("192.168.2.145");
  await act(async () => primary?.click());
  await act(async () => backup?.click());
  expect(onEditAddress.mock.calls).toEqual([["target"], ["alternate"]]);
});

it("offers adding a backup address even when native routes are unavailable", async () => {
  invoke.mockRejectedValue(new Error("Host unavailable"));
  const onEditAddress = vi.fn();
  const primaryOnly = { ...machine, ssh: { ...machine.ssh!, alternate: null } };
  await render({ machine: primaryOnly, onEditAddress });
  const add = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Add backup address",
  );
  expect(add).toBeDefined();
  await act(async () => add?.click());
  expect(onEditAddress).toHaveBeenCalledWith("alternate");
});
