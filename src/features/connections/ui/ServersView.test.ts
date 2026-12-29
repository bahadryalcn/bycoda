// @vitest-environment happy-dom
import { LOADING_DELAY_MS } from "../../../shared/hooks/useDelayedVisible";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ServersView } from "./ServersView";
import { ServerItem } from "./ServerItem";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import {
  disconnectMachine,
  requestMachineEdit,
  requestMachineReconnect,
  remoteRequest,
} from "../model/connections";
import { requestMachineAdd } from "../model/machineAdd";
import type { RemoteMachine } from "../model/protocol";
import {
  removeSshConnection,
  saveSshConnection,
  updateServerMetadata,
  type ServerRecord,
} from "../model/serverInventory";
import { applyRemoteConnection, resetRemoteHealth } from "../model/remoteHealth";
import { recordFeatureHealth } from "../model/remoteLifecycle";
import { reconnectRemoteMachine } from "../model/remoteReconnect";
import { resetServersLayoutForTests } from "./serversLayout";

vi.mock("./ServersConnectionTools", () => ({ ServersConnectionTools: () => null }));

const fixture = vi.hoisted(() => ({
  machines: [] as RemoteMachine[],
  extraServers: [] as ServerRecord[],
  loaded: true,
  loading: false,
  error: undefined as string | undefined,
  refresh: vi.fn(),
}));
const terminalActions = vi.hoisted(() => ({
  open: undefined as ReturnType<typeof vi.fn> | undefined,
}));
vi.mock("./ServersTerminalWorkspace", () => ({
  useServerInventoryVisible: () => true,
  useOpenServerTerminal: () => terminalActions.open,
  useOpenQuickServerTerminal: () => undefined,
}));
vi.mock("../model/connections", () => ({
  useRemoteMachines: () => fixture,
  useRemoteMachineOnline: () => undefined,
  requestMachineEdit: vi.fn(),
  requestMachineReconnect: vi.fn(),
  disconnectMachine: vi.fn(),
  knownRemoteMachine: (environmentId: string) =>
    fixture.machines.find((machine) => machine.environmentId === environmentId),
  remoteMachineFor: async (environmentId: string) =>
    fixture.machines.find((machine) => machine.environmentId === environmentId),
  remoteRequest: vi.fn(),
  recordRemoteCapabilities: vi.fn(),
}));
vi.mock("../model/serverInventory", () => ({
  useServerInventory: () => ({
    ...fixture,
    servers: [
      ...fixture.machines.map((machine) => ({
        id: machine.id,
        name: machine.name,
        kind: "host",
        machine,
        metadata: { tags: [], favorite: false },
      })),
      ...fixture.extraServers,
    ],
  }),
  saveSshConnection: vi.fn(),
  removeSshConnection: vi.fn(),
  updateServerMetadata: vi.fn(),
}));
vi.mock("../model/machineAdd", () => ({ requestMachineAdd: vi.fn() }));
vi.mock("../../../app/shell/ToolNavigation", () => ({
  ToolHeader: ({ children }: { children: unknown }) => children,
}));
vi.mock("../../../app/shell/TitleBar", () => ({ OverlayNav: () => null }));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));

