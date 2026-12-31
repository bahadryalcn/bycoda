// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { RevealedSetting } from "../../../shared/ui/settings";
import { requestMachineReconnect } from "../model/connections";
import { requestMachineAdd } from "../model/machineAdd";
import type { MachineRoutes } from "../model/machineRoutes";
import { registerAppConfirmHost } from "../../../shared/model/appConfirm";
import { useSyncStatus } from "../../sync/model/useSyncStatus";
import { REMOTE_PROVIDERS, type RemoteMachine, type SshSetup } from "../model/protocol";
import { recordRemoteConnection, resetRemoteHealth } from "../model/remoteHealth";

const layout = vi.hoisted(() => ({ width: 960 }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../../../shared/lib/observeResize", () => ({
  observeResize: (_element: Element, listener: (entry: unknown) => void) => {
    listener({ contentRect: { width: layout.width, height: 320 } });
    return () => undefined;
  },
}));
// Connection setup fixtures contain no persisted commands; outbox recovery has
// separate durable-storage coverage.
vi.mock("../model/remoteOutbox", async (original) => ({
  ...(await original<typeof import("../model/remoteOutbox")>()),
  useDurableRemoteOutboxIssues: () => [],
}));
vi.mock("../../sync/model/useSyncStatus", () => ({ useSyncStatus: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
let state: SshSetup;
let machines: RemoteMachine[];
let capabilities: string[] | undefined;
let paired: Record<string, unknown>[];
let routes: MachineRoutes | null;
let stopConfirm: () => void;
const approve = vi.fn(async () => true);
const machine: RemoteMachine = {
  id: "machine",
  name: "Home Mac",
  environmentId: "env",
  endpoint: "ssh://me@home",
  ssh: { target: "me@home", remotePort: 3774 },
};
const local: RemoteMachine = {
  id: "local",
  name: "This computer",
  environmentId: "env-local",
  endpoint: "http://127.0.0.1:3776",
  localHost: true,
};
/** What a Host of this version can do, as far as this page asks. */
const CURRENT_HOST = [
  "workspace.run",
  "git.worktreeCreate",
  "devices.paired",
  "devices.revokeOther",
];
const DAY = 24 * 60 * 60_000;
/** A phone listener that is on, without its address. */
const OPEN = { state: "ready", lanKey: "ab".repeat(32) };

beforeEach(() => {
  layout.width = 960;
  approve.mockResolvedValue(true);
  approve.mockClear();
  stopConfirm = registerAppConfirmHost(approve);
  vi.mocked(useSyncStatus).mockReturnValue({ state: "idle", pendingOps: 0 });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  machines = [];
  capabilities = CURRENT_HOST;
  paired = [];
  routes = null;
  state = { id: "setup", message: "Installing host…", flow: "add", step: "install", done: false };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "remote_machines") return [...machines];
    if (command === "remote_machine_routes") return routes;
    if (command === "remote_machine_route_check") return [];
    if (command === "discover_machine_candidates") return [];
    if (command === "remote_ssh_begin" || command === "remote_ssh_reconnect") return "setup";
    if (command === "remote_machine_update") {
      const edit = args as {
        name: string;
        target: string;
        port: number | null;
        remotePort?: number;
      };
      const saved = {
        ...machine,
        name: edit.name || machine.name,
        endpoint: `ssh://${edit.target}`,
        ssh: { target: edit.target, port: edit.port, remotePort: edit.remotePort ?? 3774 },
      };
      machines = [saved];
      return saved;
    }
    if (command === "remote_ssh_poll") return { ...state };
    if (command === "remote_request") {
      const { method, machineId } = args as { method: string; machineId: string };
      if (method === "devices.paired")
        return {
          devices: [
            { id: `self-${machineId}`, name: "This desktop", isCurrent: true, kind: "desktop" },
            ...paired,
          ],
        };
      if (method === "devices.revokeOther") return { revoked: true };
      if (method === "mobile.access.status") return { enabled: false };
      return {
        environmentId: machines.find((entry) => entry.id === machineId)?.environmentId ?? "env",
        providers: ["codex"],
        capabilities,
      };
    }
    if (command === "remote_disconnect") {
      machines = [];
      return;
    }
    if (command === "remote_ssh_cancel" || command === "remote_ssh_answer") return;
    throw new Error(`Unexpected command ${command}`);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  resetRemoteHealth();
  stopConfirm();
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  // Dialogs render in a portal on document.body, so search the whole document.
  [...document.querySelectorAll("button")].reverse().find((item) => {
    const copy = item.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
    return copy.textContent?.trim() === name;
  })!;
const press = (name: string) => act(async () => button(name).click());
const labelled = <T extends HTMLElement = HTMLButtonElement>(label: string) =>
  container.querySelector<T>(`[aria-label="${label}"]`);
const tabNamed = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (item) => item.textContent === name,
  )!;
const node = (title: string) =>
  [...container.querySelectorAll("[data-node-id]")].find((item) =>
    item.textContent?.includes(title),
  );
const pressNode = (title: string) =>
  act(async () => void node(title)!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const details = (title: string) =>
  container.querySelector(`section[aria-label="Details of ${title}"]`);
const dialog = () => document.querySelector('[role="dialog"]');
const ENTRY = 'input[placeholder="Paste a link or type user@host"]';
const ADDRESS = 'input[placeholder="user@my-mac-mini or an SSH alias"]';

async function fill(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function render() {
  await act(async () => root.render(createElement(ConnectionsSettings)));
}
const connect = () =>
  act(async () =>
    document
      .querySelector(ENTRY)!
      .closest("form")!
      .querySelector<HTMLButtonElement>('button[type="submit"]')!
      .click(),
  );
async function start(address = "me@home") {
  await render();
  await press("Add device");
  await fill(ENTRY, address);
  await connect();
}
async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}
const requested = (method: string) =>
  vi
    .mocked(invoke)
    .mock.calls.some(
      ([command, params]) =>
        command === "remote_request" && (params as { method: string }).method === method,
    );
const invoked = (name: string) =>
  vi.mocked(invoke).mock.calls.some(([command]) => command === name);
/** Every request to this machine fails from now on, as when it went to sleep. */
function silence(machineId: string) {
  const previous = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "remote_request" && (args as { machineId: string }).machineId === machineId)
      throw "Machine is unreachable";
    return previous(command, args);
  });
}
/** Answers one Host method differently; everything else keeps its answer. */
function answer(method: string, reply: (params: Record<string, unknown>) => unknown) {
  const previous = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) =>
    command === "remote_request" && (args as { method: string }).method === method
      ? reply((args as { params: Record<string, unknown> }).params)
      : previous(command, args),
  );
}

