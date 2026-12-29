// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OllamaStatus } from "../../../shared/model/host-contracts/ollama";

const mock = vi.hoisted(() => ({
  invoke: vi.fn(),
  remote: vi.fn(),
  catalog: vi.fn(),
  open: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("../../connections/public/connections", () => ({ remoteRequest: mock.remote }));
vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogsStrict: mock.catalog,
}));
vi.mock("../../../platform/tauri/openExternal", () => ({ openExternal: mock.open }));
import { OllamaSettings } from "./OllamaSettings";
import { setLanguagePreference } from "../../../shared/i18n";

const running = (patch: Partial<OllamaStatus> = {}): OllamaStatus => ({
  port: 11434,
  portCustom: false,
  runtime: "running",
  version: "0.30.10",
  models: [
    { name: "qwen3:8b", size: 5_000_000_000, parameterSize: "8.2B", chat: true, tools: true },
    { name: "gemma:2b", size: 1_000_000_000, chat: true, tools: false },
    { name: "nomic-embed-text:latest", size: 1, chat: false, tools: false },
  ],
  pull: null,
  opencode: { config: "ready", models: ["qwen3:8b"] },
  ...patch,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  setLanguagePreference("en");
  mock.invoke.mockResolvedValue({ id: "local", name: "This computer" });
  mock.catalog.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(opencodeAvailable = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(OllamaSettings, { opencodeAvailable }),
      ),
    ),
  );
  // The status query resolves after the first render.
  await act(async () =>
    vi.waitFor(() => {
      if (
        client.isFetching() ||
        !client.getQueryState(["providers", "ollama", "status"])?.dataUpdatedAt
      )
        throw new Error("status pending");
    }),
  );
  // Commit the render the resolved query scheduled.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}
const button = (text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === text,
  );
const checkbox = (label: string) =>
  [...container.querySelectorAll<HTMLLabelElement>("label")]
    .find((item) => item.textContent?.includes(label))
    ?.querySelector<HTMLInputElement>("input[type=checkbox]");

it("lists chat models, marks those without tools and saves the chosen set", async () => {
  mock.remote.mockImplementation(async (_machine: string, method: string, params: unknown) =>
    method === "ollama.opencode.save"
      ? running({ opencode: { config: "ready", models: (params as { models: string[] }).models } })
      : running(),
  );
  await render();
  expect(container.textContent).toContain("qwen3:8b");
  expect(container.textContent).not.toContain("nomic-embed-text");
  expect(container.textContent).toContain("No tool support");
  expect(checkbox("qwen3:8b")?.checked).toBe(true);
  expect(button("Save to OpenCode")).toBeUndefined();

  await act(async () => checkbox("gemma:2b")?.click());

  expect(mock.remote).toHaveBeenCalledWith("local", "ollama.opencode.save", {
    models: ["qwen3:8b", "gemma:2b"],
  });
  expect(mock.catalog).toHaveBeenCalledWith(["opencode"], { force: true });
});

it("does not call a saved choice unsaved when only the model list refresh fails", async () => {
  mock.remote.mockResolvedValue(running());
  mock.catalog.mockRejectedValue(new Error("catalog offline"));
  await render();
  await act(async () => checkbox("gemma:2b")?.click());
  expect(container.textContent).toContain(
    "The models were saved, but the model list could not be refreshed.",
  );
  expect(container.textContent).not.toContain("Could not save the OpenCode models.");
});

it("asks the owner to install OpenCode and keeps saving off without it", async () => {
  mock.remote.mockResolvedValue(running());
  await render(false);
  expect(container.textContent).toContain("Install OpenCode above to use these models.");
  expect(checkbox("gemma:2b")?.disabled).toBe(true);
});