let container: HTMLDivElement;
let root: Root;
const machine: RemoteMachine = {
  id: "mac",
  name: "Home Mac",
  environmentId: "mac-env",
  endpoint: "ssh://me@home",
  ssh: { target: "me@home", remotePort: 3774, port: 2222 },
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  resetRetainedState();
  resetServersLayoutForTests();
  resetRemoteHealth();
  vi.mocked(remoteRequest).mockResolvedValue({});
  terminalActions.open = undefined;
  fixture.extraServers = [];
  Object.assign(fixture, { machines: [machine], loaded: true, loading: false, error: undefined });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const render = async () => {
  await act(async () => root.render(createElement(ServersView)));
};
const click = async (label: string) => {
  const button = [...document.body.querySelectorAll("button")].find(
    (entry) => entry.textContent?.includes(label) || entry.getAttribute("aria-label") === label,
  )!;
  expect(button).toBeTruthy();
  await act(async () => button.click());
};
const search = async (value: string) => {
  const input = document.body.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("keeps filtered-out selection explicit and confirms the exact mixed deletion scope", async () => {
  fixture.extraServers = [
    { id: "ssh-b", name: "Build SSH", kind: "ssh", metadata: { tags: [], favorite: false } },
  ];
  await render();
  await click("Actions for Home Mac");
  await act(async () => menuItem("Select")!.click());
  await act(async () =>
    document.body.querySelector<HTMLInputElement>('[aria-label="Select visible servers"]')!.click(),
  );
  expect(document.body.querySelector('[aria-label="Server details"]')).toBeNull();
  await search("Build SSH");
  expect(document.body.textContent).toContain("2 selected");
  expect(document.body.textContent).toContain("1 hidden");
  await click("Delete selected");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Home Mac");
  expect(dialog.textContent).toContain("Build SSH");
  expect(removeSshConnection).not.toHaveBeenCalled();
  await act(async () =>
    [...dialog.querySelectorAll("button")]
      .find((button) => button.textContent === "Cancel")!
      .click(),
  );
  expect(disconnectMachine).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("2 selected");
});

it("removes successful bulk members once and retries only failures without double submission", async () => {
  fixture.extraServers = [
    { id: "ssh-b", name: "Build SSH", kind: "ssh", metadata: { tags: [], favorite: false } },
  ];
  let release!: () => void;
  vi.mocked(disconnectMachine).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  vi.mocked(removeSshConnection).mockRejectedValueOnce(new Error("Locked record"));
  await render();
  await click("Actions for Home Mac");
  await act(async () => menuItem("Select")!.click());
  await act(async () =>
    document.body.querySelector<HTMLInputElement>('[aria-label="Select visible servers"]')!.click(),
  );
  await click("Delete selected");
  const confirm = () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (button) => button.textContent === "Delete selected",
    )!;
  await act(async () => {
    confirm().click();
    confirm().click();
  });
  expect(disconnectMachine).toHaveBeenCalledTimes(1);
  await act(async () => release());
  expect(document.body.textContent).toContain("1 selected");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Locked record");
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("Home Mac");
  await act(async () => confirm().click());
  expect(disconnectMachine).toHaveBeenCalledTimes(1);
  expect(removeSshConnection).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("opens Termius migration from the Add menu", async () => {
  await render();
  await click("Add");
  const action = document.querySelector<HTMLButtonElement>(
    '[role="menuitem"][aria-label="Import from Termius"]',
  );
  expect(action).toBeTruthy();
  await act(async () => action!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Other location");
});

it("shows real recovery progress and keeps degraded features visible after Host recovery", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(remoteRequest).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await click("Home Mac");
  let recovery!: Promise<unknown>;
  await act(async () => {
    recovery = reconnectRemoteMachine(machine.environmentId);
  });
  expect(document.body.querySelector("[data-server-row]")?.textContent).toContain("Reconnecting");
  expect(
    document.body.querySelector('button[aria-label="Reconnect"]')?.getAttribute("aria-busy"),
  ).toBe("true");
  expect(document.body.querySelector('button[aria-label="Stop reconnecting"]')).toBeTruthy();
  await act(async () => {
    recordFeatureHealth(machine.environmentId, "files", false);
    finish({});
    await recovery;
  });
  expect(document.body.querySelector("[data-server-row]")?.textContent).toContain(
    "Refresh pending",
  );
  expect(document.body.querySelector('[aria-label="Server details"]')?.textContent).toContain(
    "Unavailable",
  );
  await act(async () => recordFeatureHealth(machine.environmentId, "files", true));
  expect(document.body.querySelector("[data-server-row]")?.textContent).toContain("Connected");
});

it("prevents double-click connection when the target cannot connect", async () => {
  const onConnect = vi.fn();
  await act(async () =>
    root.render(
      createElement(ServerItem, {
        server: {
          id: "offline",
          name: "Offline server",
          kind: "ssh",
          metadata: { tags: [], favorite: false },
        },
        address: "user@long-address.example.test:2222",
        layout: "cards",
        selected: true,
        canConnect: false,
        onSelect: vi.fn(),
        onConnect,
        onMenu: vi.fn(),
        onFavorite: vi.fn(),
        onOrganize: vi.fn(),
      }),
    ),
  );
  const row = document.body.querySelector<HTMLButtonElement>("[data-server-row]")!;
  await act(async () =>
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0, detail: 2 })),
  );
  expect(onConnect).not.toHaveBeenCalled();
  const address = [...row.querySelectorAll("span")].find(
    (element) =>
      element.getAttribute("data-size") === "caption" &&
      element.textContent?.endsWith("user@long-address.example.test:2222"),
  );
  expect(address?.className).toContain("whitespace-normal");
});

it("selects on a single click and opens the canonical SSH record once on double click", async () => {
  terminalActions.open = vi.fn().mockResolvedValue("accepted");
  await render();
  const row = document.body.querySelector<HTMLButtonElement>("[data-server-row]")!;
  await act(async () => row.click());
  expect(terminalActions.open).not.toHaveBeenCalled();
  expect(document.body.querySelector('[aria-label="Server details"]')).toBeTruthy();
  await act(async () =>
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0, detail: 2 })),
  );
  expect(terminalActions.open).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: "mac", machine }),
  );
});