it.each(["connections-phone", "connections-sharing", "remote-auto-reconnect"])(
  "opens the Access tab on the row a search for %s leads to",
  async (id) => {
    machines = [local];
    const reveal = (value: string | null) =>
      act(async () =>
        root.render(
          createElement(RevealedSetting.Provider, { value }, createElement(ConnectionsSettings)),
        ),
      );
    await reveal(null);
    expect(tabNamed("Devices").getAttribute("aria-selected")).toBe("true");
    await reveal(id);
    expect(tabNamed("Access").getAttribute("aria-selected")).toBe("true");
    const row = container.querySelector(`[data-setting-id="${id}"]`);
    expect(row).toBeTruthy();
    expect(row?.closest("[hidden]")).toBeNull();
    expect(row?.closest("details")).toBeNull();
  },
);

it("shows a sustained sync failure as one inline message with a retry", async () => {
  machines = [machine];
  vi.mocked(useSyncStatus).mockReturnValue({
    state: "error",
    lastError: "RPC_HOST_UNAVAILABLE: connection closed; reconnect before retrying",
    pendingOps: 2,
  });
  await render();
  expect(container.textContent).not.toContain("Sync is paused");
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  expect(details("Home Mac")?.textContent).toContain("Sync is paused");
  expect(button("Sync now")).toBeTruthy();
});

it("offers a filter only once there are nine devices", async () => {
  const more = Array.from({ length: 7 }, (_, index) => ({
    ...machine,
    id: `extra-${index}`,
    name: `Server ${index}`,
    environmentId: `env-extra-${index}`,
  }));
  machines = [machine, ...more];
  await render();
  expect(labelled("Find a device")).toBeNull();
  act(() => root.unmount());
  root = createRoot(container);
  machines = [
    ...machines,
    { id: "url", name: "Lab", environmentId: "env-url", endpoint: "https://lab.example.com" },
  ];
  await render();
  expect(node("Home Mac")).toBeTruthy();
  await fill('input[aria-label="Find a device"]', "lab.example.com");
  expect(node("Lab")).toBeTruthy();
  expect(node("Home Mac")).toBeUndefined();
});

