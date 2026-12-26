// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "../../../shared/ui/ToastRegion";
import type { ServerRecord } from "../../connections/public/serverInventory";
import type { SshDeviceSource } from "../model/sshDeviceSources";
import { SshDeviceSourceDialog, SshDeviceSourceRow } from "./SshDeviceSources";

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  connectSaved: vi.fn(),
  remove: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostToolRequest: mock.request,
  hostToolSupports: vi.fn().mockResolvedValue(true),
  SSH_DEVICE_SOURCES_CAPABILITY: "devices.sources.ssh.v1",
}));
vi.mock("../model/sshDeviceSources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/sshDeviceSources")>()),
  connectSavedServer: mock.connectSaved,
  removeSshDeviceSource: mock.remove,
  saveSshDeviceSource: mock.save,
}));

const server = (id: string, overrides: Partial<ServerRecord> = {}): ServerRecord => ({
  id,
  name: `Server ${id}`,
  kind: "ssh",
  metadata: { tags: [], favorite: false },
  sshEndpoint: { host: `${id}.test`, user: "dev", port: 22 },
  ...overrides,
});
const source = (overrides: Partial<SshDeviceSource> = {}): SshDeviceSource => ({
  id: "ssh:0123456789abcdef",
  serverId: "a",
  name: "Build Mac",
  state: "connected",
  platforms: { ios: true, android: false },
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.values(mock).forEach((fn) => fn.mockReset());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (node: ReactElement) => act(async () => root.render(node));
const openMenu = () =>
  act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Actions for Build Mac"]')!
      .click(),
  );
const pick = (label: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent === label)!
      .click(),
  );

it("shows the badge, address, state and platform icons of a connected source", async () => {
  await render(
    createElement(SshDeviceSourceRow, {
      source: source(),
      server: server("a"),
      onChanged: vi.fn(),
    }),
  );
  expect(container.textContent).toContain("Build Mac");
  expect(container.querySelector(`[aria-label="SSH devices"]`)).not.toBeNull();
  expect(container.textContent).toContain("dev@a.test");
  expect(container.textContent).toContain("Connected");
  expect(container.querySelector('[aria-label="iOS Simulator available"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Android Emulator unavailable"]')).not.toBeNull();
});

it("maps a Host error code to clear copy and hides platform icons", async () => {
  await render(
    createElement(SshDeviceSourceRow, {
      source: source({
        state: "error",
        platforms: undefined,
        error: { code: "DEVICE_SSH_HOST_KEY", message: "Host key verification failed." },
      }),
      server: server("a"),
      onChanged: vi.fn(),
    }),
  );
  expect(container.textContent).toContain(
    "Unknown or changed host key. Connect once from Servers and verify it.",
  );
  expect(container.textContent).not.toContain("Host key verification failed.");
  expect(container.querySelector('[aria-label="iOS Simulator available"]')).toBeNull();
});

it("shows the local reason a saved server could not be sent instead of the Host state", async () => {
  await render(
    createElement(SshDeviceSourceRow, {
      source: source({ state: "needsDesktop" }),
      server: server("a"),
      problem: "HTTP proxy routes are not supported for devices.",
      onChanged: vi.fn(),
    }),
  );
  expect(container.textContent).toContain("HTTP proxy routes are not supported for devices.");
  expect(container.textContent).not.toContain("Waiting for this computer");
});

it("offers Test connection, Reconnect and Remove in the row menu", async () => {
  await render(
    createElement(SshDeviceSourceRow, {
      source: source(),
      server: server("a"),
      onChanged: vi.fn(),
    }),
  );
  await openMenu();
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
  ).toEqual(["Test connection", "Reconnect", "Remove"]);
});