it("selects immediately while keeping the row uncovered until pointer inspection settles", async () => {
  terminalActions.open = vi.fn().mockResolvedValue("accepted");
  await render();
  vi.useFakeTimers();
  try {
    const row = document.body.querySelector<HTMLButtonElement>("[data-server-row]")!;
    await act(async () => row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[aria-label="Server details"]')).toBeNull();
    await act(async () => vi.advanceTimersByTime(240));
    expect(document.querySelector('[aria-label="Server details"]')).toBeTruthy();
    expect(terminalActions.open).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("cancels pending pointer inspection when a double-click connects", async () => {
  terminalActions.open = vi.fn().mockResolvedValue("accepted");
  await render();
  vi.useFakeTimers();
  try {
    const row = document.body.querySelector<HTMLButtonElement>("[data-server-row]")!;
    await act(async () => row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
    await act(async () =>
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0, detail: 2 })),
    );
    expect(terminalActions.open).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTime(240));
    expect(terminalActions.open).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("connects with Enter without repeating the connection and closes details back to the row", async () => {
  terminalActions.open = vi.fn().mockResolvedValue("accepted");
  await render();
  const row = document.body.querySelector<HTMLButtonElement>("[data-server-row]")!;
  await act(async () => {
    row.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    row.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true }),
    );
  });
  expect(terminalActions.open).toHaveBeenCalledOnce();
  await click("Close server details");
  expect(document.body.querySelector('[aria-label="Server details"]')).toBeNull();
  expect(document.activeElement).toBe(row);
});

it("does not launch SSH for a Host record with no SSH endpoint", async () => {
  terminalActions.open = vi.fn().mockResolvedValue("accepted");
  fixture.machines = [{ ...machine, ssh: undefined, endpoint: "http://127.0.0.1:3776" }];
  await render();
  const row = document.body.querySelector<HTMLButtonElement>("[data-server-row]")!;
  await act(async () =>
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0, detail: 2 })),
  );
  expect(terminalActions.open).not.toHaveBeenCalled();
  expect(row.hasAttribute("aria-keyshortcuts")).toBe(false);
});

it("selects canonical machines and delegates add, edit and reconnect to existing flows", async () => {
  await render();
  await click("Home Mac");
  const details = document.body.querySelector('[aria-label="Server details"]')!;
  expect(details.textContent).toContain("2222");
  expect(details.textContent).toContain("3774");
  await click("Server actions");
  await act(async () => menuItem("Edit computer")!.click());
  expect(requestMachineEdit).toHaveBeenCalledWith("mac");
  await click("Reconnect");
  expect(remoteRequest).toHaveBeenCalledWith("mac", "environment.describe", {}, true);
  expect(requestMachineReconnect).not.toHaveBeenCalled();
  await click("Add");
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="Add a computer"]')!
      .click(),
  );
  expect(requestMachineAdd).toHaveBeenCalledOnce();
});

it("filters names and addresses and distinguishes no matches from an empty inventory", async () => {
  await render();
  await search("ME@HOME");
  expect(document.body.querySelectorAll("[data-server-row]")).toHaveLength(1);
  await search("absent");
  expect(document.body.textContent).toContain("No matching servers");
  expect(document.body.textContent).not.toContain("No servers yet.");
  // A search with no match offers a reset, not creation.
  expect(document.body.querySelector('[data-kind="filtered"]')).toBeTruthy();
  await click("Reset filters");
  expect(document.body.querySelectorAll("[data-server-row]")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("No matching servers");
  fixture.machines = [];
  await render();
  expect(document.body.textContent).toContain("No servers yet.");
  // Nothing to narrow: no search, filters or layout switch, only the way to add one.
  expect(document.body.querySelector('[aria-label="Search servers"]')).toBeNull();
  expect(document.body.querySelector('[aria-label="Server filters"]')).toBeNull();
});

it("keeps the last list and selection visible when refresh fails and allows retry", async () => {
  await render();
  await click("Home Mac");
  fixture.error = "database unavailable";
  await render();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
    "Showing last loaded data",
  );
  expect(document.body.querySelectorAll("[data-server-row]")).toHaveLength(1);
  expect(document.body.querySelector('[aria-label="Server details"]')).toBeTruthy();
  await click("Retry");
  expect(fixture.refresh).toHaveBeenCalledOnce();
});

