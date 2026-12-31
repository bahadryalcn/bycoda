// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Providers page against the real CLI-availability store: only the Host's binary resolvers are
 * faked, so a provider that never answers, fails, answers late or sits on an offline computer plays
 * out through the real probe, deadlines and page.
 */
const resolve = vi.hoisted(() => vi.fn<(id: string) => Promise<{ path: string }>>());
const notInstalled = (id: string) =>
  Promise.reject(
    new Error(
      `${id} is not installed on this host or is missing from its PATH. Install its native CLI or standard npm package.`,
    ),
  );

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
  convertFileSrc: (path: string) => path,
  isTauri: () => false,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));
vi.mock("../../../integrations/harness/core/child", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../integrations/harness/core/child")>();
  return {
    ...original,
    resolveClaudeBinary: () => resolve("claude"),
    resolveCodexBinary: () => resolve("codex"),
    resolveCursorBinary: () => resolve("cursor"),
    resolveFxBinary: () => resolve("fx"),
    resolveGrokBinary: () => resolve("grok"),
    resolveHermesBinary: () => resolve("hermes"),
    resolveOmpBinary: () => resolve("omp"),
    resolveOpenCodeBinary: () => resolve("opencode"),
    resolvePiBinary: () => resolve("pi"),
    resolveAntigravityBinary: () => resolve("antigravity"),
    invokeProviderCommand: (command: string) =>
      command === "generic_acp_list" ? Promise.resolve([]) : Promise.reject(new Error(command)),
  };
});
vi.mock("../../../integrations/harness/core/registry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../integrations/harness/core/registry")>()),
  isLiveHarness: () => true,
}));

type Harness = Awaited<ReturnType<typeof load>>;

async function load() {
  vi.resetModules();
  const react = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const { ProvidersPage } = await import("./ProviderSettings");
  const availability = await import("../../../integrations/harness/core/availability");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mount = () =>
    react.act(async () =>
      root.render(
        react.createElement(
          QueryClientProvider,
          { client: queryClient },
          react.createElement(ProvidersPage, { cwd: "/repo" }),
        ),
      ),
    );
  const unmount = () => react.act(async () => root.render(null));
  const advance = (ms: number) => react.act(() => vi.advanceTimersByTimeAsync(ms));
  return { act: react.act, availability, container, mount, unmount, advance, root, queryClient };
}

let current: Harness | undefined;
const rowFor = (container: HTMLElement, title: string) =>
  [...container.querySelectorAll<HTMLElement>(".provider-cli-item")].find((row) =>
    row.textContent?.includes(title),
  );
const buttonNamed = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === name,
  );
/** The Retry beside the "Could not check: …" notice; other Retry buttons belong to other groups. */
const retryOfUncheckedNotice = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) =>
      button.textContent?.trim() === "Retry" &&
      button.parentElement?.parentElement?.textContent?.includes("Could not check: Codex"),
  );