it("lists the devices instead of drawing them when the page is narrow", async () => {
  machines = [local, machine];
  await render();
  expect(labelled("Map of your devices")).toBeTruthy();
  act(() => root.unmount());
  root = createRoot(container);
  layout.width = 480;
  await render();
  expect(labelled("Map of your devices")).toBeNull();
  await pressNode("Home Mac");
  // The first other computer starts out selected, so pressing it closes its details.
  expect(details("Home Mac")).toBeNull();
  await pressNode("Home Mac");
  expect(details("Home Mac")).toBeTruthy();
});

it("says at a glance that a computer is connected, over what, and that it works at home only", async () => {
  machines = [local, machine];
  routes = {
    routes: [
      { address: "me@home", kind: "lan", source: "saved", enabled: true, onThisNetwork: true },
    ],
    active: "me@home",
    prefer: "saved",
    tailscaleHere: true,
  } as MachineRoutes;
  await render();
  expect(node("Home Mac")?.textContent).toContain("Connected · Home network");
  expect(container.textContent).toContain(
    "Everything is connected, but Home Mac works at home only.",
  );
  expect(details("Home Mac")?.textContent).toContain(
    "Works on your home network only. Turn on Tailscale on Home Mac.",
  );
});

it("stops saying Connected the moment a computer that answered goes quiet", async () => {
  machines = [local, machine];
  await render();
  expect(node("Home Mac")?.textContent).toContain("Connected");
  await act(async () => recordRemoteConnection("env", "Machine is unreachable"));
  expect(node("Home Mac")?.textContent).toMatch(/Connecting|Not answering/);
  expect(node("Home Mac")?.textContent).not.toContain("Connected");
  expect(details("Home Mac")?.textContent).not.toContain("Connected");
  silence(machine.id);
  // In steps, because the page arms its next check after each one it shows.
  for (let step = 0; step < 6; step++) await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(node("Home Mac")?.textContent).toContain("Not answering since");
  expect(button("Try now")).toBeTruthy();
});

it("offers Try now for a host that never answered, and not for one that is only busy", async () => {
  machines = [machine, { ...machine, id: "busy", name: "Build box", environmentId: "env-busy" }];
  answer("environment.describe", () => {
    throw "RPC_WS_OVERLOAD: Host read capacity is busy; retry later.";
  });
  silence(machine.id);
  await render();
  expect(node("Home Mac")?.textContent).toContain("Not answering");
  expect(button("Try now")).toBeTruthy();
  // A busy host (for example while this computer builds) keeps its last status.
  expect(node("Build box")?.textContent).not.toContain("Not answering");
});

it("opens Add device for a Servers request made before Settings mounts", async () => {
  requestMachineAdd();
  await render();
  expect(dialog()?.textContent).toContain("Add device");
  expect(tabNamed("Computer").getAttribute("aria-selected")).toBe("true");
  expect(invoked("remote_ssh_begin")).toBe(false);
});

it("fills a link opened outside the app into Add device and leaves connecting to the owner", async () => {
  requestMachineAdd("bycoda://connect/v1/abc");
  await render();
  const values = [...dialog()!.querySelectorAll("input")].map((input) => input.value);
  expect(values).toContain("bycoda://connect/v1/abc");
  expect(invoked("remote_pair_connect")).toBe(false);
});