it("tests the connection through the local Host with the source target, then refreshes", async () => {
  mock.request.mockResolvedValue({ running: true });
  const onChanged = vi.fn();
  await render(
    createElement(SshDeviceSourceRow, { source: source(), server: server("a"), onChanged }),
  );
  await openMenu();
  await pick("Test connection");
  expect(mock.request).toHaveBeenCalledWith(
    "",
    "device.host",
    "devices.status",
    {},
    {
      kind: "deviceSource",
      sourceId: "ssh:0123456789abcdef",
    },
  );
  expect(onChanged).toHaveBeenCalled();
});

it("reconnects by sending the saved server again and surfaces a local refusal", async () => {
  mock.connectSaved.mockResolvedValue({
    problem: "PowerShell servers are not supported for devices.",
  });
  const onChanged = vi.fn();
  await render(
    createElement(SshDeviceSourceRow, { source: source(), server: server("a"), onChanged }),
  );
  await openMenu();
  await pick("Reconnect");
  expect(mock.connectSaved).toHaveBeenCalledWith(source(), [server("a")]);
  expect(onChanged).toHaveBeenCalled();
});

it("removes the source on the Host", async () => {
  mock.remove.mockResolvedValue(undefined);
  const onChanged = vi.fn();
  await render(
    createElement(SshDeviceSourceRow, { source: source(), server: server("a"), onChanged }),
  );
  await openMenu();
  await pick("Remove");
  expect(mock.remove).toHaveBeenCalledWith("ssh:0123456789abcdef");
  expect(onChanged).toHaveBeenCalled();
});

const dialog = (props: Partial<Parameters<typeof SshDeviceSourceDialog>[0]> = {}) =>
  createElement(SshDeviceSourceDialog, {
    servers: [
      server("a"),
      server("b", {
        sshEndpoint: { host: "b.test", port: 22, httpProxy: { host: "p.test", port: 8 } },
      }),
      server("c", { kind: "host" }),
      server("d"),
    ],
    taken: new Set(["d"]),
    full: false,
    onAdded: vi.fn(),
    onClose: vi.fn(),
    ...props,
  });
const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')];

it("lists saved SSH servers not yet added, with unsupported routes disabled and explained", async () => {
  await render(dialog());
  expect(document.body.textContent).toContain("SSH server without bycoda");
  expect(radios()).toHaveLength(2);
  expect(radios().map((radio) => radio.disabled)).toEqual([false, true]);
  expect(document.body.textContent).toContain("HTTP proxy routes are not supported for devices.");
  expect(document.body.textContent).not.toContain("Server c");
  expect(document.body.textContent).not.toContain("Server d");
});

it("saves the chosen server by its ID and name", async () => {
  mock.save.mockResolvedValue(source());
  const onAdded = vi.fn();
  const onClose = vi.fn();
  await render(dialog({ onAdded, onClose }));
  await act(async () => radios()[0]!.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Add source")!
      .click(),
  );
  expect(mock.save).toHaveBeenCalledWith("a", "Server a");
  expect(onAdded).toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});

it("keeps the dialog open and shows the Host's refusal when saving fails", async () => {
  mock.save.mockRejectedValue(new Error("Too many sources"));
  const onClose = vi.fn();
  await render(dialog({ onClose }));
  await act(async () => radios()[0]!.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Add source")!
      .click(),
  );
  expect(document.body.textContent).toContain("Could not add this source.");
  expect(onClose).not.toHaveBeenCalled();
});

it("says so when no saved server is left to add", async () => {
  await render(dialog({ servers: [], taken: new Set() }));
  expect(document.body.textContent).toContain("No saved SSH server is left to add.");
});

it("names a failed removal as a removal, not a connection", async () => {
  mock.remove.mockRejectedValue(new Error("Host refused"));
  const show = vi.spyOn(toast, "show");
  await render(
    createElement(SshDeviceSourceRow, {
      source: source(),
      server: server("a"),
      onChanged: vi.fn(),
    }),
  );
  await openMenu();
  await pick("Remove");
  expect(show).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Could not remove this source." }),
  );
  show.mockRestore();
});