it("keeps paired Hosts and healthy SSH usable while blocking launch for a broken inherited group", async () => {
  terminalActions.open = vi.fn().mockResolvedValue("accepted");
  const healthy: ServerRecord = {
    id: "ssh:healthy",
    name: "Healthy SSH",
    kind: "ssh",
    sshEndpoint: { host: "healthy.invalid", port: 22, user: "alice" },
    effectiveSshEndpoint: { host: "healthy.invalid", port: 22, user: "alice" },
    metadata: { tags: [], favorite: false },
  };
  const broken: ServerRecord = {
    id: "ssh:broken",
    name: "Broken Group SSH",
    kind: "ssh",
    sshEndpoint: { host: "broken.invalid", port: 22 },
    configurationError: "Selected SSH group no longer exists; review inheritance before connecting",
    metadata: {
      tags: [],
      favorite: false,
      sshInheritance: { groupId: "missing-group", fields: ["user"], environment: false },
    },
  };
  fixture.extraServers = [healthy, broken];
  await render();
  const rows = [...document.body.querySelectorAll<HTMLButtonElement>("[data-server-row]")];
  expect(rows).toHaveLength(3);
  const brokenRow = rows.find((row) => row.dataset.serverRow === broken.id)!;
  const healthyRow = rows.find((row) => row.dataset.serverRow === healthy.id)!;
  expect(brokenRow.textContent).toContain("Needs attention");

  // Double-clicking or pressing Enter on the broken row must not launch a terminal.
  await act(async () => {
    brokenRow.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0 }));
    brokenRow.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(terminalActions.open).not.toHaveBeenCalled();

  // Healthy SSH remains launchable.
  await act(async () => {
    healthyRow.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0 }));
  });
  expect(terminalActions.open).toHaveBeenCalledExactlyOnceWith(healthy);
});

it("separates initial loading and load failure from an empty successful inventory", async () => {
  Object.assign(fixture, { machines: [], loaded: false, loading: true });
  await render();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, LOADING_DELAY_MS + 50));
  });
  expect(document.body.querySelector('[role="status"]')?.getAttribute("aria-label")).toContain(
    "Loading servers",
  );
  expect(document.body.textContent).not.toContain("No servers yet.");
  Object.assign(fixture, { loading: false, error: "unavailable" });
  await render();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn’t load servers",
  );
  expect(document.body.textContent).not.toContain("No servers yet.");
});

it("restores search, selection and scroll after navigating away and returning", async () => {
  await render();
  await search("Home");
  await click("Home Mac");
  const scroller = document.body.querySelector(".overflow-y-auto")!;
  scroller.scrollTop = 90;
  await act(async () => scroller.dispatchEvent(new Event("scroll", { bubbles: true })));
  await act(async () => root.render(null));
  await render();
  expect(document.body.querySelector("input")?.value).toBe("Home");
  expect(
    document.body.querySelector('[data-server-row][aria-pressed="true"]')?.textContent,
  ).toContain("Home Mac");
  expect(document.body.querySelector(".overflow-y-auto")?.scrollTop).toBe(90);
});

it("narrows with group shortcuts while preserving the search", async () => {
  fixture.extraServers = [
    { ...sshServer, metadata: { ...sshServer.metadata, group: "Production" } },
    {
      ...sshServer,
      id: "ssh:staging",
      name: "Staging SSH",
      metadata: { ...sshServer.metadata, group: "Staging" },
    },
  ];
  await render();
  await search("SSH");
  const groups = document.querySelector('[role="group"][aria-label="Groups"]')!;
  const production = [...groups.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Production"),
  )!;
  await act(async () => production.click());
  expect(document.querySelectorAll("[data-server-row]")).toHaveLength(1);
  expect(document.querySelector("input")?.value).toBe("SSH");
  await act(async () => production.click());
  expect(document.querySelectorAll("[data-server-row]")).toHaveLength(2);
  expect(document.querySelector("input")?.value).toBe("SSH");
});

it("does not expose credentials from a URL endpoint", async () => {
  fixture.machines = [
    {
      id: "url",
      name: "URL host",
      environmentId: "url-env",
      endpoint: "https://owner:private@example.test:3774/rpc?token=secret",
    },
  ];
  await render();
  await click("URL host");
  expect(document.body.textContent).toContain("https://example.test:3774");
  expect(document.body.textContent).not.toContain("private");
  expect(document.body.textContent).not.toContain("secret");
});

it("updates the machine's status from shared host health without losing inventory", async () => {
  applyRemoteConnection(machine.environmentId, { type: "ok", at: 1 });
  await render();
  expect(document.body.querySelector("li")?.textContent).toContain("Connected");
  await act(async () =>
    applyRemoteConnection(machine.environmentId, {
      type: "failure",
      error: "Machine is unreachable",
      at: 2,
    }),
  );
  expect(document.body.querySelector("li")?.textContent).toContain("Unreachable");
  expect(document.body.querySelector("li")?.textContent).toContain("Home Mac");
  expect(document.body.querySelector("li")?.textContent).not.toContain(
    "The machine did not answer",
  );
  await click("Home Mac");
  const panel = document.body.querySelector('[aria-label="Server details"]')!;
  // The reason sits behind Details instead of filling the panel.
  expect(panel.textContent).not.toContain("The machine did not answer");
  await act(async () =>
    [...panel.querySelectorAll("button")]
      .find((button) => button.textContent === "Details")!
      .click(),
  );
  expect(document.body.textContent).toContain("The machine did not answer");
  expect(document.body.querySelector('[data-server-row][aria-pressed="true"]')).toBeTruthy();
});