it("turns access for my computers off and on with one switch", async () => {
  machines = [local];
  answer("desktop.access.status", () => ({
    enabled: true,
    state: "ready",
    caPin: `sha256/${"A".repeat(43)}=`,
    lan: { address: "192.168.1.10", port: 3778, endpoint: "https://192.168.1.10:3778" },
    tailscale: { address: "100.64.1.2", port: 3778, endpoint: "https://100.64.1.2:3778" },
  }));
  answer("desktop.access.setEnabled", () => ({ enabled: false, state: "disabled" }));
  await render();
  await act(async () => tabNamed("Access").click());
  const toggle = labelled("Allow my computers to connect")!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle.click());
  expect(invoke).toHaveBeenCalledWith(
    "remote_request",
    expect.objectContaining({
      machineId: local.id,
      method: "desktop.access.setEnabled",
      params: { enabled: false },
    }),
  );
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

it("lists the add steps, marks the current one and shows Stopping after Stop", async () => {
  await start("owner@fixture");
  // Progress shows on the page, not in the dialog.
  expect(dialog()).toBeNull();
  await poll();
  const text = container.textContent ?? "";
  expect(text).toContain("Adding");
  for (const step of [
    "Sign in over SSH",
    "Install bycoda",
    "Pair this desktop",
    "Open the connection",
  ])
    expect(text).toContain(step);
  // Only the step in progress explains itself.
  expect(text).toContain("Installs bycoda if it is missing, then starts it.");
  expect(text).not.toContain("Checks the address and your SSH login.");
  expect(button("Add device").getAttribute("aria-disabled")).toBe("true");
  await press("Stop");
  expect(container.textContent).toContain("Stopping…");
  expect(invoke).toHaveBeenCalledWith("remote_ssh_cancel", { jobId: "setup" });
  state = { ...state, done: true, error: "Connection cancelled" };
  await poll();
  // The owner stopped it, so nothing pops up; what was typed waits in the dialog.
  expect(dialog()).toBeNull();
  expect(document.body.textContent).not.toContain("Connection cancelled");
  await press("Add device");
  expect(document.querySelector<HTMLInputElement>(ENTRY)?.value).toBe("owner@fixture");
  expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
});

it("starts SSH setup and shows the new computer once it is paired", async () => {
  await start();
  expect(invoke).toHaveBeenCalledWith("remote_ssh_begin", {
    target: "me@home",
    name: "",
    port: null,
    alternate: null,
  });
  machines = [machine];
  state = { ...state, done: true, machine };
  await poll();
  expect(container.textContent).toContain("Home Mac is connected");
  expect(dialog()).toBeNull();
  expect(details("Home Mac")).toBeTruthy();
  await press("Add device");
  expect(document.querySelector<HTMLInputElement>(ENTRY)?.value).toBe("");
});

it("reopens Add device with the attempted address and the reason when setup fails", async () => {
  state = {
    ...state,
    done: true,
    error: "ssh: connect to host home port 2222: Connection refused",
  };
  await start("me@home:2222");
  await poll();
  expect(document.querySelector<HTMLInputElement>(ENTRY)?.value).toBe("me@home:2222");
  expect(dialog()?.textContent).toContain("home does not accept SSH connections.");
  // The dialog says it, so the page does not repeat it.
  expect(container.textContent).not.toContain("does not accept SSH connections");
  state = { id: "setup", message: "Connecting…", flow: "add", step: "connect", done: false };
  await connect();
  const attempts = vi
    .mocked(invoke)
    .mock.calls.flatMap(([command, plan]) => (command === "remote_ssh_begin" ? [plan] : []));
  const plan = { target: "me@home", name: "", port: 2222, alternate: null };
  expect(attempts).toEqual([plan, plan]);
  await act(async () => root.unmount());
  root = createRoot(container);
  expect(invoke).toHaveBeenCalledWith("remote_ssh_cancel", { jobId: "setup" });
});

it("requires an explicit host trust answer and forwards secrets only to the native prompt", async () => {
  state.prompt = { id: "trust", message: "Host fingerprint: SHA256:example", confirm: true };
  await start();
  await poll();
  expect(invoke).not.toHaveBeenCalledWith("remote_ssh_answer", expect.anything());
  await press("Trust host and continue");
  expect(invoke).toHaveBeenCalledWith("remote_ssh_answer", {
    jobId: "setup",
    promptId: "trust",
    answer: "yes",
  });
  state = { ...state, prompt: { id: "password", message: "Password:", confirm: false } };
  await poll();
  const secret = 'input[aria-label="SSH password or passphrase"]';
  await fill(secret, "secret-for-this-prompt");
  await press("Continue");
  expect(invoke).toHaveBeenCalledWith("remote_ssh_answer", {
    jobId: "setup",
    promptId: "password",
    answer: "secret-for-this-prompt",
  });
  expect(document.querySelector<HTMLInputElement>(secret)!.value).toBe("");
});

/** Makes the next `count` status reads fail with `message`; other commands keep their mock. */
function failPolls(count: number, message: string) {
  const normal = vi.mocked(invoke).getMockImplementation()!;
  let left = count;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "remote_ssh_poll" && left > 0) {
      left -= 1;
      throw new Error(message);
    }
    return normal(command, args);
  });
}

