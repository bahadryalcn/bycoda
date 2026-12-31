// @vitest-environment jsdom
// Failed revocation must never announce success or hide the active grant.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ invoke: vi.fn(), remote: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("../../connections/model/connections", () => ({ remoteRequest: mock.remote }));
vi.mock("../../connections/model/localSync", () => ({ isLocalSyncMachine: () => true }));
import { ExternalMcpAccess } from "./ExternalMcpAccess";
import { formatDate } from "../../../shared/i18n";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it.each(["rejection", "false-result"])(
  "retains a retryable failure for %s without claiming the token was revoked",
  async (failure) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const machine = {
      id: "synthetic-host",
      endpoint: "http://127.0.0.1:1",
      environmentId: "synthetic",
      name: "Fixture",
    };
    mock.invoke.mockImplementation(async (command) => {
      if (command !== "remote_machines") throw new Error("Unexpected native call: " + command);
      return [machine];
    });
    mock.remote.mockImplementation(async (_id, method) => {
      if (method === "projects.list") return [{ id: "p", name: "Fixture", cwd: "/fixture" }];
      if (method === "mcp.oauth.consents.list") return { consents: [] };
      if (method === "mcp.remote.status") return { enabled: false, urls: [] };
      if (method === "mcp.tokens.list")
        return {
          tokens: [
            {
              id: "g",
              name: "Synthetic grant",
              projectId: "p",
              scopes: { conversation: ["read"] },
              createdAt: 1,
              expiresAt: Date.now() + 600000,
            },
          ],
        };
      if (method === "mcp.tokens.revoke") {
        if (failure === "rejection") throw new Error("Synthetic offline rejection");
        return { revoked: false };
      }
      throw new Error("Unexpected RPC: " + method);
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(createElement(ExternalMcpAccess, { cwd: "/fixture" })));
      expect(container.querySelector("#setting-external-mcp-access h3")?.textContent).toContain(
        "This computer",
      );
      expect(container.querySelector('#setting-remote-mcp-access [role="switch"]')).not.toBeNull();
      expect(mock.remote).toHaveBeenCalledWith(machine.id, "mcp.remote.status");
      const findButton = () =>
        [...container.querySelectorAll<HTMLButtonElement>("button")].find(
          (node) => !node.closest("[inert]") && node.textContent?.trim() === "Revoke token",
        )!;
      expect(findButton()).toBeTruthy();
      await act(async () => findButton().click());
      now += 400;
      await act(async () => findButton().click());
      expect(mock.remote.mock.calls.filter((call) => call[1] === "mcp.tokens.revoke")).toHaveLength(
        1,
      );
      expect(container.textContent).toContain("Token revocation failed. Refresh and try again.");
      expect(container.textContent).toContain("Synthetic grant");
      expect(container.textContent).not.toContain("Revoked");
      const confirmation = container.querySelector('[data-state="done"]');
      expect(confirmation).toBeNull();
      expect(container.querySelector('[data-state="error"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      mock.remote.mockClear();
    }
  },
);

it("shows translated tool group labels, keeps unknown ids, and formats expiry with the shared formatter", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const expiresAt = Date.UTC(2030, 0, 15, 12, 30);
  mock.invoke.mockImplementation(async (command) => {
    if (command !== "remote_machines") throw new Error("Unexpected native call: " + command);
    return [
      {
        id: "synthetic-host",
        endpoint: "http://127.0.0.1:1",
        environmentId: "synthetic",
        name: "Fixture",
      },
    ];
  });
  mock.remote.mockImplementation(async (_id, method) => {
    if (method === "projects.list") return [{ id: "p", name: "Fixture", cwd: "/fixture" }];
    if (method === "mcp.oauth.consents.list") return { consents: [] };
    if (method === "mcp.remote.status") return { enabled: false, urls: [] };
    if (method === "mcp.tokens.list")
      return {
        tokens: [
          {
            id: "g",
            name: "Synthetic grant",
            projectId: "p",
            scopes: { conversation: ["read"], "runtime-logs": ["read"], "legacy-group": ["write"] },
            createdAt: 1,
            expiresAt,
          },
        ],
      };
    throw new Error("Unexpected RPC: " + method);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(ExternalMcpAccess, { cwd: "/fixture" })));
    const text = container.textContent ?? "";
    expect(container.querySelector('button[aria-label="Copy address"]')).not.toBeNull();
    expect(text).toContain("http://127.0.0.1:1/mcp");
    expect(text).toContain("Conversation: Read");
    expect(text).toContain("Runtime logs: Read");
    expect(text).toContain("legacy-group: Write");
    expect(text).not.toContain("conversation: Read");
    expect(text).toContain(
      `Expires ${formatDate(expiresAt, { dateStyle: "medium", timeStyle: "short" })}`,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    mock.remote.mockClear();
  }
});