const sshServer: ServerRecord = {
  id: "ssh-stable",
  name: "Personal SSH",
  kind: "ssh",
  sshEndpoint: { host: "remote.example", user: "alice", port: 2200 },
  metadata: { group: "Personal", tags: ["linux"], favorite: true },
};
it("lists SSH-only endpoints without calling host health or offering host installation", async () => {
  fixture.extraServers = [sshServer];
  await render();
  await search("linux");
  expect(document.body.querySelectorAll("[data-server-row]")).toHaveLength(1);
  await click("Personal SSH");
  const details = document.body.querySelector('[aria-label="Server details"]')!;
  expect(details.textContent).toContain("alice@remote.example");
  expect(details.textContent).toContain("2200");
  expect(details.textContent).not.toContain("bycoda service port");
  expect(details.textContent).not.toContain("Reconnect");
  expect(requestMachineReconnect).not.toHaveBeenCalled();
});

it("edits an SSH-only endpoint with stable canonical ID and no password field", async () => {
  fixture.extraServers = [sshServer];
  vi.mocked(saveSshConnection).mockResolvedValue(sshServer);
  await render();
  await click("Personal SSH");
  await click("Server actions");
  await act(async () => menuItem("Edit SSH server")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).toBeTruthy();
  expect(dialog.querySelectorAll('input[type="password"]')).toHaveLength(0);
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(saveSshConnection).toHaveBeenCalledWith({
    id: "ssh-stable",
    name: "Personal SSH",
    endpoint: {
      host: "remote.example",
      user: "alice",
      port: 2200,
      identityFile: undefined,
      jumpHost: undefined,
    },
  });
});

it("creates and assigns a new group in one step from the row, sending only the group", async () => {
  fixture.extraServers = [{ ...sshServer, metadata: { ...sshServer.metadata, lastUsedAt: 123 } }];
  await render();
  await openOrganizer("ssh-stable", "group");
  const picker = document.querySelector('[role="dialog"][aria-label="Move to group"]')!;
  expect(picker.textContent).toContain("Not in a group");
  expect(picker.textContent).toContain("Personal");
  const input = picker.querySelector("input")!;
  await type(input, "Work");
  // The typed name narrows the list and offers to create it; Enter assigns it at once.
  expect(picker.textContent).not.toContain("Not in a group");
  expect(picker.querySelector('[aria-label="New group: Work"]')).toBeTruthy();
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  // Only the group is sent; last-use, forwards and untouched fields stay native-owned.
  expect(updateServerMetadata).toHaveBeenCalledExactlyOnceWith("ssh-stable", { group: "Work" });
  expect(document.querySelector('[aria-label="Move to group"][role="dialog"]')).toBeNull();
});

it("explicitly clears a saved group instead of omitting the patch field", async () => {
  fixture.extraServers = [sshServer];
  await render();
  await click("Personal SSH");
  const details = document.body.querySelector('[aria-label="Server details"]')!;
  const trigger = details.querySelector<HTMLButtonElement>(
    '[data-server-organize-trigger="group"]',
  )!;
  expect(trigger.textContent).toContain("Personal");
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-server-group-option=""]')!.click(),
  );
  expect(updateServerMetadata).toHaveBeenCalledWith("ssh-stable", { group: "" });
});

it("toggles existing tags and adds a typed tag from the one-click tag picker", async () => {
  fixture.extraServers = [
    sshServer,
    {
      ...sshServer,
      id: "ssh:web",
      name: "Web SSH",
      metadata: { tags: ["prod", "web"], favorite: false },
    },
  ];
  await render();
  await openOrganizer("ssh:web", "tags");
  const picker = document.querySelector('[role="dialog"][aria-label="Tags"]')!;
  const chip = (tag: string) =>
    picker.querySelector<HTMLButtonElement>(`[data-server-tag-option="${tag}"]`)!;
  // Every tag in the inventory is offered, with this server's own tags pressed.
  expect(chip("linux").getAttribute("aria-pressed")).toBe("false");
  expect(chip("prod").getAttribute("aria-pressed")).toBe("true");
  await act(async () => chip("linux").click());
  expect(updateServerMetadata).toHaveBeenLastCalledWith("ssh:web", {
    tags: ["prod", "web", "linux"],
  });
  await act(async () => chip("prod").click());
  expect(updateServerMetadata).toHaveBeenLastCalledWith("ssh:web", { tags: ["web", "linux"] });
  const input = picker.querySelector("input")!;
  await type(input, " edge ");
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(updateServerMetadata).toHaveBeenLastCalledWith("ssh:web", {
    tags: ["web", "linux", "edge"],
  });
  expect(input.value).toBe("");
  // The picker stays open for the next tag.
  expect(chip("edge").getAttribute("aria-pressed")).toBe("true");
});