it("keeps an SSH setup alive through transient status failures and finishes normally", async () => {
  await start();
  failPolls(3, "ipc hiccup");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6_000);
  });
  expect(invoke).not.toHaveBeenCalledWith("remote_ssh_cancel", expect.anything());
  expect(document.body.textContent).not.toContain("ipc hiccup");
  machines = [machine];
  state = { ...state, done: true, machine };
  await poll();
  expect(container.textContent).toContain("Home Mac is connected");
  expect(invoke).not.toHaveBeenCalledWith("remote_ssh_cancel", expect.anything());
});

it.each([
  ["stays unreachable", "ipc hiccup", 20_000],
  ["is no longer known", "Connection setup has expired", 400],
])(
  "cancels an SSH setup whose status %s and offers its address again",
  async (_case, reason, wait) => {
    await start();
    failPolls(Infinity, reason);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(wait);
    });
    expect(invoke).toHaveBeenCalledWith("remote_ssh_cancel", { jobId: "setup" });
    expect(document.querySelector<HTMLInputElement>(ENTRY)?.value).toBe("me@home");
    expect(dialog()?.textContent).toContain("bycoda could not be set up on home. Try again.");
  },
);

it("offers an explicit host update for an SSH machine missing workspace methods", async () => {
  machines = [machine];
  capabilities = undefined;
  await render();
  expect(node("Home Mac")?.textContent).toContain("Update needed");
  await press("Update bycoda");
  expect(approve).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Update bycoda on Home Mac?",
      tone: "danger",
      body: expect.anything(),
    }),
  );
  expect(invoke).toHaveBeenCalledWith("remote_ssh_reconnect", {
    machineId: machine.id,
    upgrade: true,
  });
});

it("does not restart an SSH Host when interruption approval is cancelled", async () => {
  machines = [machine];
  capabilities = undefined;
  approve.mockResolvedValue(false);
  await render();
  await press("Update bycoda");
  expect(approve).toHaveBeenCalledOnce();
  expect(invoked("remote_ssh_reconnect")).toBe(false);
});

it("turns a machine off without deleting its connection and keeps Remove available", async () => {
  localStorage.removeItem("bycoda.disabledMachines");
  machines = [machine];
  await render();
  const toggle = () => details("Home Mac")!.querySelector<HTMLElement>('[role="switch"]')!;
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  vi.mocked(invoke).mockClear();
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(node("Home Mac")?.textContent).toContain("Off");
  expect(localStorage.getItem("bycoda.disabledMachines")).toBe('["env"]');
  // Nothing was removed or revoked: the credential, routes and cache stay.
  const commands = vi.mocked(invoke).mock.calls.map(([command]) => command);
  expect(commands.some((command) => /revoke|forget|remove|delete|disconnect/i.test(command))).toBe(
    false,
  );
  expect(button("Remove")).toBeTruthy();
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(localStorage.getItem("bycoda.disabledMachines")).toBe("[]");
  localStorage.removeItem("bycoda.disabledMachines");
});

it("advertises every supported provider when checking a host", async () => {
  machines = [machine];
  await render();
  expect(invoke).toHaveBeenCalledWith("remote_request", {
    machineId: machine.id,
    method: "environment.describe",
    params: { supportedProviders: REMOTE_PROVIDERS },
    expectedEnvironmentId: machine.environmentId,
  });
});

it("keeps a phone that is long unused, and its details, behind one button", async () => {
  machines = [local];
  paired = [
    {
      id: "old-phone",
      name: "Old phone",
      isCurrent: false,
      kind: "phone",
      pairedAt: Date.now() - 60 * DAY,
      lastSeenAt: Date.now() - 30 * DAY,
    },
    {
      id: "phone",
      name: "My phone",
      isCurrent: false,
      kind: "phone",
      pairedAt: Date.now() - 30 * DAY,
      lastSeenAt: Date.now() - 3 * 60 * 60_000,
    },
  ];
  await render();
  expect(node("My phone")?.textContent).toContain("Active 3 hours ago");
  expect(node("Old phone")).toBeUndefined();
  await press("Show 1 not in use");
  expect(node("Old phone")).toBeTruthy();
  await press("Hide what is not in use");
  expect(node("Old phone")).toBeUndefined();
});