it("recovers create-token dialog via in-dialog refresh after failed create and blocks unintended duplicates on lost reply", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const machine = {
    id: "synthetic-host",
    endpoint: "http://127.0.0.1:47321",
    environmentId: "synthetic",
    name: "Fixture",
  };
  let tokens: Array<{
    id: string;
    name: string;
    projectId: string;
    scopes: Record<string, string[]>;
    createdAt: number;
    expiresAt: number;
  }> = [];
  let failList = false;
  let createMode: "fail" | "ok" | "lost-reply" = "fail";
  let createCalls = 0;

  mock.invoke.mockImplementation(async (command) => {
    if (command !== "remote_machines") throw new Error("Unexpected native call: " + command);
    return [machine];
  });
  mock.remote.mockImplementation(async (_id, method, params) => {
    if (method === "projects.list") return [{ id: "p", name: "Fixture", cwd: "/fixture" }];
    if (method === "mcp.oauth.consents.list") return { consents: [] };
    if (method === "mcp.remote.status") return { enabled: false, urls: [] };
    if (method === "mcp.tokens.list") {
      if (failList) throw new Error("synthetic-secret-list-payload");
      return { tokens: [...tokens], hubScope: true, oauthClients: [] };
    }
    if (method === "mcp.tokens.create") {
      createCalls += 1;
      const body = params as {
        name: string;
        projectId: string;
        scopes: Record<string, string[]>;
        expiresAt: number;
      };
      if (createMode === "fail") throw new Error("synthetic-secret-rpc-payload");
      const created = { ...body, id: `tok-${createCalls}`, createdAt: Date.now() };
      tokens = [created, ...tokens];
      if (createMode === "lost-reply") throw new Error("synthetic-secret-lost-reply");
      return { ...created, token: "synthetic-secret-value" };
    }
    throw new Error("Unexpected RPC: " + method);
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  const dialogButton = (label: string) =>
    [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === label,
    );
  const setInput = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    await act(async () => root.render(createElement(ExternalMcpAccess, { cwd: "/fixture" })));
    const openBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Create token",
    )!;
    await act(async () => openBtn.click());

    const nameInput = dialog().querySelector<HTMLInputElement>("input")!;
    await act(async () => setInput(nameInput, "Client"));

    // 1. Create fails: blocked, draft retained, secret payload never rendered.
    await act(async () => dialogButton("Create token")!.click());
    expect(createCalls).toBe(1);
    expect(dialog().textContent).toContain("Token creation failed");
    expect(document.body.textContent).not.toContain("synthetic-secret");
    expect(nameInput.value).toBe("Client");
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).toBe("true");

    // 2. In-dialog refresh fails: stays blocked and retains draft.
    failList = true;
    const refreshBtn = dialogButton("Refresh tokens")!;
    expect(refreshBtn).toBeTruthy();
    await act(async () => refreshBtn.click());
    expect(createCalls).toBe(1);
    expect(document.body.textContent).not.toContain("synthetic-secret");
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).toBe("true");
    expect(nameInput.value).toBe("Client");

    // 3. In-dialog refresh succeeds with no created token: enables deliberate retry without auto-replay.
    failList = false;
    await act(async () => dialogButton("Refresh tokens")!.click());
    expect(createCalls).toBe(1);
    expect(dialog().textContent).toContain('No new token was created for "Client"');
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).not.toBe("true");
    expect(nameInput.value).toBe("Client");

    // 4. Lost reply after creation: refresh discovers the created token and blocks accidental duplicate.
    createMode = "lost-reply";
    await act(async () => dialogButton("Create token")!.click());
    expect(createCalls).toBe(2);
    expect(document.body.textContent).not.toContain("synthetic-secret");
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).toBe("true");

    await act(async () => dialogButton("Refresh tokens")!.click());
    expect(createCalls).toBe(2);
    expect(dialog().textContent).toContain('"Client" was already created on this host');
    expect(document.body.textContent).not.toContain("synthetic-secret");
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).toBe("true");

    // 5. Changing the name permits a deliberate new token creation and shows the secret once.
    createMode = "ok";
    await act(async () => setInput(nameInput, "Client 2"));
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => dialogButton("Create token")!.click());
    expect(createCalls).toBe(3);
    expect(dialog().textContent).toContain("Token created");
    expect(dialog().querySelector<HTMLInputElement>("input")!.value).toBe("synthetic-secret-value");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    mock.remote.mockClear();
  }
});