it("stars and unstars a server in one click from the row and the details header", async () => {
  fixture.extraServers = [sshServer];
  await render();
  const star = (id: string) =>
    [...document.querySelectorAll("li")]
      .find((item) => item.querySelector(`[data-server-row="${id}"]`))!
      .querySelector<HTMLButtonElement>("[data-server-favorite]")!;
  expect(star("mac").getAttribute("aria-pressed")).toBe("false");
  expect(star("ssh-stable").getAttribute("aria-pressed")).toBe("true");
  await act(async () => star("mac").click());
  expect(updateServerMetadata).toHaveBeenLastCalledWith("mac", { favorite: true });
  // The star never selects the row or opens a menu.
  expect(document.body.querySelector('[aria-label="Server details"]')).toBeNull();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await click("Personal SSH");
  await click("Remove from favorites");
  expect(updateServerMetadata).toHaveBeenLastCalledWith("ssh-stable", { favorite: false });
});

it("filters favorites with one pill without clearing the hidden selection", async () => {
  fixture.extraServers = [sshServer];
  await render();
  await click("Home Mac");
  const filters = document.querySelector('[role="toolbar"][aria-label="Server filters"]')!;
  const pill = (label: string) =>
    [...filters.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.startsWith(label),
    )!;
  await act(async () => pill("Favorites").click());
  expect(pill("Favorites").getAttribute("aria-pressed")).toBe("true");
  expect(pill("All").getAttribute("aria-pressed")).toBe("false");
  expect(document.body.querySelectorAll("[data-server-row]")).toHaveLength(1);
  expect(document.body.querySelector("li")?.textContent).toContain("Personal SSH");
  expect(document.body.querySelector('[aria-label="Server details"]')?.textContent).toContain(
    "Home Mac",
  );
  // Tags are one click too, and combine with the favorites filter.
  const linux = filters.querySelector<HTMLButtonElement>('[aria-label="Tags"] button')!;
  expect(linux.textContent).toContain("linux");
  await act(async () => linux.click());
  expect(document.body.querySelectorAll("[data-server-row]")).toHaveLength(1);
  await act(async () => pill("All").click());
  expect(document.body.querySelectorAll("[data-server-row]")).toHaveLength(2);
  expect(linux.getAttribute("aria-pressed")).toBe("false");
  expect(
    document.body.querySelector('[data-server-row][aria-pressed="true"]')?.textContent,
  ).toContain("Home Mac");
});

it("keeps sorting separate from filtering", async () => {
  fixture.extraServers = [sshServer];
  await render();
  const recent = document.querySelector<HTMLButtonElement>('[aria-label="Recently used first"]')!;
  await act(async () => recent.click());
  expect(recent.getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelectorAll("[data-server-row]")).toHaveLength(2);
  const favorites = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button'),
  ].find((button) => button.textContent?.startsWith("Favorites"))!;
  await act(async () => favorites.click());
  expect(document.querySelectorAll("[data-server-row]")).toHaveLength(1);
  expect(recent.getAttribute("aria-pressed")).toBe("true");
  // The applied filters are the pressed pills; no standing summary bar repeats them.
  expect(document.querySelector(".servers-selection-bar")).toBeNull();
});

it("searches and displays the effective SSH destination while preserving the editable base", async () => {
  const server: ServerRecord = {
    id: "inherited-destination",
    name: "Inherited destination",
    kind: "ssh",
    sshEndpoint: { host: "target.invalid", user: "local-user", port: 22 },
    effectiveSshEndpoint: { host: "target.invalid", user: "group-user", port: 2200 },
    metadata: { tags: [], favorite: false },
  };
  fixture.extraServers = [server];
  terminalActions.open = vi.fn().mockResolvedValue("accepted");
  await render();
  await search("group-user");
  expect(document.body.querySelectorAll("[data-server-row]")).toHaveLength(1);
  await click("Inherited destination");
  const details = document.body.querySelector('[aria-label="Server details"]')!;
  expect(details.textContent).toContain("group-user@target.invalid");
  expect(details.textContent).toContain("2200");
  expect(server.sshEndpoint).toEqual({ host: "target.invalid", user: "local-user", port: 22 });
  expect(terminalActions.open).not.toHaveBeenCalled();
});

const rowFor = (id: string) =>
  document.body.querySelector<HTMLButtonElement>(`[data-server-row="${id}"]`)!;
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes(label),
  );