it("says what phones miss to work away, and reads it again after a visit to Access", async () => {
  machines = [local, machine];
  routes = {
    prefer: "saved",
    tailscaleHere: true,
    routes: [{ address: "100.64.0.5", kind: "tailscale", source: "saved", enabled: true }],
  };
  paired = [
    { id: "phone", name: "My phone", isCurrent: false, kind: "phone", lastSeenAt: Date.now() },
  ];
  let tailscale: object = { state: "setup-required" };
  answer("mobile.access.status", ({ mode }) => ({
    mode,
    ...(mode === "lan" ? { ...OPEN, endpoint: "http://192.168.1.20:3777" } : tailscale),
  }));
  await render();
  const missing = "phones work at home only. Under Access, choose Use Tailscale too.";
  expect(container.textContent).toContain(missing);
  await pressNode("My phone");
  expect(details("My phone")?.textContent).toContain("Works on your home network only.");

  tailscale = { ...OPEN, endpoint: "http://100.64.0.9:3777" };
  for (const tab of ["Access", "Devices"]) await act(async () => tabNamed(tab).click());
  expect(container.textContent).not.toContain(missing);
  expect(container.textContent).toContain("Everything is connected and works away from home.");
  expect(details("My phone")?.textContent).toContain("Works away from home when the phone has");
});

it("leads from a phone's details to its row under Access", async () => {
  machines = [local];
  paired = [
    { id: "phone", name: "My phone", isCurrent: false, kind: "phone", lastSeenAt: Date.now() },
  ];
  await render();
  await pressNode("My phone");
  expect(details("My phone")?.textContent).toContain("This computer");
  await press("Manage access");
  expect(tabNamed("Access").getAttribute("aria-selected")).toBe("true");
  const row = document.getElementById("setting-device-access-local-phone")!;
  expect(row.textContent).toContain("My phone");
  expect(row.contains(document.activeElement)).toBe(true);
});

it("cleans the old access of every computer from one banner, after asking once", async () => {
  machines = [local, machine];
  paired = [
    {
      id: "new",
      name: "My phone",
      isCurrent: false,
      kind: "phone",
      pairedAt: Date.now() - DAY,
      lastSeenAt: Date.now(),
    },
    {
      id: "old",
      name: "My phone",
      isCurrent: false,
      kind: "phone",
      pairedAt: Date.now() - 9 * DAY,
      lastSeenAt: Date.now() - 5 * DAY,
    },
  ];
  await render();
  const banner = "Phones that paired again left old access behind.";
  expect(container.textContent?.split(banner)).toHaveLength(2);
  await press("Remove old access");
  expect(approve).toHaveBeenCalledOnce();
  const revokedOn = vi
    .mocked(invoke)
    .mock.calls.flatMap(([, params]) =>
      (params as { method?: string } | undefined)?.method === "devices.revokeOther"
        ? [params as { machineId: string; params: { id: string } }]
        : [],
    );
  expect(revokedOn.map((call) => [call.machineId, call.params.id]).sort()).toEqual([
    ["local", "old"],
    ["machine", "old"],
  ]);
  expect(container.textContent).toContain("Old phone access was removed.");
});

it("starts sharing a link from Access in its own dialog", async () => {
  machines = [local];
  await render();
  await act(async () => tabNamed("Access").click());
  await press("Share");
  expect(dialog()?.textContent).toContain("Share a link");
  await press("Cancel");
  expect(dialog()).toBeNull();
});

it("opens machine editing in its own dialog and replaces the remove dialog", async () => {
  machines = [machine];
  await render();
  await press("Remove");
  expect(dialog()).toBeTruthy();
  await act(async () =>
    [...details("Home Mac")!.querySelectorAll("button")]
      .find((item) => item.textContent === "Edit")!
      .click(),
  );
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(dialog()!.querySelector('form[aria-label="Edit Home Mac"]')).toBeTruthy();
});