it("keeps submit blocked across repeated refreshes after a lost reply when the local connection switches to another Host", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const hostA = {
    id: "host-a",
    endpoint: "http://127.0.0.1:47321",
    environmentId: "host-a",
    name: "Host A",
  };
  const hostB = {
    id: "host-b",
    endpoint: "http://127.0.0.1:47322",
    environmentId: "host-b",
    name: "Host B",
  };
  let activeHost = hostA;
  let createCalls = 0;

  mock.invoke.mockImplementation(async (command) => {
    if (command !== "remote_machines") throw new Error("Unexpected native call: " + command);
    return [activeHost];
  });
  mock.remote.mockImplementation(async (_id, method) => {
    if (method === "projects.list") return [{ id: "p", name: "Fixture", cwd: "/fixture" }];
    if (method === "mcp.oauth.consents.list") return { consents: [] };
    if (method === "mcp.remote.status") return { enabled: false, urls: [] };
    if (method === "mcp.tokens.list") return { tokens: [], hubScope: true, oauthClients: [] };
    if (method === "mcp.tokens.create") {
      createCalls += 1;
      throw new Error("connection dropped after create");
    }
    throw new Error("Unexpected RPC: " + method);
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  const dialogButton = (label: string) =>
    [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === label,
    );
  const setInput = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    await act(async () => root.render(createElement(ExternalMcpAccess, { cwd: "/fixture" })));
    const openBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Create token",
    )!;
    await act(async () => openBtn.click());
    const nameInput = dialog().querySelector<HTMLInputElement>("input")!;
    await act(async () => setInput(nameInput, "Client"));

    // Lost reply on Host A.
    await act(async () => dialogButton("Create token")!.click());
    expect(createCalls).toBe(1);
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).toBe("true");

    // Local connection moves to Host B: first refresh fails reconciliation, and second refresh must still keep submit blocked.
    activeHost = hostB;
    await act(async () => dialogButton("Refresh tokens")!.click());
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).toBe("true");
    expect(dialog().textContent).not.toContain('No new token was created for "Client"');

    await act(async () => dialogButton("Refresh tokens")!.click());
    expect(dialogButton("Create token")!.getAttribute("aria-disabled")).toBe("true");
    expect(dialog().textContent).not.toContain('No new token was created for "Client"');
    expect(createCalls).toBe(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    mock.remote.mockClear();
  }
});