it("keeps one status check when refreshing a missing installation fails", async () => {
  mock.remote.mockResolvedValueOnce(running({ runtime: "missing", models: [] }));
  await render();
  mock.remote.mockRejectedValueOnce(new Error("offline"));
  await act(async () => button("Check again")!.click());
  await vi.waitFor(() => expect(container.textContent).toContain("Could not load Ollama."));
  expect(button("Try again")).toBeUndefined();
  mock.remote.mockResolvedValueOnce(running());
  await act(async () => button("Check again")!.click());
  await vi.waitFor(() => expect(container.textContent).not.toContain("Could not load Ollama."));
});

it("offers the download page when Ollama is missing and a start when it is stopped", async () => {
  mock.remote.mockResolvedValueOnce(running({ runtime: "missing", models: [] }));
  await render();
  expect(container.textContent).toContain("Ollama is not installed on this computer.");
  await act(async () => button("Download Ollama")?.click());
  expect(mock.open).toHaveBeenCalledWith("https://ollama.com/download");

  mock.remote.mockResolvedValueOnce(running({ runtime: "stopped", models: [] }));
  await act(async () => button("Check again")?.click());
  await vi.waitFor(() =>
    expect(container.textContent).toContain("Ollama is installed but not running."),
  );
  mock.remote.mockResolvedValueOnce(running());
  await act(async () => button("Start Ollama")?.click());
  expect(mock.remote).toHaveBeenLastCalledWith("local", "ollama.start", {});
  expect(container.textContent).toContain("qwen3:8b");
});

it("refuses to rewrite a config file with comments", async () => {
  mock.remote.mockResolvedValue(running({ opencode: { config: "comments", models: [] } }));
  await render();
  expect(container.textContent).toContain("has comments");
  expect(checkbox("qwen3:8b")?.disabled).toBe(true);
});

it("starts a download and shows its progress", async () => {
  mock.remote.mockResolvedValueOnce(running());
  await render();
  const input = container.querySelector<HTMLInputElement>("input[placeholder='qwen3:8b']")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, "llama3.1:8b");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  mock.remote.mockResolvedValueOnce(
    running({ pull: { model: "llama3.1:8b", state: "running", completed: 10, total: 100 } }),
  );
  await act(async () => button("Download")?.click());
  expect(mock.remote).toHaveBeenLastCalledWith("local", "ollama.pull.start", {
    model: "llama3.1:8b",
  });
  expect(container.textContent).toContain("Downloading llama3.1:8b");
  expect(button("Cancel")).toBeDefined();
});