it("saves the Host port and reconnects without installing the service", async () => {
  machines = [machine];
  await render();
  await press("Edit");
  expect(document.querySelector<HTMLInputElement>('input[name="hostPort"]')!.value).toBe("3774");
  await fill('input[name="hostPort"]', "3776");
  await press("Save and reconnect");
  expect(invoke).toHaveBeenCalledWith("remote_machine_update", {
    machineId: machine.id,
    name: machine.name,
    target: "me@home",
    port: null,
    alternate: null,
    remotePort: 3776,
  });
  expect(invoke).toHaveBeenCalledWith("remote_ssh_reconnect", { machineId: machine.id });
  expect(invoked("remote_ssh_begin")).toBe(false);
  state = { ...state, done: true, machine: machines[0] };
  await poll();
  await press("Edit");
  expect(document.querySelector<HTMLInputElement>('input[name="hostPort"]')!.value).toBe("3776");
});

it("does not save an invalid Host port", async () => {
  machines = [machine];
  await render();
  await press("Edit");
  await fill('input[name="hostPort"]', "0");
  await act(async () =>
    document
      .querySelector('input[name="hostPort"]')!
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(invoked("remote_machine_update")).toBe(false);
  expect(dialog()?.textContent).toContain("The bycoda port must be a number from 1 to 65535.");
});

async function openRemove() {
  machines = [machine];
  await render();
  await press("Remove");
}
const revokeChoice = () =>
  document.querySelector<HTMLInputElement>('[role="dialog"] input[type="radio"][value="revoke"]')!;
const confirmRemove = () =>
  act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-1)!.click(),
  );

it("explains removal and removes the saved connection without stopping or revoking", async () => {
  await openRemove();
  expect(invoked("remote_disconnect")).toBe(false);
  expect(document.body.textContent).toContain("bycoda and its sessions keep running");
  // The credential consequence is the option's own description, visible without a disclosure.
  expect(document.body.textContent).toContain("credential valid on the computer");
  await confirmRemove();
  expect(invoke).toHaveBeenCalledWith("remote_disconnect", { machineId: "machine" });
  expect(requested("devices.revokeSelf")).toBe(false);
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(([, params]) => JSON.stringify(params ?? {}).includes('"stop"')),
  ).toBe(false);
});

it("revokes this desktop's credential before removing the connection", async () => {
  await openRemove();
  await act(async () => revokeChoice().click());
  await confirmRemove();
  const calls = vi
    .mocked(invoke)
    .mock.calls.map(([command, params]) =>
      command === "remote_request" ? (params as { method: string }).method : command,
    );
  expect(calls.indexOf("devices.revokeSelf")).toBeGreaterThanOrEqual(0);
  expect(calls.indexOf("remote_disconnect")).toBeGreaterThan(calls.indexOf("devices.revokeSelf"));
  expect(container.textContent).toContain("access was revoked");
});

it("keeps the connection when the host cannot revoke its credential", async () => {
  answer("devices.revokeSelf", () => {
    throw "Machine is unreachable";
  });
  await openRemove();
  await act(async () => revokeChoice().click());
  await confirmRemove();
  expect(invoked("remote_disconnect")).toBe(false);
  expect(document.body.textContent).toContain(
    "was not removed because access could not be revoked",
  );
});

const refuse = () =>
  act(async () =>
    recordRemoteConnection("env", "Host rejected request [RPC_AUTHORIZATION] (workspace.run)."),
  );
const REFUSED = "Home Mac no longer accepts this computer. Pair again to reconnect.";

it("offers Pair again with the saved address when the machine refuses this desktop", async () => {
  machines = [{ ...machine, ssh: { ...machine.ssh!, port: 2222, alternate: "me@100.64.0.5" } }];
  await render();
  await refuse();
  expect(details("Home Mac")?.textContent).toContain(REFUSED);
  await press("Pair again");
  expect(invoke).toHaveBeenCalledWith(
    "remote_ssh_begin",
    // Another computer that took over the address is refused.
    expect.objectContaining({
      target: "me@home",
      alternate: "me@100.64.0.5",
      port: 2222,
      expectedEnvironmentId: "env",
    }),
  );
});