const type = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const openOrganizer = async (id: string, kind: "group" | "tags") => {
  const item = [...document.querySelectorAll("li")].find((entry) =>
    entry.querySelector(`[data-server-row="${id}"]`),
  )!;
  await act(async () =>
    item.querySelector<HTMLButtonElement>(`[data-server-organize-trigger="${kind}"]`)!.click(),
  );
};
const openRowMenu = async (id: string) => {
  await act(async () =>
    rowFor(id).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }),
    ),
  );
  expect(menuItem("Show details")).toBeTruthy();
};
const clickInDocument = async (label: string, scope: ParentNode = document) => {
  const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (entry) => entry.textContent?.includes(label) || entry.getAttribute("aria-label") === label,
  );
  expect(button, label).toBeTruthy();
  await act(async () => button!.click());
};

it("opens the server context menu on right click with the expected actions", async () => {
  terminalActions.open = vi.fn().mockResolvedValue("accepted");
  fixture.extraServers = [sshServer];
  await render();
  await openRowMenu("ssh-stable");
  for (const label of [
    "Connect",
    "Show details",
    "Edit SSH server",
    "Unfavorite",
    "Color…",
    "Copy address",
    "Delete",
  ]) {
    expect(menuItem(label), label).toBeTruthy();
  }
  await act(async () => menuItem("Show details")!.click());
  expect(document.body.querySelector('[aria-label="Server details"]')?.textContent).toContain(
    "Personal SSH",
  );
  expect(document.querySelector('[role="menu"], [role="menuitem"]')).toBeNull();
});

it("offers Connect only for servers that can open a terminal and reaches the menu from the keyboard", async () => {
  terminalActions.open = undefined;
  await render();
  await act(async () =>
    rowFor("mac").dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(menuItem("Show details")).toBeTruthy();
  expect(menuItem("Connect")).toBeUndefined();
  expect(menuItem("Edit computer")).toBeTruthy();
});

it("keeps one-click SSH connect in place and suppresses duplicate starts while opening", async () => {
  let finish!: (result: "cancelled") => void;
  const pending = new Promise<"cancelled">((resolve) => {
    finish = resolve;
  });
  terminalActions.open = vi.fn(() => pending);
  await render();
  const action = document.querySelector<HTMLButtonElement>('[aria-label="Connect to Home Mac"]')!;
  expect(action).toBeTruthy();
  await act(async () => action.click());
  expect(action.getAttribute("aria-busy")).toBe("true");
  expect(document.querySelector('[aria-label="Server details"]')).toBeNull();
  await act(async () => {
    action.click();
    rowFor("mac").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(terminalActions.open).toHaveBeenCalledTimes(1);
  await act(async () => finish("cancelled"));
  expect(action.hasAttribute("aria-busy")).toBe(false);
});

it("opens the same menu from the details overflow and edits a host machine through the existing flow", async () => {
  await render();
  await click("Home Mac");
  await click("Server actions");
  expect(menuItem("Edit computer")).toBeTruthy();
  await act(async () => menuItem("Edit computer")!.click());
  expect(requestMachineEdit).toHaveBeenCalledWith("mac");
});

it("copies the address and toggles the favorite flag from the context menu", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  fixture.extraServers = [sshServer];
  await render();
  await openRowMenu("ssh-stable");
  await act(async () => menuItem("Copy address")!.click());
  expect(writeText).toHaveBeenCalledWith("alice@remote.example");
  await openRowMenu("ssh-stable");
  await act(async () => menuItem("Unfavorite")!.click());
  expect(updateServerMetadata).toHaveBeenCalledWith("ssh-stable", { favorite: false });
  vi.unstubAllGlobals();
});

it("deletes an SSH server only after confirmation and clears the selection it held", async () => {
  fixture.extraServers = [sshServer];
  vi.mocked(removeSshConnection).mockResolvedValue(undefined);
  await render();
  await click("Personal SSH");
  await openRowMenu("ssh-stable");
  await act(async () => menuItem("Delete")!.click());
  const question = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(question.textContent).toContain("Delete Personal SSH?");
  expect(removeSshConnection).not.toHaveBeenCalled();
  await clickInDocument("Delete", question);
  expect(removeSshConnection).toHaveBeenCalledExactlyOnceWith("ssh-stable");
  expect(document.body.querySelector('[aria-label="Server details"]')).toBeNull();
});

it("reports a failed delete inline and keeps the server selected", async () => {
  fixture.extraServers = [sshServer];
  vi.mocked(removeSshConnection).mockRejectedValueOnce(new Error("database locked"));
  await render();
  await click("Personal SSH");
  await openRowMenu("ssh-stable");
  await act(async () => menuItem("Delete")!.click());
  const question = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await clickInDocument("Delete", question);
  // The confirmation stays open and shows the failure once, with the delete still available.
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("database locked");
  expect(document.body.querySelector('[aria-label="Server details"]')?.textContent).toContain(
    "Personal SSH",
  );
});

it("removes a host machine from this desktop through the existing disconnect path", async () => {
  await render();
  await openRowMenu("mac");
  await act(async () => menuItem("Delete")!.click());
  const question = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(question.textContent).toContain("Delete Home Mac?");
  await clickInDocument("Delete", question);
  expect(disconnectMachine).toHaveBeenCalledExactlyOnceWith("mac");
  expect(removeSshConnection).not.toHaveBeenCalled();
});

it("sets and clears a server color through palette swatches", async () => {
  fixture.extraServers = [{ ...sshServer, metadata: { ...sshServer.metadata, colorIndex: 2 } }];
  await render();
  await openRowMenu("ssh-stable");
  await act(async () => menuItem("Color…")!.click());
  const popover = document.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Server color"]',
  )!;
  expect(popover).toBeTruthy();
  await act(async () =>
    popover.querySelector<HTMLButtonElement>('[aria-label="Color 4"]')!.click(),
  );
  expect(updateServerMetadata).toHaveBeenLastCalledWith("ssh-stable", {
    colorIndex: 3,
    customColor: null,
  });
  await clickInDocument("No color", popover);
  expect(updateServerMetadata).toHaveBeenLastCalledWith("ssh-stable", {
    colorIndex: null,
    customColor: null,
  });
});

it("saves a custom color once after edits settle and flushes on dismiss", async () => {
  fixture.extraServers = [sshServer];
  await render();
  await openRowMenu("ssh-stable");
  await act(async () => menuItem("Color…")!.click());
  const popover = document.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Server color"]',
  )!;
  await act(async () =>
    popover.querySelector<HTMLButtonElement>('[aria-label="Custom color"]')!.click(),
  );
  const hex = document.querySelector<HTMLInputElement>('input[aria-label="Hex color"]')!;
  const type = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(hex, value);
    hex.dispatchEvent(new Event("input", { bubbles: true }));
  };
  vi.useFakeTimers();
  try {
    vi.mocked(updateServerMetadata).mockClear();
    act(() => type("#112233"));
    act(() => type("#445566"));
    expect(updateServerMetadata).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(250));
    expect(updateServerMetadata).toHaveBeenCalledExactlyOnceWith("ssh-stable", {
      customColor: "#445566",
    });
    act(() => type("#778899"));
    act(() =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    act(() => vi.advanceTimersByTime(0));
  } finally {
    vi.useRealTimers();
  }
  expect(updateServerMetadata).toHaveBeenLastCalledWith("ssh-stable", { customColor: "#778899" });
});