it("saves a custom port and returns to the default", async () => {
  mock.remote.mockImplementation(async (_machine: string, method: string, params: unknown) => {
    if (method !== "ollama.port.set") return running();
    const { port } = params as { port: number | null };
    return running({ port: port ?? 11434, portCustom: port !== null });
  });
  await render();
  const input = container.querySelector<HTMLInputElement>("input[inputmode], input[type=number]")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  const type = async (value: string) =>
    act(async () => {
      setValue.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect(input.value).toBe("11434");
  expect(button("Save")?.getAttribute("aria-disabled") === "true").toBe(true);
  await type("70000");
  expect(container.textContent).toContain("Enter a port from 1 to 65535.");
  expect(button("Save")?.getAttribute("aria-disabled")).toBe("true");
  await type("12000");
  await act(async () => button("Save")?.click());
  expect(mock.remote).toHaveBeenCalledWith("local", "ollama.port.set", { port: 12000 });
  await act(async () => button("Use default")?.click());
  expect(mock.remote).toHaveBeenLastCalledWith("local", "ollama.port.set", { port: null });
  expect(button("Use default")).toBeUndefined();
});

it("keeps an unsaved model draft across refetch and unrelated actions, retries the exact set, and discards without writing", async () => {
  mock.remote.mockImplementation(async (_machine: string, method: string, params: unknown) => {
    if (method === "ollama.opencode.save") throw new Error("config write failed");
    if (method === "ollama.port.set") return running({ port: 12000, portCustom: true });
    if (method === "ollama.status") return running();
    return running({
      opencode: { config: "ready", models: (params as { models: string[] }).models },
    });
  });
  await render();
  await act(async () => checkbox("gemma:2b")?.click());
  expect(checkbox("gemma:2b")?.checked).toBe(true);
  expect(container.textContent).toContain("Could not save the OpenCode models.");
  expect(button("Retry")).toBeDefined();
  expect(button("Discard")).toBeDefined();

  // Passive refetch ("Check again") preserves the unsaved draft and recovery controls.
  const checkAgain = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Check again"]',
  )!;
  await act(async () => checkAgain.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(checkbox("gemma:2b")?.checked).toBe(true);
  expect(button("Retry")).toBeDefined();
  expect(button("Discard")).toBeDefined();

  // Unrelated action (port change) does not hide or clear the unsaved draft recovery.
  const portInput = container.querySelector<HTMLInputElement>(
    "input[inputmode], input[type=number]",
  )!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(portInput, "12000");
    portInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Save")?.click());
  expect(checkbox("gemma:2b")?.checked).toBe(true);
  expect(button("Retry")).toBeDefined();

  // Retrying unchanged posts the exact unsaved set and clears recovery on success.
  mock.remote.mockImplementation(async (_machine: string, method: string, params: unknown) =>
    method === "ollama.opencode.save"
      ? running({ opencode: { config: "ready", models: (params as { models: string[] }).models } })
      : running(),
  );
  await act(async () => button("Retry")!.click());
  expect(mock.remote).toHaveBeenLastCalledWith("local", "ollama.opencode.save", {
    models: ["qwen3:8b", "gemma:2b"],
  });
  expect(button("Retry")).toBeUndefined();
  expect(button("Discard")).toBeUndefined();
});

it("discards a failed model draft back to the authoritative status without writing", async () => {
  mock.remote.mockImplementation(async (_machine: string, method: string) => {
    if (method === "ollama.opencode.save") throw new Error("disk full");
    return running();
  });
  await render();
  await act(async () => checkbox("gemma:2b")?.click());
  expect(checkbox("gemma:2b")?.checked).toBe(true);
  const saveCallsBeforeDiscard = mock.remote.mock.calls.filter(
    ([, method]) => method === "ollama.opencode.save",
  ).length;
  expect(saveCallsBeforeDiscard).toBe(1);

  await act(async () => button("Discard")!.click());
  expect(checkbox("gemma:2b")?.checked).toBe(false);
  expect(button("Retry")).toBeUndefined();
  expect(button("Discard")).toBeUndefined();
  const saveCallsAfterDiscard = mock.remote.mock.calls.filter(
    ([, method]) => method === "ollama.opencode.save",
  ).length;
  expect(saveCallsAfterDiscard).toBe(1);
});

it("keeps upstream pull error text out of the headline and exposes redacted detail on expansion", async () => {
  mock.remote.mockResolvedValue(
    running({
      pull: {
        model: "qwen3:8b",
        state: "failed",
        completed: 0,
        total: 0,
        error: "pull model manifest: Bearer secret-token-12345 file not found",
      },
    }),
  );
  await render();
  expect(container.textContent).toContain("Could not download qwen3:8b.");
  expect(container.textContent).not.toContain("pull model manifest");
  expect(container.textContent).not.toContain("secret-token-12345");
  const detailsButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
    item.textContent?.includes("Details"),
  );
  expect(detailsButton).toBeDefined();
  await act(async () => detailsButton!.click());
  expect(document.body.textContent).toContain("pull model manifest");
  expect(document.body.textContent).toContain("Bearer <redacted>");
  expect(document.body.textContent).not.toContain("secret-token-12345");
});

it("applies only the user's draft additions and removals to a refreshed model list on Retry", async () => {
  const withThree = (opencodeModels: string[]) =>
    running({
      models: [
        { name: "qwen3:8b", size: 5_000_000_000, parameterSize: "8.2B", chat: true, tools: true },
        { name: "gemma:2b", size: 1_000_000_000, chat: true, tools: false },
        { name: "llama3:8b", size: 4_000_000_000, chat: true, tools: true },
      ],
      opencode: { config: "ready", models: opencodeModels },
    });

  let serverModels = ["qwen3:8b"];
  let failSave = true;
  mock.remote.mockImplementation(async (_machine: string, method: string, params: unknown) => {
    if (method === "ollama.opencode.save") {
      if (failSave) throw new Error("write busy");
      serverModels = (params as { models: string[] }).models;
      return withThree(serverModels);
    }
    return withThree(serverModels);
  });

  await render();
  // User adds gemma:2b while saved is [qwen3:8b]; save fails.
  await act(async () => checkbox("gemma:2b")?.click());
  expect(button("Retry")).toBeDefined();

  // Another client updates saved list to [qwen3:8b, llama3:8b] before refresh.
  serverModels = ["qwen3:8b", "llama3:8b"];
  const checkAgain = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Check again"]',
  )!;
  await act(async () => checkAgain.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(checkbox("qwen3:8b")?.checked).toBe(true);
  expect(checkbox("gemma:2b")?.checked).toBe(true);
  expect(checkbox("llama3:8b")?.checked).toBe(true);

  failSave = false;
  await act(async () => button("Retry")!.click());
  expect(mock.remote).toHaveBeenLastCalledWith("local", "ollama.opencode.save", {
    models: ["qwen3:8b", "llama3:8b", "gemma:2b"],
  });

  // Removal delta: user unchecks gemma:2b (fails), external refresh adds another model, Retry keeps the external model.
  failSave = true;
  await act(async () => checkbox("gemma:2b")?.click());
  expect(button("Retry")).toBeDefined();
  serverModels = ["qwen3:8b", "llama3:8b", "gemma:2b", "mistral:7b"];
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Check again"]')!.click(),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  failSave = false;
  await act(async () => button("Retry")!.click());
  expect(mock.remote).toHaveBeenLastCalledWith("local", "ollama.opencode.save", {
    models: ["qwen3:8b", "llama3:8b", "mistral:7b"],
  });
});

it("keeps Retry and Discard controls visible when Ollama becomes stopped or missing", async () => {
  // Stopped state
  let nextStatus: OllamaStatus = running();
  let failSave = true;
  mock.remote.mockImplementation(async (_machine: string, method: string, params: unknown) => {
    if (method === "ollama.opencode.save") {
      if (failSave) throw new Error("config locked");
      return running({
        runtime: "stopped",
        models: [],
        opencode: { config: "ready", models: (params as { models: string[] }).models },
      });
    }
    return nextStatus;
  });

  await render();
  await act(async () => checkbox("gemma:2b")?.click());
  expect(button("Retry")).toBeDefined();
  expect(button("Discard")).toBeDefined();

  nextStatus = running({ runtime: "stopped", models: [] });
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Check again"]')!.click(),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(container.textContent).toContain("Ollama is installed but not running.");
  expect(button("Retry")).toBeDefined();
  expect(button("Discard")).toBeDefined();

  failSave = false;
  await act(async () => button("Retry")!.click());
  expect(mock.remote).toHaveBeenLastCalledWith("local", "ollama.opencode.save", {
    models: ["qwen3:8b", "gemma:2b"],
  });
  expect(button("Retry")).toBeUndefined();
  expect(button("Discard")).toBeUndefined();

  // Missing state
  act(() => root.unmount());
  root = createRoot(container);
  nextStatus = running();
  failSave = true;
  await render();
  await act(async () => checkbox("gemma:2b")?.click());
  nextStatus = running({ runtime: "missing", models: [] });
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Check again"]')!.click(),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(container.textContent).toContain("Ollama is not installed on this computer.");
  expect(button("Retry")).toBeDefined();
  expect(button("Discard")).toBeDefined();

  const savesBeforeDiscard = mock.remote.mock.calls.filter(
    ([, method]) => method === "ollama.opencode.save",
  ).length;
  await act(async () => button("Discard")!.click());
  expect(button("Retry")).toBeUndefined();
  expect(button("Discard")).toBeUndefined();
  expect(
    mock.remote.mock.calls.filter(([, method]) => method === "ollama.opencode.save").length,
  ).toBe(savesBeforeDiscard);
});