it("shows a reconnect the machine refused in its details, with Pair again and no banner", async () => {
  machines = [machine];
  await render();
  await act(async () => requestMachineReconnect(machine.id));
  // The progress card names the machine; its live line carries the step.
  expect(container.querySelector('[role="status"]')!.parentElement!.textContent).toContain(
    "Home Mac",
  );
  state = {
    ...state,
    flow: "reconnect",
    step: "open",
    done: true,
    error:
      "Host rejected request [RPC_AUTHORIZATION] (environment.describe). This machine no longer accepts this computer's pairing; pair it again.",
  };
  await poll();
  expect(details("Home Mac")?.textContent).toContain(REFUSED);
  expect(button("Pair again")).toBeTruthy();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("does not offer to revoke access a refusing machine no longer grants", async () => {
  await openRemove();
  await refuse();
  expect(revokeChoice().disabled).toBe(true);
  expect(document.body.textContent).toContain("There is no access left to revoke.");
  await confirmRemove();
  expect(invoke).toHaveBeenCalledWith("remote_disconnect", { machineId: "machine" });
});

it("edits a machine's address, saves it first and reconnects through the interactive setup", async () => {
  machines = [machine];
  await render();
  await press("Edit");
  expect(document.querySelector<HTMLInputElement>(ADDRESS)!.value).toBe("me@home");
  await fill(ADDRESS, "me@10.0.0.9");
  await press("Save and reconnect");
  expect(invoke).toHaveBeenCalledWith("remote_machine_update", {
    machineId: "machine",
    name: "Home Mac",
    target: "me@10.0.0.9",
    port: null,
    remotePort: 3774,
    alternate: null,
  });
  const order = vi.mocked(invoke).mock.calls.map(([command]) => command);
  expect(order.indexOf("remote_ssh_reconnect")).toBeGreaterThan(
    order.indexOf("remote_machine_update"),
  );
  state = { ...state, done: true, error: "Host identity changed" };
  await poll();
  expect(container.textContent).toContain("The new address is saved");
});

it("only renames without reconnecting, and offers the host's name for a raw IP", async () => {
  machines = [
    {
      ...machine,
      name: "Mini.local",
      endpoint: "ssh://me@192.168.1.5",
      ssh: { target: "me@192.168.1.5", remotePort: 3774 },
    },
  ];
  await render();
  await press("Edit");
  await press("Use me@Mini.local instead of the IP");
  expect(document.querySelector<HTMLInputElement>(ADDRESS)!.value).toBe("me@Mini.local");
  await fill(ADDRESS, "me@192.168.1.5");
  await fill('input[placeholder="Optional, e.g. Home Mac mini"]', "Office");
  await press("Save");
  expect(invoked("remote_ssh_reconnect")).toBe(false);
  expect(container.textContent).toContain("was renamed");
});

const openAddresses = () =>
  act(async () => container.querySelector<HTMLElement>("[data-machine-routes] summary")!.click());

it("keeps the other address when saving a new primary address", async () => {
  machines = [{ ...machine, ssh: { ...machine.ssh!, alternate: "me@tailnet" } }];
  await render();
  await openAddresses();
  await act(async () => labelled("Edit SSH address")!.click());
  expect(document.querySelectorAll('[role="dialog"] input')).toHaveLength(1);
  await fill(ADDRESS, "me@new-home");
  await press("Save and reconnect");
  expect(invoke).toHaveBeenCalledWith("remote_machine_update", {
    machineId: "machine",
    name: "Home Mac",
    target: "me@new-home",
    port: null,
    remotePort: 3774,
    alternate: "me@tailnet",
  });
});

it.each([false, true])("changes the backup from the address list (remove: %s)", async (remove) => {
  machines = [remove ? { ...machine, ssh: { ...machine.ssh!, alternate: "me@tailnet" } } : machine];
  await render();
  await openAddresses();
  if (remove) {
    await act(async () => labelled("Edit backup address")!.click());
    await press("Remove backup address");
  } else {
    await press("Add backup address");
    await fill(ADDRESS, "me@backup");
  }
  await press("Save and reconnect");
  expect(invoke).toHaveBeenCalledWith(
    "remote_machine_update",
    expect.objectContaining({
      machineId: machine.id,
      target: "me@home",
      alternate: remove ? null : "me@backup",
    }),
  );
});

it("places Public internet directly after Private to your devices and before the device lists", async () => {
  machines = [local, machine];
  await render();
  await act(async () => tabNamed("Access").click());
  const headings = [...container.querySelectorAll(".settings-section-title")].map((node) =>
    node.textContent?.trim(),
  );
  expect(headings).toEqual([
    "Private to your devices",
    "Public internet",
    "Devices with access",
    "Devices with access to Home Mac",
  ]);
});