const tabNamed = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (tab) => tab.textContent?.trim() === name,
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  localStorage.clear();
  resolve.mockReset();
  resolve.mockImplementation((id) =>
    id === "claude" ? Promise.resolve({ path: id }) : notInstalled(id),
  );
});
afterEach(async () => {
  if (current) {
    await current.act(async () => current?.root.unmount());
    current.queryClient.clear();
    current.container.remove();
    current = undefined;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Providers page while CLI checks are slow, failing or offline", () => {
  it("keeps the verified picker state and retries the failed provider in place", async () => {
    current = await load();
    const { container, mount, advance, act } = current;
    await mount();
    await advance(50);
    const original = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === "bycoda.hiddenPickerProviders") throw new Error("Storage full");
      original.call(this, key, value);
    });
    const list = container.querySelector<HTMLElement>(".provider-cli-selector")!;
    const toggle = rowFor(container, "Claude Code")!.querySelector<HTMLButtonElement>(
      '[role="switch"]',
    )!;
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(list.textContent).toContain("Could not save this change. It was not applied.");
    await act(async () => tabNamed(container, "Defaults")!.click());
    expect(list.closest("[hidden]")).not.toBeNull();
    await act(async () => tabNamed(container, "Providers")!.click());
    write.mockRestore();
    await act(async () => buttonNamed(list, "Retry")!.click());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem("bycoda.hiddenPickerProviders")).toContain("claude");
    expect(buttonNamed(list, "Retry")).toBeUndefined();
  });

  it("shows the page at once and names a stalled provider without duplicating Check all", async () => {
    resolve.mockImplementation((id) => {
      if (id === "claude") return Promise.resolve({ path: id });
      return id === "codex" ? new Promise(() => undefined) : notInstalled(id);
    });
    current = await load();
    const { container, mount, advance, act } = current;
    await mount();
    await advance(50);

    // The page is there, not a skeleton: tabs, the CLI group and the provider list.
    expect(container.querySelector('[role="tab"]')).not.toBeNull();
    expect(container.querySelector(".provider-cli-selector")).not.toBeNull();
    expect(container.textContent).toContain("CLI");
    // Claude answered and reads normally; Codex is still being checked; neither is "missing".
    expect(rowFor(container, "Codex")?.textContent).toContain("Checking CLI…");
    expect(rowFor(container, "Codex")?.textContent).not.toContain("Not installed");
    expect(rowFor(container, "Claude Code")?.textContent).not.toContain("Checking CLI…");
    // Nothing that depends on the installed set is offered yet: no provider is picked or
    // listed as installed, and the Defaults tab keeps its own placeholder.
    expect(container.querySelector('[data-setting-id="cli-path-claude"]')).toBeNull();

    // Past the call deadline the first round ends: Codex is "not checked", the rest is final.
    await advance(10_000);
    expect(rowFor(container, "Codex")?.textContent).toContain("Not checked");
    expect(container.querySelector('[data-setting-id="cli-path-claude"]')).not.toBeNull();
    expect(container.textContent).toContain("Could not check: Codex");
    expect(retryOfUncheckedNotice(container)).toBeUndefined();
    // A provider the Host answered "not installed" for is shown as before.
    expect(rowFor(container, "Cursor")?.textContent).toContain("Not installed");
    await act(async () => tabNamed(container, "Defaults")!.click());
    // Defaults probes the installed set again on mount.
    await advance(10_000);
    expect(buttonNamed(container, "Check all")).toBeUndefined();
    resolve.mockImplementation((id) => Promise.resolve({ path: id }));
    await act(async () => retryOfUncheckedNotice(container)!.click());
    await advance(50);
    expect(container.textContent).not.toContain("Could not check: Codex");
  }, 15_000);

  it("recovers a failed check with Check all without a reload", async () => {
    let reachable = false;
    resolve.mockImplementation((id) => {
      if (id === "claude") return Promise.resolve({ path: id });
      if (id === "codex")
        return reachable
          ? Promise.resolve({ path: id })
          : Promise.reject(new Error("Host is unreachable"));
      return notInstalled(id);
    });
    current = await load();
    const { container, mount, advance, act } = current;
    await mount();
    await advance(50);
    expect(container.textContent).toContain("Could not check: Codex");

    reachable = true;
    await act(async () => buttonNamed(container, "Check all")!.click());
    await advance(50);
    expect(container.textContent).not.toContain("Could not check: Codex");
    expect(rowFor(container, "Codex")?.textContent).not.toContain("Not checked");
    expect(rowFor(container, "Codex")?.querySelector('[role="switch"]')).not.toBeNull();
  });

  it("keeps what the owner typed when a slow check answers late", async () => {
    // Other parts of the page also resolve Codex, so every pending call is answered together.
    const answers: (() => void)[] = [];
    resolve.mockImplementation((id) => {
      if (id === "claude") return Promise.resolve({ path: id });
      if (id !== "codex") return notInstalled(id);
      return new Promise((done) => {
        answers.push(() => done({ path: id }));
      });
    });
    current = await load();
    const { container, mount, advance, act } = current;
    await mount();
    await advance(50);
    expect(container.querySelector('[data-setting-id="cli-path-claude"]')).toBeNull();
    // The owner opens Codex while its check is out and types a CLI path.
    await act(async () => rowFor(container, "Codex")!.querySelector("button")!.click());
    expect(container.querySelector('[data-setting-id="cli-path-codex"]')).not.toBeNull();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Show Codex CLI details"]')!.click(),
    );
    await act(async () => buttonNamed(document.body, "Edit path")!.click());
    const field = document.body.querySelector<HTMLInputElement>("#codex-binary-path")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field,
        "D:\\tools\\codex.exe",
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(field.value).toBe("D:\\tools\\codex.exe");

    await act(async () => answers.forEach((answer) => answer()));
    await advance(50);
    // The late answer updates the row; the open provider, the dialog and the typed path stay.
    expect(rowFor(container, "Codex")?.textContent).not.toContain("Checking CLI…");
    expect(document.body.querySelector<HTMLInputElement>("#codex-binary-path")).toBe(field);
    expect(field.value).toBe("D:\\tools\\codex.exe");
    expect(rowFor(container, "Codex")?.querySelector("button")?.getAttribute("aria-current")).toBe(
      "true",
    );
  });

  it("keeps the Defaults tab from mounting, and saves nothing, until the first checks end", async () => {
    resolve.mockImplementation((id) =>
      id === "claude" ? Promise.resolve({ path: id }) : new Promise(() => undefined),
    );
    current = await load();
    const { container, mount, advance, act } = current;
    const writes = vi.spyOn(Storage.prototype, "setItem");
    await mount();
    await act(async () => tabNamed(container, "Defaults")!.click());
    await advance(50);
    // Its placeholder stands in; the editor that saves "All providers" is not mounted.
    expect(container.querySelector('[data-setting-id="models-chat"]')).toBeNull();
    expect(container.querySelector("[data-settings-page-loading]")).not.toBeNull();
    expect(writes).not.toHaveBeenCalled();

    await advance(10_000);
    expect(container.querySelector('[data-setting-id="models-chat"]')).not.toBeNull();
    expect(container.textContent).toContain("Could not check:");
  });

  it("survives closing and reopening while checks run, with one probe, not two", async () => {
    // Other parts of the page also resolve Codex, so every pending call is answered together.
    const answers: (() => void)[] = [];
    resolve.mockImplementation((id) => {
      if (id === "claude") return Promise.resolve({ path: id });
      if (id !== "codex") return notInstalled(id);
      return new Promise((done) => {
        answers.push(() => done({ path: id }));
      });
    });
    current = await load();
    const { container, mount, unmount, advance, act } = current;
    await mount();
    await advance(50);
    await unmount();
    expect(container.querySelector(".provider-cli-selector")).toBeNull();
    await mount();
    await advance(50);
    expect(rowFor(container, "Codex")?.textContent).toContain("Checking CLI…");

    await act(async () => answers.forEach((answer) => answer()));
    await advance(50);
    expect(rowFor(container, "Codex")?.textContent).not.toContain("Checking CLI…");
    expect(container.querySelector('[data-setting-id="cli-path-claude"]')).not.toBeNull();
    // The first probe kept running across the close; the reopen did not start another.
    expect(resolve.mock.calls.filter(([id]) => id === "codex")).toHaveLength(1);
  });

  it("still shows the page when the whole computer is offline", async () => {
    resolve.mockImplementation(() => Promise.reject(new Error("Host is unreachable")));
    current = await load();
    const { container, mount, advance, act } = current;
    await mount();
    await advance(50);
    expect(container.querySelector(".provider-cli-selector")).not.toBeNull();
    expect(container.textContent).toContain("Could not check:");
    // Nothing is called missing, and the page has no provider it could wrongly open.
    expect(container.textContent).not.toContain("Not installed");
    expect(container.textContent).not.toContain("Available to install");
    expect(rowFor(container, "Claude Code")?.textContent).toContain("Not checked");
    // The other tabs still open once the first round ended.
    await act(async () => tabNamed(container, "Defaults")!.click());
    await advance(50);
    expect(container.querySelector('[data-setting-id="models-chat"]')).not.toBeNull();
  });
});
