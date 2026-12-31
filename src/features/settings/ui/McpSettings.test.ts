// @vitest-environment happy-dom
import { expectErrorDetails } from "./errorDetails.test-support";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRetainedState, resetRetainedState } from "../../../shared/hooks/useRetainedState";
import type { McpHub } from "../hooks/useMcpHub";
import { McpSettings } from "./McpSettings";
import { clearMcpSettingsCache } from "../model/mcpSettingsCache";
import { clearRemoteManagedIntegrationsCache } from "../model/remoteManagedIntegrations";
import { rememberRemoteProject } from "../../connections/public/remoteProjects";

// External owner-token lifecycle has its own isolated browser coverage. Keep
// these discovery/cache assertions scoped to provider MCP connections.
vi.mock("./ExternalMcpAccess", () => ({ ExternalMcpAccess: () => null }));
vi.mock("../../../platform/tauri/windowState", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/windowState")>()),
  subscribeWindowState: () => () => {},
}));
// The Host hub hook has its own tests (useMcpHub.test.ts); here it is a controllable stub.
const hubMock = vi.hoisted(() => ({ hub: undefined as unknown as McpHub }));
vi.mock("../hooks/useMcpHub", () => ({ useMcpHub: () => hubMock.hub }));
const machinesMock = vi.hoisted(() => ({
  machines: [] as { id: string; name: string; environmentId: string; endpoint: string }[],
  request: vi.fn(),
}));
vi.mock("../../connections/public/connections", () => ({
  useRemoteMachines: () => ({ machines: machinesMock.machines, loading: false, refresh: vi.fn() }),
  remoteRequest: machinesMock.request,
}));
// Keep this settings fixture independent of unrelated application barrel cycles.
vi.mock("../../sessions", () => import("../../sessions/ui/HarnessIcon"));
vi.mock("../../projects", () => import("../../projects/ui/SearchableProjectPicker"));

const invoke = vi.fn();
const ask = vi.fn(async (..._args: unknown[]) => true);
vi.mock("../model/mcpConfigTarget", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/mcpConfigTarget")>();
  return {
    ...actual,
    // Local configuration goes to the test double; a remote target keeps its real Host routing.
    invokeMcpConfig: (
      command: string,
      params: Record<string, unknown>,
      remote?: Parameters<typeof actual.invokeMcpConfig>[2],
      refresh?: boolean,
    ) =>
      remote ? actual.invokeMcpConfig(command, params, remote, refresh) : invoke(command, params),
  };
});
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => desktop,
  convertFileSrc: (path: string) => path,
  invoke: (...args: unknown[]) => invoke(...args),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: (...args: unknown[]) => ask(...args),
}));
vi.mock("../../../shared/model/appConfirm", () => ({
  confirmInApp: (...args: unknown[]) => ask(...args),
}));

function makeHub(over: Partial<McpHub> = {}): McpHub {
  return {
    pending: false,
    error: "",
    saving: false,
    waiting: "",
    busy: "",
    dismissError: vi.fn(),
    refresh: vi.fn(async () => {}),
    setMode: vi.fn(async () => {}),
    repairLoading: vi.fn(async () => {}),
    setDirect: vi.fn(async () => {}),
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    ...over,
  };
}

let container: HTMLDivElement;
let desktop = false;
const addServerButton = () =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Add server",
  ) ?? null;
let root: Root;

beforeEach(async () => {
  desktop = false;
  resetRetainedState();
  clearMcpSettingsCache();
  clearRemoteManagedIntegrationsCache();
  hubMock.hub = makeHub();
  machinesMock.machines = [];
  machinesMock.request.mockReset();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  function ProjectView() {
    useRetainedState("mcp:view", "project");
    return null;
  }
  await act(async () => root.render(createElement(ProjectView)));
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) =>
    command === "mcp_discover"
      ? [
          {
            provider: "claude",
            name: "sentry",
            scope: "user",
            configPath: "/home/.claude.json",
            transport: "http",
          },
          {
            provider: "codex",
            name: "docs",
            scope: "user",
            configPath: "/home/.codex/config.toml",
            transport: "http",
          },
        ]
      : command === "claude_mcp_list"
        ? "sentry: https://mcp.example.com - ! Needs authentication"
        : command === "mcp_server_config_read"
          ? { config: "{}", revision: "r1" }
          : undefined,
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  clearMcpSettingsCache();
  clearRemoteManagedIntegrationsCache();
  container.remove();
  vi.unstubAllGlobals();
});

async function refreshStatus() {
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!.click(),
  );
}

