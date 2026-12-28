// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BYWIRE_LABEL } from "../../../shared/model/bycoda-tool-guidance";
import { AddServerModal } from "./McpAddServer";

vi.mock("../../sessions", () => import("../../sessions/ui/HarnessIcon"));
// Raw error text sits behind the Details popover; open it and read the dialog it shows.
async function detailsText() {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="Details"]');
  if (!trigger) return "";
  await act(async () => trigger.click());
  // The Details popover opens last, above any enclosing dialog.
  return [...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent ?? "";
}
const invoke = vi.fn();
vi.mock("../model/mcpConfigTarget", () => ({
  invokeMcpConfig: (command: string, params: unknown) => invoke(command, params),
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: (...args: unknown[]) => invoke(...args),
}));

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onAdded = vi.fn(async () => {});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  invoke.mockReset();
  onClose.mockClear();
  onAdded.mockClear();
  onAdded.mockResolvedValue(undefined);
});

it("retries discovery without adding the server again after a confirmed write", async () => {
  invoke.mockResolvedValue(undefined);
  onAdded.mockRejectedValueOnce(new Error("Discovery unavailable"));
  await render();
  await choose("Setup method", "JSON configuration");
  const config = dialog().querySelector<HTMLTextAreaElement>("textarea")!;
  const value = '{"mcpServers":{"docs":{"command":"docs"}}}';
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      config,
      value,
    );
    config.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = () =>
    dialog()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await act(async () => {
    submit();
  });
  expect(dialog().textContent).toContain("Server added. Refresh failed. Retry to check status.");
  expect(config.disabled).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => {
    submit();
  });
  expect(invoke).toHaveBeenCalledOnce();
  expect(onAdded).toHaveBeenCalledTimes(2);
  expect(onClose).toHaveBeenCalledOnce();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => {
    root.render(
      createElement(AddServerModal, {
        cwd: "/selected-project",
        initialProvider: "claude",
        onClose,
        onAdded,
      }),
    );
  });
}

function dialog() {
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}

async function choose(label: string, option: string) {
  const trigger = dialog().querySelector<HTMLButtonElement>(`button[aria-label^="${label}:"]`)!;
  await act(async () => trigger.click());
  const target = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (node) => node.textContent?.trim() === option,
  )!;
  await act(async () => target.click());
}

// Browsers compile `pattern` with the v flag and silently skip the check when it does not parse.
it.each([
  ["Hub", true],
  ["provider", false],
])("gives the %s server name a pattern browsers can enforce", async (_label, hub) => {
  await act(async () => {
    root.render(
      createElement(AddServerModal, {
        cwd: "/selected-project",
        initialProvider: "claude",
        ...(hub ? { manageServer: vi.fn() as never } : {}),
        onClose,
        onAdded,
      }),
    );
  });
  const input = dialog().querySelector<HTMLInputElement>('input[placeholder="my-server"]')!;
  const pattern = new RegExp(`^(?:${input.pattern})$`, "v");
  expect(pattern.test("my-server_1")).toBe(true);
  expect(pattern.test("my server")).toBe(false);
});

it("keeps global context concise and reveals project identity only for project scope", async () => {
  await render();
  expect(dialog().textContent).toContain("Selected project: selected-project");
  await choose("Scope", "Global");
  expect(dialog().textContent).not.toContain("selected-project");
  expect(dialog().textContent).not.toContain("Advanced: configuration requirements");
  await choose("Scope", "Project");
  expect(dialog().textContent).toContain("Selected project: selected-project");
});

it("retains JSON draft and exact provider/scope identity after a rejected save", async () => {
  invoke.mockRejectedValueOnce(new Error("Configuration changed; reload before saving"));
  await render();
  await choose("Scope", "Global");
  await choose("Setup method", "JSON configuration");
  const config = dialog().querySelector<HTMLTextAreaElement>("textarea")!;
  const value = '{"mcpServers":{"docs":{"command":"npx","args":["docs"]}}}';
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      config,
      value,
    );
    config.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    dialog()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(invoke).toHaveBeenCalledWith("mcp_add", {
    cwd: "/selected-project",
    provider: "claude",
    scope: "user",
    name: "",
    config: value,
  });
  expect(config.value).toBe(value);
  // The JSON supplies the server name, so the separate name field is not offered.
  expect(dialog().querySelector('input[placeholder="my-server"]')).toBeNull();
  expect(dialog().textContent).toContain("The MCP server could not be saved.");
  expect(await detailsText()).toContain("Configuration changed; reload before saving");
  expect(onClose).not.toHaveBeenCalled();
  expect(onAdded).not.toHaveBeenCalled();
});