it("switches between list and card layouts and remembers the choice", async () => {
  await render();
  const layout = () =>
    document.body.querySelector("[data-servers-layout]")?.getAttribute("data-servers-layout");
  expect(layout()).toBe("list");
  await click("Card view");
  expect(layout()).toBe("cards");
  expect(
    document.body.querySelector('[aria-label="Card view"]')?.getAttribute("aria-checked"),
  ).toBe("true");
  expect(localStorage.getItem("bycoda.servers.layout")).toBe("cards");
  await act(async () => root.render(null));
  await render();
  expect(layout()).toBe("cards");
  await click("List view");
  expect(layout()).toBe("list");
  expect(rowFor("mac").textContent).toContain("Home Mac");
});

it.each(["list", "cards"] as const)(
  "does not connect when a double-click exits selection in %s",
  async (layout) => {
    const connect = vi.fn();
    let selecting = true;
    const draw = () =>
      root.render(
        createElement(ServerItem, {
          server: sshServer,
          address: "alice@target.invalid",
          layout,
          selected: false,
          selectionMode: selecting,
          checked: selecting,
          canConnect: true,
          onCheck: (checked: boolean) => {
            selecting = checked;
            draw();
          },
          onSelect: vi.fn(),
          onConnect: connect,
          onMenu: vi.fn(),
          onFavorite: vi.fn(),
          onOrganize: vi.fn(),
        }),
      );
    await act(async () => draw());
    const row = document.querySelector<HTMLButtonElement>("[data-server-row]")!;
    await act(async () => row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
    await act(async () => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
    });
    expect(selecting).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  },
);

it("resizes the mounted inspector by keyboard and resets its width", async () => {
  await render();
  await click("Home Mac");
  const sash = document.querySelector<HTMLElement>('[aria-label="Resize server details"]')!;
  const pane = sash.nextElementSibling as HTMLElement;
  const details = document.querySelector('[aria-label="Server details"]');
  expect(details).toBeTruthy();
  const key = async (key: string) =>
    act(async () => {
      sash.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  await key("ArrowLeft");
  expect(pane.style.getPropertyValue("--server-detail-width")).toBeTruthy();
  await key("Enter");
  expect(pane.style.getPropertyValue("--server-detail-width")).toBe("");
  expect(document.querySelector('[aria-label="Server details"]')).toBe(details);
});