const rowButton = (name: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="Open ${name}"]`);
function expectMetadata(...items: string[]) {
  const lists = [...container.querySelectorAll('[role="list"]')].map((list) =>
    [...list.querySelectorAll('[role="listitem"]')].map((item) => item.textContent),
  );
  expect(lists).toContainEqual(items);
}
const rowOf = (name: string) => rowButton(name)!.closest<HTMLElement>("[data-collection-row]")!;
const quickSignIn = (name: string) =>
  [...rowOf(name).querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Sign in",
  );
const allQuickSignIns = () =>
  [...container.querySelectorAll<HTMLButtonElement>("[data-collection-row] button")].filter(
    (button) => button.textContent === "Sign in",
  );
const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]');
const sheetButtons = (label: string) =>
  [...(sheet()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter(
    (button) => button.textContent === label,
  );
async function openDetail(name: string) {
  await act(async () => rowButton(name)!.click());
  expect(sheet(), `detail sheet for ${name}`).not.toBeNull();
}

async function openProviderJson() {
  const details = sheet()!.querySelector<HTMLDetailsElement>("details")!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
}

it("keeps a configuration draft open when discovery loses its server", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await openDetail("docs");
  await openProviderJson();
  const editor = sheet()!.querySelector<HTMLTextAreaElement>("textarea")!;
  const draft = '{"args":["keep"]}';
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      editor,
      draft,
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(sheetButtons("Save")[0]?.disabled).toBe(false);

  invoke.mockImplementation(async (command: string) => (command === "mcp_discover" ? [] : ""));
  await refreshStatus();

  expect(rowButton("docs")).toBeNull();
  expect(sheet()?.querySelector("textarea")?.value).toBe(draft);
  expect(sheet()?.textContent).toContain("Unavailable");
  expect(sheetButtons("Save")[0]?.getAttribute("aria-disabled")).toBe("true");
});

it("groups providers that share a name into one row and keeps progress on the exact action", async () => {
  let finishLogin!: () => void;
  invoke.mockImplementation(async (command: string) => {
    if (command === "mcp_discover")
      return [
        {
          provider: "claude",
          name: "shared-name",
          scope: "user",
          configPath: "/home/.claude.json",
          transport: "http",
        },
        {
          provider: "codex",
          name: "shared-name",
          scope: "user",
          configPath: "/home/.codex/config.toml",
          transport: "http",
        },
      ];
    if (command === "claude_mcp_list")
      return "shared-name: https://mcp.example.com - ! Needs authentication";
    if (command === "mcp_server_config_read") return { config: "{}", revision: "r1" };
    if (command === "mcp_provider_login")
      return new Promise((resolve) => {
        finishLogin = () => resolve(undefined);
      });
    return undefined;
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/local-project" })));
  expect(container.querySelectorAll("[data-collection-row]")).toHaveLength(1);
  expect(rowOf("shared-name").textContent).toContain("HTTP");
  await openDetail("shared-name");
  // One Sign in per provider configuration (legacy fallback when Host Hub is absent).
  const signIns = sheetButtons("Sign in");
  expect(signIns).toHaveLength(2);
  await act(async () => signIns[0].click());
  expect(signIns[0].getAttribute("aria-busy")).toBe("true");
  expect(signIns[1].getAttribute("aria-busy")).not.toBe("true");
  await act(async () => signIns[0].click());
  expect(invoke.mock.calls.filter(([command]) => command === "mcp_provider_login")).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith("mcp_provider_login", {
    cwd: "/local-project",
    provider: "claude",
    name: "shared-name",
  });
  await act(async () => finishLogin());
});

it("confirms before removing a Claude entry and sends scope and name only after confirmation", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await openDetail("sentry");
  const remove = () => sheetButtons("Remove")[0];
  ask.mockResolvedValueOnce(false);
  await act(async () => remove().click());
  expect(ask).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Remove MCP server?",
      confirmLabel: "Remove server",
      tone: "danger",
    }),
  );
  expect(invoke.mock.calls.some(([command]) => command === "claude_mcp_remove")).toBe(false);
  await act(async () => remove().click());
  expect(invoke).toHaveBeenCalledWith("claude_mcp_remove", {
    cwd: "/repo",
    name: "sentry",
    scope: "user",
  });
  // Only Claude entries can be removed here; the Codex entry offers no Remove.
  await act(async () =>
    sheet()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click(),
  );
  await openDetail("docs");
  expect(sheetButtons("Remove")).toHaveLength(0);
});

it("keeps an unavailable remote project selected and permits choosing a local project", async () => {
  await act(async () =>
    root.render(
      createElement(McpSettings, {
        cwd: "remote://fixture-host/work/remote-project",
        recents: [
          { path: "/local-project", openedAt: 1 },
          { path: "remote://fixture-host/work/other-remote", openedAt: 2 },
        ],
      }),
    ),
  );
  expect(container.textContent).toContain(
    "This computer is no longer available in Settings → Devices & sharing.",
  );
  expect(addServerButton()).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  const picker = container.querySelector<HTMLButtonElement>(
    '[aria-label^="Switch project, current project"]',
  )!;
  await act(async () => picker.click());
  const options = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  );
  expect(options.some((option) => option.textContent?.includes("other-remote"))).toBe(true);
  const local = options.find((option) => option.textContent?.includes("local-project"))!;
  await act(async () => local.click());
  expect(invoke).toHaveBeenCalledWith("mcp_discover", { cwd: "/local-project" });
  expect(invoke.mock.calls.every(([, args]) => !args?.cwd?.startsWith("remote://"))).toBe(true);
  expect(addServerButton()).not.toBeNull();
});

it("uses the owning Host and project ID for Project, then discovers this computer in Global", async () => {
  desktop = true;
  const cwd = "remote://fixture-host/work/remote-project";
  rememberRemoteProject("fixture-host", {
    id: "registered-project",
    name: "remote-project",
    cwd: "/work/remote-project",
  });
  machinesMock.machines = [
    { id: "saved-host", name: "Office PC", environmentId: "fixture-host", endpoint: "http://host" },
  ];
  machinesMock.request.mockResolvedValue({ connections: [], warnings: [] });
  await act(async () => root.render(createElement(McpSettings, { cwd })));
  expect(container.textContent).toContain("Office PC");
  expect(machinesMock.request).toHaveBeenCalledWith(
    "saved-host",
    "mcp.config.call",
    {
      projectId: "registered-project",
      command: "mcp_discover",
      args: {},
    },
    false,
    false,
    "fixture-host",
  );
  expect(invoke).not.toHaveBeenCalled();

  const global = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Global",
  )!;
  await act(async () => global.click());
  expect(invoke).toHaveBeenCalledWith("mcp_discover", { cwd: "~", globalOnly: true });
  const shortcut = () => container.querySelector('[data-setting-id="mcp-byshoot"]');
  expect(shortcut()).not.toBeNull();
  const chooser = container.querySelector<HTMLButtonElement>('[aria-label^="Computer"]')!;
  await act(async () => chooser.click());
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (item) => item.textContent === "Office PC",
  )!;
  await act(async () => option.click());
  expect(shortcut()).toBeNull();
  expect(machinesMock.request).toHaveBeenCalledWith(
    "saved-host",
    "mcp.config.call",
    {
      projectId: undefined,
      command: "mcp_discover",
      args: {},
    },
    false,
    false,
    "fixture-host",
  );
  await act(async () => root.render(createElement(McpSettings, { cwd, byShootRequest: 2 })));
  expect(shortcut()).not.toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("mcp_byshoot_cli");
});

async function selectProject(path: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label^="Switch project"]')!.click(),
  );
  expect(document.querySelector('input[placeholder="Search projects…"]')).not.toBeNull();
  // Each project option names the project's folder (its full path shows only as a tooltip).
  const name = path.split("/").pop()!;
  const option = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ).find((button) =>
    Array.from(button.querySelectorAll("span")).some((span) => span.textContent === name),
  )!;
  await act(async () => option.click());
}

async function search(text: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("lists servers and offers a quick Sign in that routes through the provider", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await refreshStatus();
  expect(container.textContent).toContain("sentry");
  expect(rowOf("sentry").textContent).not.toContain("Needs sign-in");
  expect(rowOf("docs").textContent).toContain("HTTP");
  await act(async () => quickSignIn("sentry")!.click());
  expect(invoke).toHaveBeenCalledWith("mcp_provider_login", {
    cwd: "/repo",
    provider: "claude",
    name: "sentry",
  });
});

it("lists agent-discovered servers under Found in your agents and imports with one click", async () => {
  const importServer = vi.fn(async () => ({
    name: "linear",
    hubName: "linear",
    revision: "r1",
    config: { type: "http" as const, url: "https://mcp.linear.app/mcp" },
    kind: "http" as const,
    needsSignIn: true,
  }));
  const signIn = vi.fn(async () => {});
  hubMock.hub = makeHub({
    importServer,
    signIn,
    manageServer: vi.fn(async () => ({
      name: "linear",
      revision: "r1",
      config: { url: "https://mcp.linear.app/mcp" },
    })),
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: ["linear"],
      managedServers: true,
      inventory: [
        {
          name: "linear",
          kind: "http",
          source: "claude",
          sources: ["claude"],
          aliases: [{ provider: "claude", name: "linear" }],
          signedIn: false,
        },
      ],
    },
    oauth: [{ name: "linear", state: "none" }],
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  const foundTab = container.querySelector('[role="tab"][aria-selected="true"]')!;
  expect(foundTab.textContent).toContain("Found in your agents");
  // A native-only discovery has no importable definition on this Host.
  expect(rowOf("sentry").textContent).not.toContain("Add");
  const linearRow = rowOf("linear");
  expect(linearRow.closest('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(foundTab.id);
  expect(linearRow.textContent).toContain("linear");
  const addButton = [...linearRow.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Add",
  )!;
  await act(async () => addButton.click());
  expect(importServer).toHaveBeenCalledWith("project", "linear");
  expect(signIn).toHaveBeenCalledWith("linear");
});

it("prompts for missing credentials instead of starting OAuth when an import skips headers", async () => {
  const importServer = vi.fn(async () => ({
    name: "acme",
    hubName: "acme",
    revision: "r1",
    config: { type: "http" as const, url: "https://api.acme.test/mcp" },
    kind: "http" as const,
    needsSignIn: false,
    needsCredentials: true,
    warnings: [{ setting: "header" as const, name: "Authorization", reason: "templated" as const }],
  }));
  const signIn = vi.fn(async () => {});
  const projectCredentials = vi.fn(async () => ({ configured: true, kind: "http" as const }));
  hubMock.hub = makeHub({
    importServer,
    signIn,
    projectCredentials,
    manageServer: vi.fn(async () => ({
      name: "acme",
      revision: "r1",
      config: { url: "https://api.acme.test/mcp" },
    })),
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: ["acme"],
      managedServers: true,
      inventory: [
        {
          name: "acme",
          kind: "http",
          source: "claude",
          sources: ["claude"],
          aliases: [{ provider: "claude", name: "acme" }],
          signedIn: false,
        },
      ],
    },
    oauth: [{ name: "acme", state: "none" }],
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  const acmeRow = rowOf("acme");
  const addButton = [...acmeRow.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Add",
  )!;
  await act(async () => addButton.click());
  expect(importServer).toHaveBeenCalledWith("project", "acme");
  expect(signIn).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Authorization");
  expect(container.textContent).toContain("credentials");
});

it("shows skipped-setting feedback from the detail sheet import without forcing OAuth", async () => {
  const importServer = vi.fn(async () => ({
    name: "acme",
    hubName: "acme",
    revision: "r1",
    config: { type: "http" as const, url: "https://api.acme.test/mcp" },
    kind: "http" as const,
    needsSignIn: false,
    needsCredentials: true,
    warnings: [{ setting: "header" as const, name: "Authorization", reason: "templated" as const }],
  }));
  const signIn = vi.fn(async () => {});
  const projectCredentials = vi.fn(async () => ({ configured: true, kind: "http" as const }));
  hubMock.hub = makeHub({
    importServer,
    signIn,
    projectCredentials,
    manageServer: vi.fn(async () => ({
      name: "acme",
      revision: "r1",
      config: { url: "https://api.acme.test/mcp" },
    })),
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: ["acme"],
      managedServers: true,
      inventory: [
        {
          name: "acme",
          kind: "http",
          source: "claude",
          sources: ["claude"],
          aliases: [{ provider: "claude", name: "acme" }],
          signedIn: false,
        },
      ],
    },
    oauth: [{ name: "acme", state: "none" }],
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  const acmeRow = rowOf("acme");
  const openBtn = acmeRow.querySelector<HTMLButtonElement>("button")!;
  await act(async () => openBtn.click());
  const addToBycoda = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === "Add to bycoda",
  )!;
  expect(addToBycoda).toBeTruthy();
  await act(async () => addToBycoda.click());
  expect(importServer).toHaveBeenCalledWith("project", "acme");
  expect(signIn).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Authorization");
});

it("merges completed credentials on the Host after an import and still allows explicit removal", async () => {
  const importServer = vi.fn(async () => ({
    name: "acme",
    hubName: "acme",
    revision: "r1",
    config: { type: "http" as const, url: "https://api.acme.test/mcp" },
    kind: "http" as const,
    needsSignIn: false,
    needsCredentials: true,
    warnings: [{ setting: "header" as const, name: "Authorization", reason: "templated" as const }],
  }));
  const projectCredentials = vi.fn(
    async (
      _operation: "status" | "set" | "clear",
      _name: string,
      _values?: Record<string, string>,
      _options?: { merge?: boolean },
    ) => ({ configured: true, kind: "http" as const }),
  );
  hubMock.hub = makeHub({
    importServer,
    projectCredentials,
    manageServer: vi.fn(async () => ({
      name: "acme",
      revision: "r1",
      config: { url: "https://api.acme.test/mcp" },
    })),
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: ["acme"],
      managedServers: true,
      inventory: [
        {
          name: "acme",
          kind: "http",
          source: "claude",
          sources: ["claude"],
          aliases: [{ provider: "claude", name: "acme" }],
          signedIn: false,
          projectCredentialsConfigured: true,
        },
      ],
    },
    oauth: [{ name: "acme", state: "none" }],
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  const acmeRow = rowOf("acme");
  await act(async () => acmeRow.querySelector<HTMLButtonElement>("button")!.click());
  const addToBycoda = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === "Add to bycoda",
  )!;
  await act(async () => addToBycoda.click());

  expect(document.body.textContent).not.toContain("Saving replaces all of them.");
  const secretInput = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(secretInput).toBeTruthy();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(secretInput, "completed-token");
    secretInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const saveButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === "Save credentials",
  )!;
  await act(async () => saveButton.click());
  expect(projectCredentials).toHaveBeenCalledWith(
    "set",
    "acme",
    { Authorization: "completed-token" },
    { merge: true },
  );

  // Explicit removal remains available when managing credentials afterward.
  const manageButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === "Manage credentials",
  )!;
  await act(async () => manageButton.click());
  const removeButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === "Remove credentials",
  )!;
  await act(async () => removeButton.click());
  expect(projectCredentials).toHaveBeenCalledWith("clear", "acme", undefined);
});

it.each(["new", "existing", "missing"] as const)(
  "handles a %s local ByShoot integration",
  async (state) => {
    desktop = true;
    const command = "C:\\Program Files\\ByShoot\\byshoot-cli.exe";
    const manageServer = vi.fn(async () => ({
      name: "byshoot",
      revision: "r1",
      config: { command },
    }));
    hubMock.hub = makeHub({
      manageServer,
      loading: {
        policy: { version: 1, mode: "onDemand", direct: [] },
        corrupt: false,
        managedServers: true,
        servers: state === "existing" ? ["ByShoot"] : [],
        inventory:
          state === "existing"
            ? [
                {
                  name: "ByShoot",
                  kind: "stdio",
                  source: "claude",
                  sources: ["claude"],
                  aliases: [],
                  signedIn: false,
                },
              ]
            : [],
      },
    });
    invoke.mockImplementation(async (name) =>
      name === "mcp_byshoot_cli" ? (state === "missing" ? null : command) : [],
    );
    const button = () =>
      container.querySelector<HTMLButtonElement>('[data-setting-id="mcp-byshoot"]');
    await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
    expect(button()).toBeNull();
    await act(async () =>
      root.render(createElement(McpSettings, { cwd: "/repo", byShootRequest: 1 })),
    );
    expect(button()?.textContent).toBe(state === "existing" ? "Open ByShoot" : "Add ByShoot");
    expect(button()?.id).toBe("setting-mcp-byshoot");
    expect(manageServer).not.toHaveBeenCalled();
    await act(async () => {
      button()!.click();
      button()!.click();
    });
    if (state === "new") {
      expect(manageServer).toHaveBeenCalledExactlyOnceWith("user", {
        action: "add",
        name: "byshoot",
        config: { command, args: ["mcp"] },
      });
    } else {
      expect(manageServer).not.toHaveBeenCalled();
      if (state === "existing") {
        expect(invoke).not.toHaveBeenCalledWith("mcp_byshoot_cli");
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain("ByShoot");
      } else {
        expect(container.textContent).toContain("ByShoot, Not installed");
      }
    }
  },
);

it("searches by name, provider and config path", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await search("sentry");
  expect(rowButton("sentry")).not.toBeNull();
  expect(rowButton("docs")).toBeNull();
  await search("config.toml");
  expect(rowButton("docs")).not.toBeNull();
  expect(rowButton("sentry")).toBeNull();
  await search("nothing-like-this");
  expect(container.textContent).toContain("No MCP servers match your search.");
  await act(async () => {
    [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Reset filters")!
      .click();
  });
  expect(container.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe("");
  expect(container.textContent).toContain("sentry");
  expect(container.textContent).toContain("docs");
});

it("adds a standard mcpServers entry to the selected provider and project", async () => {
  await act(async () =>
    root.render(
      createElement(McpSettings, {
        cwd: "/repo",
        recents: [{ path: "/other", openedAt: 1 }],
      }),
    ),
  );
  await selectProject("/other");
  await act(async () => addServerButton()!.click());
  expect(document.body.textContent).toContain("Add MCP server");
  const provider = document.body.querySelector<HTMLButtonElement>(
    '[aria-label="Provider: Claude Code"]',
  )!;
  await act(async () => provider.click());
  const cursor = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (button) => button.textContent === "Cursor",
  )!;
  await act(async () => cursor.click());
  await act(async () =>
    document.body
      .querySelector<HTMLButtonElement>('[aria-label="Setup method: Server URL"]')!
      .click(),
  );
  const jsonOption = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (button) => button.textContent === "JSON configuration",
  )!;
  await act(async () => jsonOption.click());
  const config = document.body.querySelector<HTMLTextAreaElement>("textarea")!;
  const json = '{"mcpServers":{"new-server":{"command":"npx","args":["example"]}}}';
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      config,
      json,
    );
    config.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    document.body
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(invoke).toHaveBeenCalledWith("mcp_add", {
    cwd: "/other",
    provider: "cursor",
    name: "",
    config: json,
    scope: "project",
  });
  expect(invoke).toHaveBeenCalledWith("codex_mcp_list", { cwd: "/other" });
});

it("navigates provider choices with arrow keys", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await act(async () => addServerButton()!.click());
  await act(async () =>
    document.body.querySelector<HTMLButtonElement>('[aria-label="Provider: Claude Code"]')!.click(),
  );
  const list = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="Provider"]')!;
  const options = list.querySelectorAll<HTMLButtonElement>('[role="option"]');
  await act(async () =>
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })),
  );
  expect(list.getAttribute("aria-activedescendant")).toBe(options[0].id);
  await act(async () =>
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })),
  );
  expect(list.getAttribute("aria-activedescendant")).toBe(options[options.length - 1].id);
});

it("hides Sign in when a server has no known transport", async () => {
  invoke.mockImplementation(async (command: string) =>
    command === "mcp_discover"
      ? [
          {
            provider: "claude",
            name: "unknown",
            scope: "local",
            configPath: "",
            transport: "",
          },
        ]
      : "",
  );
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(container.textContent).toContain("unknown");
  expect(allQuickSignIns()).toHaveLength(0);
  await openDetail("unknown");
  expect(sheetButtons("Sign in")).toHaveLength(0);
});

it("exposes configured remote sign-in per provider without offering it to disabled or local tools", async () => {
  const connections = [
    ...(["claude", "codex", "cursor", "opencode"] as const).map((provider) => ({
      provider,
      name: `${provider}-cloudflare`,
      scope: "user",
      configPath: `/config/${provider}`,
      transport: "http",
    })),
    {
      provider: "codex",
      name: "disabled",
      scope: "user",
      configPath: "/config/codex",
      transport: "http",
      enabled: false,
    },
    {
      provider: "claude",
      name: "local-tool",
      scope: "user",
      configPath: "/config/claude",
      transport: "stdio",
    },
    {
      provider: "claude_desktop",
      name: "desktop",
      scope: "user",
      configPath: "/config/desktop",
      transport: "http",
    },
  ];
  invoke.mockImplementation(async (command: string) =>
    command === "mcp_discover" ? connections : "",
  );
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(allQuickSignIns()).toHaveLength(4);
  for (const provider of ["claude", "codex", "cursor", "opencode"]) {
    await act(async () => quickSignIn(`${provider}-cloudflare`)!.click());
    expect(invoke).toHaveBeenCalledWith("mcp_provider_login", {
      cwd: "/repo",
      provider,
      name: `${provider}-cloudflare`,
    });
  }
  const disabled = rowOf("disabled");
  expect(disabled.querySelector('[role="switch"][aria-checked="false"]')).not.toBeNull();
  expect(disabled.textContent).not.toContain("Off");
  // Configured is the quiet default: the dot names it, the row writes nothing.
  expect(rowOf("local-tool").querySelector('[aria-label="Configured"]')).not.toBeNull();
  expect(rowOf("local-tool").textContent).not.toContain("Configured");
  expect(rowOf("desktop").querySelector('[aria-label="Configured"]')).not.toBeNull();
  expect(container.textContent).not.toContain("Ready");
  await openDetail("disabled");
  expect(sheet()!.querySelector('[role="switch"][aria-checked="false"]')).not.toBeNull();
  expect(sheet()!.textContent).not.toContain("Off");
});

it("uses Codex sign-in state and explains a missing Cursor CLI", async () => {
  invoke.mockImplementation(async (command: string) =>
    command === "mcp_discover"
      ? [
          {
            provider: "codex",
            name: "cloudflare",
            scope: "user",
            configPath: "/home/.codex/config.toml",
            transport: "http",
          },
          {
            provider: "codex",
            name: "stripe",
            scope: "user",
            configPath: "/home/.codex/config.toml",
            transport: "http",
          },
          {
            provider: "codex",
            name: "mem0",
            scope: "user",
            configPath: "/home/.codex/config.toml",
            transport: "http",
          },
          {
            provider: "cursor",
            name: "hostinger",
            scope: "project",
            configPath: "/repo/.cursor/mcp.json",
            transport: "http",
          },
        ]
      : command === "codex_mcp_list"
        ? [
            { name: "cloudflare", authStatus: "o_auth" },
            { name: "stripe", authStatus: "not_logged_in" },
            { name: "mem0", authStatus: "unsupported" },
          ]
        : command === "mcp_provider_login"
          ? Promise.reject("cursor CLI not found")
          : undefined,
  );
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await refreshStatus();
  expect(quickSignIn("cloudflare")).toBeUndefined();
  expect(quickSignIn("stripe")).toBeDefined();
  expect(quickSignIn("mem0")).toBeUndefined();
  expect(rowOf("hostinger").textContent).toContain("HTTP");
  await act(async () => quickSignIn("hostinger")!.click());
  expect(container.textContent).toContain("Cursor CLI (cursor-agent) is not installed.");
  expect(container.textContent).not.toContain("Showing the last successful result.");
});

it("starts a Host sign-in from the quick action and lists Host-only servers", async () => {
  hubMock.hub = makeHub({
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: [],
      inventory: [
        {
          name: "plugin-docs",
          kind: "http",
          source: "claude-plugin",
          sources: ["claude-plugin"],
          aliases: [],
          signedIn: false,
        },
      ],
    },
    oauth: [{ name: "plugin-docs", state: "none" }],
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(rowOf("plugin-docs").textContent).toContain("HTTP");
  await act(async () => quickSignIn("plugin-docs")!.click());
  expect(hubMock.hub.signIn).toHaveBeenCalledWith("plugin-docs");
  expect(invoke.mock.calls.some(([command]) => command === "mcp_provider_login")).toBe(false);
});

it("re-tests a failed server from its row in one click", async () => {
  const checkConnection = vi.fn(async () => ({ checkedAt: 2, toolCount: 1, tools: ["search"] }));
  hubMock.hub = makeHub({
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: [],
      connectionChecks: true,
      inventory: [
        {
          name: "plugin-docs",
          kind: "http",
          source: "claude-plugin",
          sources: ["claude-plugin"],
          aliases: [],
          signedIn: true,
        },
      ],
    } as McpHub["loading"],
    oauth: [{ name: "plugin-docs", state: "signed-in" }],
    checks: new Map([["plugin-docs", { checkedAt: 1, failed: true, reason: "timeout" }]]),
    checkConnection,
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(rowOf("plugin-docs").textContent).toContain("Connection failed");
  const recheck = [...rowOf("plugin-docs").querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Check again",
  );
  await act(async () => recheck!.click());
  expect(checkConnection).toHaveBeenCalledWith("plugin-docs");
});

it("sets the session startup mode and a per-server direct start from the Host policy", async () => {
  hubMock.hub = makeHub({
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: ["docs"],
      inventory: [
        {
          name: "docs",
          kind: "stdio",
          source: "codex",
          sources: ["codex"],
          aliases: [{ provider: "codex", name: "docs" }],
          signedIn: false,
        },
      ],
    },
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Start MCP servers: When needed"]')!
      .click(),
  );
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (button) => button.textContent === "With every session",
  )!;
  await act(async () => option.click());
  expect(hubMock.hub.setMode).toHaveBeenCalledWith("always");
  await openDetail("docs");
  await act(async () =>
    sheet()!
      .querySelector<HTMLButtonElement>(
        'button[role="switch"][aria-label="Start docs with every session"]',
      )!
      .click(),
  );
  expect(hubMock.hub.setDirect).toHaveBeenCalledWith("docs", true);
});

it("locks the startup select while the Host policy file is corrupt", async () => {
  hubMock.hub = makeHub({
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: true,
      servers: [],
      inventory: [],
    },
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(container.textContent).toContain("The MCP loading file is unreadable");
  expect(container.textContent).toContain("Applies to new sessions on this computer.");
  expect(container.textContent).not.toContain("bycoda starts servers when requested.");
  expect(
    container.querySelector<HTMLButtonElement>('[aria-label="Start MCP servers: When needed"]')!
      .disabled,
  ).toBe(true);
});

it("ignores discovery from a previous project after cwd changes", async () => {
  let resolveOld!: (connections: unknown[]) => void;
  invoke.mockImplementation((command: string, args: { cwd: string }) => {
    if (command === "claude_mcp_list") return Promise.resolve("");
    if (args.cwd === "/old")
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    return Promise.resolve([
      {
        provider: "cursor",
        name: "new-project",
        scope: "project",
        configPath: "/new/.cursor/mcp.json",
        transport: "stdio",
      },
    ]);
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/old" })));
  await act(async () => root.render(createElement(McpSettings, { cwd: "/new" })));
  expect(container.textContent).toContain("new-project");
  await act(async () =>
    resolveOld([
      {
        provider: "cursor",
        name: "old-project",
        scope: "project",
        configPath: "/old/.cursor/mcp.json",
        transport: "stdio",
      },
    ]),
  );
  expect(container.textContent).toContain("new-project");
  expect(container.textContent).not.toContain("old-project");
});

it("reuses the loaded list when returning to the page and reloads on Refresh", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(invoke).toHaveBeenCalledTimes(2);
  await act(async () => root.render(null));
  await act(() => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(container.textContent).toContain("sentry");
  expect(container.textContent).not.toContain("Checking servers…");
  expect(invoke).toHaveBeenCalledTimes(2);

  invoke.mockImplementation(async (command: string) =>
    command === "mcp_discover"
      ? [
          {
            provider: "cursor",
            name: "updated",
            scope: "project",
            configPath: "/repo/.cursor/mcp.json",
            transport: "stdio",
          },
        ]
      : "",
  );
  const refresh = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "Refresh",
  )!;
  await act(async () => refresh.click());
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(hubMock.hub.refresh).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("updated");
  expect(container.textContent).not.toContain("sentry");

  await act(async () => root.render(null));
  await act(() => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(container.textContent).toContain("updated");
  expect(container.textContent).not.toContain("Checking servers…");
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("shares the first request across StrictMode and navigation while loading", async () => {
  let resolveDiscovery!: (connections: unknown[]) => void;
  invoke.mockImplementation((command: string) =>
    command === "mcp_discover"
      ? new Promise((resolve) => {
          resolveDiscovery = resolve;
        })
      : Promise.resolve(""),
  );
  const page = () => createElement(StrictMode, null, createElement(McpSettings, { cwd: "/repo" }));
  await act(async () => root.render(page()));
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => root.render(null));
  await act(async () => root.render(page()));
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => resolveDiscovery([]));
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => root.render(null));
  await act(async () => root.render(page()));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalledWith("claude_mcp_list", expect.anything());
  expect(container.textContent).not.toContain("Checking servers…");
});

it("caches an empty list until manually refreshed", async () => {
  invoke.mockImplementation(async (command: string) => (command === "mcp_discover" ? [] : ""));
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await act(async () => root.render(null));
  await act(() => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(container.textContent).toContain("No MCP servers configured");
  expect(container.textContent).not.toContain("Checking servers…");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("caches discovery failures and lets Refresh retry", async () => {
  invoke.mockRejectedValueOnce(new Error("Discovery failed"));
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await act(async () => root.render(null));
  await act(() => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(container.textContent).toContain("Discovery failed");
  expect(invoke).toHaveBeenCalledTimes(1);
  const refresh = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "Refresh",
  )!;
  await act(async () => refresh.click());
  expect(container.textContent).toContain("sentry");
  expect(container.textContent).not.toContain("Discovery failed");
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("uses the shared project picker and caches each project's list", async () => {
  invoke.mockImplementation(async (command: string, args: { cwd: string }) =>
    command === "mcp_discover"
      ? [
          {
            provider: "cursor",
            name: `${args.cwd.slice(1)}-server`,
            scope: "project",
            configPath: `${args.cwd}/.cursor/mcp.json`,
            transport: "stdio",
          },
        ]
      : "",
  );
  await act(async () =>
    root.render(
      createElement(McpSettings, {
        cwd: "/repo",
        recents: [{ path: "/other", openedAt: 1 }],
      }),
    ),
  );
  expect(container.textContent).toContain("repo-server");
  await selectProject("/other");
  expect(container.textContent).toContain("other-server");
  expect(container.textContent).not.toContain("repo-server");
  expect(invoke).toHaveBeenCalledWith("mcp_discover", { cwd: "/other" });
  expect(invoke).not.toHaveBeenCalledWith("claude_mcp_list", { cwd: "/other" });
  expect(invoke).toHaveBeenCalledTimes(2);
  await selectProject("/repo");
  expect(container.textContent).toContain("repo-server");
  expect(container.textContent).not.toContain("Checking servers…");
  expect(invoke).toHaveBeenCalledTimes(2);
  await selectProject("/other");
  const refresh = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "Refresh",
  )!;
  await act(async () => refresh.click());
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith("mcp_discover", { cwd: "/other" });
});

it("opens without starting Claude's health helper but reads Codex sign-in state", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(["mcp_discover", "codex_mcp_list"]);
  expect(container.textContent).not.toContain("Ready");
});

it("dismisses the displayed login error without retrying or hiding a later failure", async () => {
  let attempt = 0;
  invoke.mockImplementation(async (command: string) => {
    if (command === "mcp_discover")
      return [
        {
          provider: "codex",
          name: "docs",
          scope: "user",
          configPath: "/config/codex",
          transport: "http",
        },
      ];
    if (command === "mcp_provider_login")
      throw new Error(`failure ${++attempt}: ${"long-server-name-".repeat(20)}`);
    return "";
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await act(async () => quickSignIn("docs")!.click());
  const alert = container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("failure 1:");
  const dismiss = [...alert.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Dismiss",
  )!;
  expect(dismiss).toBeTruthy();
  await act(async () => dismiss.click());
  expect(invoke.mock.calls.filter(([command]) => command === "mcp_provider_login")).toHaveLength(1);
  await act(async () => quickSignIn("docs")!.click());
  expect(container.textContent).toContain("failure 2:");
  expect(invoke.mock.calls.filter(([command]) => command === "mcp_provider_login")).toHaveLength(2);
});

it("opens Global independently of ambiguous project settings", async () => {
  resetRetainedState();
  invoke.mockImplementation(async (command: string, args: { globalOnly?: boolean }) => {
    if (command === "mcp_discover") {
      if (!args.globalOnly)
        throw new Error(
          "Claude has ambiguous project settings; resolve duplicate project paths first",
        );
      return [
        {
          provider: "codex",
          name: "global-docs",
          scope: "user",
          configPath: "/config",
          transport: "stdio",
        },
      ];
    }
    return "";
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(invoke).toHaveBeenCalledWith("mcp_discover", { cwd: "~", globalOnly: true });
  expect(container.textContent).toContain("global-docs");
  expect(container.textContent).not.toContain("ambiguous project settings");
  const project = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (button) => button.textContent === "Project",
  )!;
  await act(async () => project.click());
  expect(container.textContent).toContain("ambiguous project settings");
  expect(container.textContent).not.toContain("No records");
  const global = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (button) => button.textContent === "Global",
  )!;
  await act(async () => global.click());
  expect(container.textContent).toContain("global-docs");
  expect(container.textContent).not.toContain("ambiguous project settings");
});

const configArea = () =>
  sheet()!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Configuration for sentry"]')!;
async function type(area: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("reads the entry when JSON opens and saves with the loaded revision", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await openDetail("sentry");
  expect(invoke.mock.calls.some(([command]) => command === "mcp_server_config_read")).toBe(false);
  await openProviderJson();
  expect(invoke).toHaveBeenCalledWith("mcp_server_config_read", {
    cwd: "/repo",
    provider: "claude",
    scope: "user",
    configPath: "/home/.claude.json",
    name: "sentry",
  });
  expect(configArea().value).toBe("{}");
  const save = () => sheetButtons("Save")[0];
  expect(save()).toBeUndefined();
  await type(configArea(), '{"url":"https://new.example"}');
  expect(save()?.getAttribute("aria-disabled")).not.toBe("true");
  const discovery = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args: unknown) =>
    command === "mcp_server_config_write"
      ? { config: '{\n  "url": "https://new.example"\n}', revision: "r2" }
      : discovery(command, args),
  );
  await act(async () => save().click());
  expect(invoke).toHaveBeenCalledWith("mcp_server_config_write", {
    cwd: "/repo",
    provider: "claude",
    scope: "user",
    configPath: "/home/.claude.json",
    name: "sentry",
    config: '{"url":"https://new.example"}',
    expectedRevision: "r1",
  });
  // The saved text replaces the draft and discovery is reread.
  expect(configArea().value).toBe('{\n  "url": "https://new.example"\n}');
  expect(invoke.mock.calls.filter(([command]) => command === "mcp_discover")).toHaveLength(2);
});

it("keeps the draft and shows the error when the file changed since it was read", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await openDetail("sentry");
  await openProviderJson();
  const draft = '{"url":"https://mine.example"}';
  await type(configArea(), draft);
  const discovers = invoke.mock.calls.filter(([command]) => command === "mcp_discover").length;
  invoke.mockImplementation(async (command: string) => {
    if (command === "mcp_server_config_write")
      throw new Error("The configuration changed on disk. Reload it before saving.");
    return "";
  });
  await act(async () => sheetButtons("Save")[0].click());
  await expectErrorDetails(
    sheet()!,
    "Could not save MCP configuration.",
    "The configuration changed on disk",
  );
  expect(configArea().value).toBe(draft);
  expect(sheetButtons("Save")[0].disabled).toBe(false);
  expect(invoke.mock.calls.filter(([command]) => command === "mcp_discover")).toHaveLength(
    discovers,
  );
});

it("rejects an invalid draft locally without writing", async () => {
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  await openDetail("sentry");
  await openProviderJson();
  await type(configArea(), "{ nope");
  await act(async () => sheetButtons("Save")[0].click());
  expect(invoke.mock.calls.some(([command]) => command === "mcp_server_config_write")).toBe(false);
  expect(sheet()!.querySelector('[role="alert"]')).not.toBeNull();
  // Revert is an icon-only button named by its accessible label.
  await act(async () =>
    sheet()!.querySelector<HTMLButtonElement>('button[aria-label="Revert"]')!.click(),
  );
  expect(configArea().value).toBe("{}");
});

it("shows compact toolbar warning count and per-server warnings instead of stacked banners", async () => {
  invoke.mockImplementation(async (command: string) => (command === "mcp_discover" ? [] : ""));
  hubMock.hub = makeHub({
    loading: {
      policy: { version: 1, mode: "onDemand", direct: ["node_repl"] },
      corrupt: false,
      servers: ["dokploy", "node_repl"],
      managedServers: true,
      nativeMcpMayLoad: ["cursor", "grok"],
      discovery: {
        warnings: [],
        conflicts: ["dokploy"],
        changed: ["node_repl"],
        removed: [],
      },
      inventory: [
        {
          name: "dokploy",
          kind: "stdio",
          source: "claude",
          sources: ["claude"],
          aliases: [],
          signedIn: false,
          managed: { name: "dokploy", scope: "user", revision: "r1", enabled: true },
        },
        {
          name: "node_repl",
          kind: "stdio",
          source: "claude",
          sources: ["claude"],
          aliases: [],
          signedIn: false,
          imported: {
            name: "node_repl",
            scope: "user",
            revision: "r1",
            enabled: true,
            source: "changed",
          },
        },
      ],
    },
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  // Compact "! 3" warning indicator in toolbar, no bulky warning paragraphs above the list.
  expect(container.querySelector('[aria-label="Warnings: 3"]')?.textContent).toBe("3");
  expect(container.textContent).not.toContain("Multiple connections found in the same scope.");
  expect(container.textContent).not.toContain("Native MCP loading may still be enabled");
  // Per-server warning indicators sit directly on the affected rows.
  expect(
    container.querySelector('[aria-label="Source settings changed. Open to update."]'),
  ).not.toBeNull();
  expect(
    container.querySelector(
      '[aria-label="Multiple connections found in the same scope; using the first."]',
    ),
  ).not.toBeNull();
});

it("shows Sign out even when static headers exist and collapses built-in tool history by default", async () => {
  const signOut = vi.fn(async () => {});
  invoke.mockImplementation(async (command: string) => (command === "mcp_discover" ? [] : ""));
  hubMock.hub = makeHub({
    signOut,
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: ["linear"],
      managedServers: true,
      builtInSessions: [
        {
          id: "s1",
          title: "Recent session",
          groups: [{ group: "conversation", attached: true, verifiedAt: 1_796_181_000_000 }],
        },
      ],
      inventory: [
        {
          name: "linear",
          kind: "http",
          source: "bycoda",
          sources: ["bycoda"],
          aliases: [],
          signedIn: true,
          credentialsConfigured: true,
          managed: { name: "linear", scope: "user", revision: "r1", enabled: true },
        },
      ],
    },
    oauth: [{ name: "linear", state: "signed-in", profile: "dev@acme.test", inherited: true }],
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  // Account identity and scope show on the row, and Built-in tool history starts collapsed.
  expect(container.textContent).toContain("dev@acme.test");
  expect(container.textContent).toContain("Global account");
  const history = container.querySelector("details")!;
  expect(history.open).toBe(false);
  expect(history.textContent).toContain("Built-in tool history");

  // The detail sheet retains sign-out even when static headers exist.
  await openDetail("linear");
  const signOutBtn = sheetButtons("Sign out for this project")[0];
  expect(signOutBtn).toBeTruthy();
  await act(async () => signOutBtn.click());
  expect(signOut).toHaveBeenCalledWith("linear");
});

it("distinguishes no further imports from a search miss with managed servers", async () => {
  invoke.mockImplementation(async (command: string) => (command === "mcp_discover" ? [] : ""));
  hubMock.hub = makeHub({
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: ["linear"],
      managedServers: true,
      inventory: [
        {
          name: "linear",
          kind: "http",
          source: "bycoda",
          sources: ["bycoda"],
          aliases: [],
          signedIn: false,
          managed: { name: "linear", scope: "user", revision: "r1", enabled: true },
        },
      ],
    },
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(rowButton("linear")).not.toBeNull();
  const found = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) =>
    button.textContent?.startsWith("Found in your agents"),
  )!;
  await act(async () => found.click());
  expect(container.textContent).toContain("No additional servers found in your agents");
  await search("unmatched");
  expect(container.textContent).toContain("No MCP servers match your search.");
  expect(container.textContent).not.toContain("No additional servers");
});

it("shows both server tabs and brings search hits in agent discoveries into view", async () => {
  invoke.mockImplementation(async (command: string) => (command === "mcp_discover" ? [] : ""));
  hubMock.hub = makeHub({
    loading: {
      policy: { version: 1, mode: "onDemand", direct: [] },
      corrupt: false,
      servers: ["linear", "notion"],
      managedServers: true,
      inventory: [
        {
          name: "linear",
          kind: "http",
          source: "bycoda",
          sources: ["bycoda"],
          aliases: [],
          signedIn: false,
          managed: { name: "linear", scope: "user", revision: "r1", enabled: true },
        },
        {
          name: "notion",
          kind: "http",
          source: "claude",
          sources: ["claude"],
          aliases: [{ provider: "claude", name: "notion" }],
          signedIn: false,
        },
      ],
    },
    oauth: [
      { name: "linear", state: "none" },
      { name: "notion", state: "none" },
    ],
  });
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  const tab = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) =>
      button.textContent?.startsWith(name),
    )!;
  const managed = tab("MCP servers");
  const found = tab("Found in your agents");
  expect(managed?.getAttribute("aria-selected")).toBe("true");
  expect(found?.getAttribute("aria-selected")).toBe("false");
  expect(found.textContent).toContain("1");
  expect(rowButton("linear")).not.toBeNull();
  await search("notion");
  expect(found.getAttribute("aria-selected")).toBe("true");
  expect(rowButton("notion")).not.toBeNull();
  await search("");
  expect(managed.getAttribute("aria-selected")).toBe("true");
  await act(async () => found.click());
  expect(found.getAttribute("aria-selected")).toBe("true");
  expect(rowButton("notion")).not.toBeNull();
});

it("lists connected integrations once and drops disconnected services on refresh", async () => {
  desktop = true;
  let linked = true;
  invoke.mockImplementation(async (command: string) =>
    command === "jira_status"
      ? { connected: linked, site: "https://example.org" }
      : command === "mcp_discover"
        ? []
        : "",
  );
  await act(async () => root.render(createElement(McpSettings, { cwd: "/repo" })));
  expect(container.textContent?.match(/bycoda:jira/g)).toHaveLength(1);
  expect(container.textContent).toContain("Managed by Bycoda");
  linked = false;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(container.textContent).not.toContain("bycoda:jira");
});

it("discovers remote Host managed integrations without local fallback or account leaks, and refreshes cleanly", async () => {
  desktop = true;
  const cwd = "remote://remote-env/work/app";
  rememberRemoteProject("remote-env", {
    id: "remote-proj",
    name: "app",
    cwd: "/work/app",
  });
  machinesMock.machines = [
    { id: "remote-host", name: "Studio Mac", environmentId: "remote-env", endpoint: "http://host" },
  ];
  // Local services are connected locally, but must never leak into the remote Host view.
  invoke.mockImplementation(async (command: string) =>
    command === "git_github_status"
      ? { connected: true, installed: true }
      : command === "jira_status"
        ? { connected: true, site: "https://local-only.example" }
        : [],
  );

  let available = true;
  let remoteProviders: Record<string, unknown>[] = [
    { provider: "linear", connected: true, account: "secret-linear@corp.test" },
    { provider: "slack", connected: true, identity: "secret-slack-id" },
    { provider: "jira", connected: false },
  ];
  machinesMock.request.mockImplementation(
    async (_machineId: string, method: string, params: Record<string, unknown>) => {
      if (method === "mcp.config.call") return { connections: [], warnings: [] };
      if (method === "inbox.provider.status") return { available, messaging: true };
      if (method === "inbox.provider.request") {
        expect(params).toMatchObject({
          action: "providers",
          managed: true,
          projectId: "remote-proj",
        });
        return { id: "job-remote", state: "completed", result: remoteProviders };
      }
      throw new Error(`Unexpected remote RPC: ${method}`);
    },
  );

  await act(async () => root.render(createElement(McpSettings, { cwd })));
  expect(invoke).not.toHaveBeenCalled();
  expectMetadata("bycoda:linear", "list");
  expectMetadata("bycoda:slack", "status");
  expect(container.textContent).toContain("Managed by Bycoda");
  expect(container.textContent).not.toContain("bycoda:github");
  expect(container.textContent).not.toContain("bycoda:jira");
  expect(container.textContent).not.toContain("secret-linear@corp.test");
  expect(container.textContent).not.toContain("secret-slack-id");

  // Search matches remote integration names/tools, never stripped account identifiers.
  await search("secret-linear");
  expect(container.textContent).toContain("No MCP servers match your search.");
  await search("bycoda:slack");
  expectMetadata("bycoda:slack", "status");
  await search("");

  // Refresh updates connected services and drops disconnected ones.
  remoteProviders = [{ provider: "linear", connected: true }];
  await refreshStatus();
  expectMetadata("bycoda:linear", "list");
  expect(container.textContent).not.toContain("bycoda:slack");

  // When the remote desktop bridge becomes unavailable, stale integrations are cleared without local fallback.
  available = false;
  await refreshStatus();
  expect(container.textContent).not.toContain("bycoda:linear");
  expect(container.textContent).not.toContain("bycoda:github");
  expect(invoke).not.toHaveBeenCalled();
});

it("isolates remote managed integrations across hosts and drops stale in-flight replies", async () => {
  desktop = true;
  machinesMock.machines = [
    { id: "host-a", name: "Host A", environmentId: "env-a", endpoint: "http://a" },
    { id: "host-b", name: "Host B", environmentId: "env-b", endpoint: "http://b" },
  ];
  const hostAReply = Promise.withResolvers<unknown>();
  machinesMock.request.mockImplementation(async (machineId: string, method: string) => {
    if (method === "mcp.config.call") return { connections: [], warnings: [] };
    if (method === "inbox.provider.status") return { available: true };
    if (method === "inbox.provider.request") {
      if (machineId === "host-a") return hostAReply.promise;
      return {
        id: "job-b",
        state: "completed",
        result: [{ provider: "gitlab", connected: true }],
      };
    }
    throw new Error(`Unexpected remote RPC: ${method}`);
  });

  await act(async () => root.render(createElement(McpSettings, { cwd: "/local" })));
  const globalBtn = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Global",
  )!;
  await act(async () => globalBtn.click());

  const chooseComputer = async (name: string) => {
    const chooser = container.querySelector<HTMLButtonElement>('[aria-label^="Computer"]')!;
    await act(async () => chooser.click());
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (item) => item.textContent === name,
    )!;
    await act(async () => option.click());
  };

  await chooseComputer("Host A");
  await chooseComputer("Host B");
  expectMetadata("bycoda:gitlab", "list");
  expect(container.textContent).not.toContain("bycoda:jira");

  // Resolve Host A's slower in-flight discovery after switching to Host B: it must be dropped.
  await act(async () => {
    hostAReply.resolve({
      id: "job-a",
      state: "completed",
      result: [{ provider: "jira", connected: true }],
    });
    await Promise.resolve();
  });
  expectMetadata("bycoda:gitlab", "list");
  expect(container.textContent).not.toContain("bycoda:jira");
});