it("names a saved Hub server in the description instead of showing locked identity fields", async () => {
  const manageServer = vi.fn(async () => ({ revision: "r2" }));
  await act(async () => {
    root.render(
      createElement(AddServerModal, {
        cwd: "/selected-project",
        globalOnly: true,
        machineName: "This computer",
        initialProvider: "claude",
        manageServer: manageServer as never,
        editing: {
          name: "clinic",
          scope: "user",
          revision: "r1",
          enabled: true,
          config: { url: "https://cms.example.test/mcp" },
        },
        onClose,
        onAdded,
      }),
    );
  });
  expect(dialog().textContent).toContain(`${BYWIRE_LABEL}, Global`);
  expect(dialog().querySelector('[aria-label^="Provider:"]')).toBeNull();
  expect(dialog().querySelector('[aria-label^="Scope:"]')).toBeNull();
  expect(dialog().textContent).not.toContain("Name");
  expect(dialog().querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe(
    "https://cms.example.test/mcp",
  );
});

it("adds a Hub HTTP server with manual OAuth client and secret without showing a provider picker", async () => {
  const manageServer = vi.fn(async () => ({
    name: "gmail",
    revision: "r1",
    config: {
      url: "https://gmail.example.test/mcp",
      oauth: { clientId: "google-cid", hasClientSecret: true },
    },
  }));
  await act(async () => {
    root.render(
      createElement(AddServerModal, {
        cwd: "/selected-project",
        globalOnly: true,
        machineName: "This computer",
        initialProvider: "claude",
        manageServer: manageServer as never,
        onClose,
        onAdded,
      }),
    );
  });
  expect(dialog().querySelector('[aria-label^="Provider:"]')).toBeNull();
  const fill = async (selector: string, value: string) => {
    const input = dialog().querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await fill('input[placeholder="my-server"]', "gmail");
  await fill('input[type="url"]', "https://gmail.example.test/mcp");
  const manual = [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Manual",
  )!;
  await act(async () => manual.click());
  await fill('input[placeholder="1234-abc.apps.googleusercontent.com"]', "google-cid");
  await fill('input[type="password"]', "google-secret");
  await act(async () => {
    dialog()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(manageServer).toHaveBeenCalledWith("user", {
    action: "add",
    name: "gmail",
    config: {
      type: "http",
      url: "https://gmail.example.test/mcp",
      oauth: { clientId: "google-cid" },
    },
    oauthClientSecret: "google-secret",
  });
  expect(onClose).toHaveBeenCalledOnce();
});

it("adds a Hub stdio command server using structured command and arguments fields", async () => {
  const manageServer = vi.fn(async () => ({
    name: "fs",
    revision: "r1",
    config: { type: "stdio", command: "npx", args: ["-y", "server-fs", "/my dir"] },
  }));
  await act(async () => {
    root.render(
      createElement(AddServerModal, {
        cwd: "/selected-project",
        globalOnly: true,
        machineName: "This computer",
        initialProvider: "claude",
        manageServer: manageServer as never,
        onClose,
        onAdded,
      }),
    );
  });
  const cmdTab = [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Command",
  )!;
  await act(async () => cmdTab.click());
  const fill = async (selector: string, value: string) => {
    const input = dialog().querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await fill('input[placeholder="my-server"]', "fs");
  await fill('input[placeholder="npx"]', "npx");
  await fill(
    'input[placeholder="-y @modelcontextprotocol/server-filesystem"]',
    '-y server-fs "/my dir"',
  );
  await act(async () => {
    dialog()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(manageServer).toHaveBeenCalledWith("user", {
    action: "add",
    name: "fs",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "server-fs", "/my dir"],
    },
  });
});
