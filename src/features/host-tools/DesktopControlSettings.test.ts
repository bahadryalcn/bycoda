// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ request: vi.fn(), helper: vi.fn() }));
vi.mock("./desktopControlClient", () => ({
  desktopControlRequest: mock.request,
  desktopHelperRequest: mock.helper,
}));
import { DesktopControlSettings } from "./DesktopControlSettings";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const config = {
  enabled: false,
  binaryPath: "",
  binarySha256: "",
  allowedApps: [],
  allowPhysicalInput: false,
  permissionMode: "ask",
  allowAllApps: false,
  driver: "agent-desktop",
  version: 0,
};
const state = {
  configuration: config,
  status: {
    installed: false,
    verified: false,
    enabled: false,
    stopped: false,
    active: false,
    upstreamRef: "pinned",
    protocol: "2.5",
  },
};
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
const helper = {
  binaryPath: "/verified/helper.exe",
  binarySha256: "a".repeat(64),
  sourceRef: "pinned",
  protocol: "2.5",
  version: "1.0.2",
  manifestPath: "/verified/manifest.json",
};
beforeEach(() => {
  mock.request.mockReset().mockResolvedValue(state);
  mock.helper.mockReset().mockResolvedValue({ phase: "missing" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
});
async function render() {
  await act(async () => {
    root.render(createElement(DesktopControlSettings));
  });
}
it("shows the single native helper without reordering on a Mac or Linux Host", async () => {
  mock.request.mockResolvedValue({
    ...state,
    configuration: { ...config, driver: "agent-desktop" },
    status: {
      ...state.status,
      capabilities: {
        driver: "agent-desktop",
        byPilot: false,
        providers: { "agent-desktop": true },
      },
    },
  });
  await render();
  expect(container.textContent).toContain("agent-desktop");
  expect(container.textContent).not.toContain("ChatGPT Computer Use");
  expect(container.textContent).not.toContain("Cua Driver");
  expect(container.textContent).not.toContain("ByPilot");
  expect(container.querySelector('[aria-label="Driver"][aria-haspopup="listbox"]')).toBeNull();
  expect(container.querySelector("[aria-keyshortcuts]")).toBeNull();
});

it("shows ByPilot screen guidance on macOS Hosts while keeping agent-desktop without priority reordering", async () => {
  mock.request.mockResolvedValue({
    ...state,
    configuration: { ...config, enabled: true, driver: "agent-desktop" },
    status: {
      ...state.status,
      enabled: true,
      capabilities: {
        driver: "agent-desktop",
        ready: true,
        byPilot: true,
        providers: { "agent-desktop": true },
      },
    },
  });
  await render();
  expect(container.textContent).toContain("agent-desktop");
  expect(container.textContent).not.toContain("ChatGPT Computer Use");
  expect(container.textContent).not.toContain("Cua Driver");
  expect(container.querySelector("[aria-keyshortcuts]")).toBeNull();
  const row = container.querySelector('[data-setting-id="computer-use-bypilot"]');
  expect(row?.textContent).toContain("ByPilot");
  expect(row?.textContent).toContain("Ready");

  await act(() => root.unmount());
  root = createRoot(container);
  mock.request.mockResolvedValue({
    ...state,
    configuration: { ...config, enabled: true, driver: "agent-desktop" },
    status: {
      ...state.status,
      enabled: true,
      capabilities: {
        driver: "agent-desktop",
        ready: true,
        byPilot: false,
        providers: { "agent-desktop": true },
      },
    },
  });
  await render();
  expect(container.querySelector('[data-setting-id="computer-use-bypilot"]')).toBeNull();
  expect(container.textContent).not.toContain("ByPilot");
});

it("reorders the shared tools list by keyboard and saves only on confirmation", async () => {
  const response = {
    ...state,
    configuration: {
      ...config,
      enabled: true,
      allowPhysicalInput: true,
      providerOrder: ["chatgpt", "cua-driver", "agent-desktop"],
    },
    status: {
      ...state.status,
      enabled: true,
      capabilities: {
        providers: { chatgpt: "running", "cua-driver": true, "agent-desktop": false },
      },
    },
  };
  mock.request.mockResolvedValue(response);
  await render();
  expect(container.textContent).toContain("Running");
  expect(container.textContent).toContain("Not installed");
  const grip = container.querySelector<HTMLButtonElement>(
    '[aria-label="Move ChatGPT Computer Use"]',
  )!;
  expect(grip).toBeTruthy();
  expect(container.querySelector('[aria-label*="· Priority"]')).toBeNull();
  grip.focus();
  for (let step = 0; step < 2; step++) {
    await act(async () =>
      grip.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  }
  expect(mock.request.mock.calls.some(([request]) => request.op === "configure")).toBe(false);
  expect(container.textContent!.indexOf("Cua Driver")).toBeLessThan(
    container.textContent!.indexOf("ChatGPT Computer Use"),
  );
  await click("Save");
  expect(mock.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "configure",
      expectedVersion: 0,
      configuration: expect.objectContaining({
        providerOrder: ["cua-driver", "agent-desktop", "chatgpt"],
        enabled: true,
        allowPhysicalInput: true,
      }),
    }),
  );
  await act(async () =>
    root.render(createElement(DesktopControlSettings, { refreshRef: { current: null } })),
  );
  expect(container.querySelector('[aria-label="Move ChatGPT Computer Use"]')).toBeNull();
  expect(container.querySelector('[data-setting-id="computer-use-bypilot"]')).toBeNull();
});

it("ranks only the tools a Mac can run and keeps the saved order complete", async () => {
  mock.request.mockResolvedValue({
    ...state,
    configuration: { ...config, enabled: true, allowPhysicalInput: true },
    status: {
      ...state.status,
      enabled: true,
      capabilities: { providers: { chatgpt: "running", "agent-desktop": true } },
    },
  });
  await render();
  expect(container.textContent).toContain("ChatGPT Computer Use");
  expect(container.textContent).not.toContain("Cua Driver");
  expect(container.textContent).toContain("Running");
  const grip = container.querySelector<HTMLButtonElement>(
    '[aria-label="Move ChatGPT Computer Use"]',
  )!;
  grip.focus();
  await act(async () =>
    grip.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await click("Save");
  expect(mock.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "configure",
      configuration: expect.objectContaining({
        providerOrder: ["agent-desktop", "chatgpt", "cua-driver"],
      }),
    }),
  );
});

it("shows ByPilot screen guidance readiness on Windows Hosts", async () => {
  const providers = { chatgpt: "running" as const, "cua-driver": true, "agent-desktop": true };
  for (const [override, expected] of [
    [{ enabled: true, stopped: false, capabilities: { ready: true, providers } }, "Ready"],
    [{ enabled: true, stopped: false, capabilities: { ready: false, providers } }, "Unavailable"],
    [{ enabled: false, stopped: false, capabilities: { ready: false, providers } }, "Off"],
    [{ enabled: false, stopped: true, capabilities: { ready: false, providers } }, "Off"],
  ] as const) {
    await act(() => root.unmount());
    root = createRoot(container);
    mock.request.mockResolvedValue({
      ...state,
      configuration: { ...config, enabled: override.enabled },
      status: { ...state.status, ...override },
    });
    await render();
    const row = container.querySelector('[data-setting-id="computer-use-bypilot"]');
    expect(row?.textContent).toContain("ByPilot");
    expect(row?.textContent).toContain(expected);
  }
});

it("keeps the known computer status visible during a re-entry read", async () => {
  mock.request.mockResolvedValue({
    ...state,
    configuration: { ...config, enabled: true },
    status: { ...state.status, enabled: true, active: true },
  });
  await render();
  act(() => root.render(null));
  mock.request.mockReturnValueOnce(new Promise(() => {}));
  await render();
  expect(container.textContent).toContain("Running");
  expect(switchState()).toBe("true");
});
it("keeps the switch and hides the mode when embedded in the assistant settings", async () => {
  mock.request.mockResolvedValue({
    ...state,
    configuration: { ...config, enabled: true, permissionMode: "full", allowPhysicalInput: true },
    status: { ...state.status, enabled: true },
  });
  const accessRef = { current: null as null | ((mode: "ask" | "full") => void) };
  const saveRef = { current: null as null | (() => Promise<void>) };
  const refreshRef = { current: null as null | (() => void) };
  await act(async () =>
    root.render(createElement(DesktopControlSettings, { accessRef, saveRef, refreshRef })),
  );
  expect(container.textContent).toContain("Enable computer use");
  expect(container.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  // The assistant access settings own the mode, so the embedded view neither shows nor warns about it.
  expect(container.textContent).not.toContain("Full access");
  expect(container.textContent).toContain("Helper");
  await act(async () => accessRef.current!("ask"));
  await act(async () => saveRef.current!());
  expect(mock.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "configure",
      expectedVersion: 0,
      configuration: expect.objectContaining({ permissionMode: "ask" }),
    }),
  );
});
const helperPrepares = () =>
  mock.helper.mock.calls.filter(([input]) => input.op === "prepare").length;
async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find(
    (node) => node.textContent === label || node.getAttribute("aria-label") === label,
  )!;
  expect(button).toBeTruthy();
  await act(async () => button.click());
}
it("lists approved apps outside full access and saves the mode with the version", async () => {
  await render();
  expect(container.textContent).not.toContain("Approved apps");
  expect(container.textContent).not.toContain("Full access");
  await act(() => root.unmount());
  root = createRoot(container);
  mock.request.mockReset().mockResolvedValue({
    ...state,
    configuration: { ...config, permissionMode: "ask", allowedApps: ["Chrome"], version: 3 },
  });
  await render();
  expect(container.textContent).toContain("Approved apps");
  expect(container.textContent).toContain("Chrome");
  // The mode is shown, not chosen here: the Assistant access settings own it.
  expect(container.textContent).toContain("Ask every time");
  expect(container.querySelector('[aria-label="Permission"]')).toBeNull();
  const opened = vi.fn();
  window.addEventListener("bycoda:open-assistant", opened, { once: true });
  await click("Assistant settings");
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ detail: { tab: "settings" } }));
  expect(mock.request.mock.calls.every(([input]) => input.op === "status")).toBe(true);
  await act(() => root.unmount());
  root = createRoot(container);
  mock.request.mockReset().mockResolvedValue({
    ...state,
    configuration: { ...config, permissionMode: "full", allowedApps: ["Chrome"], version: 4 },
  });
  await render();
  expect(container.textContent).toContain("Full access");
  expect(container.textContent).not.toContain("Approved apps");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Allow physical input"]')!.click(),
  );
  await click("Save");
  const saved = mock.request.mock.calls.filter(([input]) => input.op === "configure").at(-1)?.[0];
  expect(saved).toMatchObject({
    expectedVersion: 4,
    configuration: { permissionMode: "full", allowedApps: ["Chrome"] },
  });
  expect(saved.configuration).not.toHaveProperty("allowAllApps");
});
it("does not observe the desktop or enable an uninstalled helper on mount", async () => {
  await render();
  expect(mock.request).toHaveBeenCalledExactlyOnceWith({ op: "status" });
  expect(container.textContent).toContain("Not installed");
  expect(
    container.querySelector<HTMLButtonElement>('[role="switch"]')?.getAttribute("aria-checked"),
  ).toBe("false");
});
it("distinguishes a verified helper from the saved permission and an ongoing operation", async () => {
  mock.request.mockResolvedValueOnce({
    ...state,
    status: { ...state.status, installed: true, verified: true },
  });
  await render();
  expect(container.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  expect(container.textContent).not.toContain("Running");
  mock.request.mockResolvedValueOnce({
    ...state,
    status: { ...state.status, installed: true, verified: true, enabled: true, active: true },
  });
  await click("Refresh");
  // Another window turned it on: the switch must show it, because it is also the way to stop it.
  expect(switchState()).toBe("true");
  expect(container.textContent).toContain("Running");
});
it("recovers both failed status reads with one retry", async () => {
  mock.request.mockRejectedValueOnce(new Error("Offline"));
  mock.helper.mockRejectedValueOnce(new Error("Offline"));
  await render();
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(container.querySelector('[aria-label="Refresh"]')).toBeNull();
  expect(container.textContent).not.toContain("Could not check the helper.");
  await click("Retry");
  expect(mock.request).toHaveBeenCalledTimes(2);
  expect(mock.helper).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("Enable computer use");
});
it("clears stale status after a failed refresh", async () => {
  mock.request.mockResolvedValueOnce({
    ...state,
    status: { ...state.status, installed: true, verified: true, enabled: true, active: true },
  });
  await render();
  expect(container.textContent).toContain("Running");
  mock.request.mockRejectedValueOnce(new Error("Status failed"));
  mock.helper.mockRejectedValueOnce(new Error("Helper failed"));
  await click("Refresh");
  expect(mock.helper).toHaveBeenCalledTimes(2);
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(container.textContent).not.toContain("Running");
  expect(switchState()).toBe("false");
  expect(container.textContent).toContain("Computer use could not complete this.");
});
async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}
const configures = () => mock.request.mock.calls.filter(([input]) => input.op === "configure");
it.each([false, true])("turns computer use off at once (assistant settings: %s)", async (shell) => {
  const on = { ...config, enabled: true, binaryPath: "/verified/helper.exe", version: 5 };
  mock.request.mockImplementation(async (input) =>
    input.op === "stop"
      ? { ...state, configuration: { ...on, enabled: false, version: 6 } }
      : { ...state, configuration: on },
  );
  mock.helper.mockResolvedValue({ phase: "ready", helper });
  const saveRef = { current: null as null | (() => Promise<void>) };
  await act(async () =>
    root.render(createElement(DesktopControlSettings, shell ? { saveRef } : {})),
  );
  await flush();
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await flush();
  expect(mock.request.mock.calls.map(([input]) => input.op)).toEqual(["status", "stop"]);
  expect(switchState()).toBe("false");
  // One control: nothing else on the page stops or resumes.
  expect(container.textContent).not.toMatch(/Stop computer use|Resume|Stopped/);
});
it("turns computer use on at once when the verified helper is already applied", async () => {
  mock.request.mockImplementation(async (input) =>
    input.op === "configure"
      ? { ...state, configuration: { ...config, enabled: true, version: 1 } }
      : { ...state, configuration: { ...config, binaryPath: "/verified/helper.exe" } },
  );
  mock.helper.mockResolvedValue({ phase: "ready", helper });
  await render();
  await flush();
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await flush();
  expect(configures()).toHaveLength(1);
  expect(configures()[0][0]).toMatchObject({ configuration: { enabled: true } });
});
it("puts the switch back and says why when the immediate change is refused", async () => {
  const on = { ...config, enabled: true, binaryPath: "/verified/helper.exe", version: 5 };
  mock.request.mockImplementation(async (input) => {
    if (input.op === "stop") throw new Error("refused");
    return { ...state, configuration: on };
  });
  mock.helper.mockResolvedValue({ phase: "ready", helper });
  await render();
  await flush();
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await flush();
  expect(container.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});
it("reports unsaved options and pending saves to its parent", async () => {
  const report = vi.fn();
  await act(async () =>
    root.render(createElement(DesktopControlSettings, { onDraftStateChange: report })),
  );
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({ dirty: false, pending: false }),
  );
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true, pending: false }));
  let resolve!: (value: unknown) => void;
  mock.request.mockImplementation((input) =>
    input.op === "configure"
      ? new Promise((done) => {
          resolve = done;
        })
      : Promise.resolve({ ...state, configuration: { ...config, enabled: true, version: 1 } }),
  );
  await click("Save");
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true, pending: true }));
  await act(async () =>
    resolve({ ...state, configuration: { ...config, enabled: true, version: 1 } }),
  );
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({ dirty: false, pending: false }),
  );
  expect(
    [...container.querySelectorAll("button")].some((node) => node.textContent === "Saved"),
  ).toBe(true);
  expect(container.textContent).not.toContain("Computer controls saved.");
});

it("applies unified full access to the draft and persists physical input with the owner save", async () => {
  const accessRef = {
    current: null as null | ((mode: "ask" | "full", preset?: boolean) => void),
  };
  const saveRef = { current: null as null | (() => Promise<void>) };
  const report = vi.fn();
  await act(async () =>
    root.render(
      createElement(DesktopControlSettings, { accessRef, saveRef, onDraftStateChange: report }),
    ),
  );
  expect(mock.request.mock.calls.map(([input]) => input.op)).toEqual(["status"]);
  // A changed standing permission only moves the mode: it never turns computer use on.
  await act(async () => accessRef.current!("ask"));
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({ access: expect.objectContaining({ enabled: config.enabled }) }),
  );
  await act(async () => accessRef.current!("full", true));
  expect(mock.request.mock.calls.map(([input]) => input.op)).toEqual(["status"]);
  expect(report).toHaveBeenLastCalledWith({
    dirty: true,
    pending: false,
    access: { enabled: true, permissionMode: "full", allowPhysicalInput: true },
  });
  await act(async () => saveRef.current!());
  // The Host derives allowAllApps from full mode; it is not a second owner choice.
  expect(mock.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "configure",
      expectedVersion: 0,
      configuration: expect.objectContaining({
        enabled: true,
        permissionMode: "full",
        allowPhysicalInput: true,
      }),
    }),
  );
});
it("does not hold the settings dialog open while the helper prepares on the Host", async () => {
  mock.helper.mockResolvedValue({ phase: "preparing", stage: "building" });
  const report = vi.fn();
  await act(async () =>
    root.render(createElement(DesktopControlSettings, { onDraftStateChange: report })),
  );
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  // The Helper row tells the preparation once; the Enable row does not repeat it.
  expect(container.textContent).toContain("Preparing…");
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true, pending: false }));
});
it("can turn off while a save that turns computer use on is pending", async () => {
  mock.request.mockResolvedValueOnce({
    ...state,
    status: { ...state.status, installed: true, verified: true },
  });
  await render();
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  let resolve!: (value: unknown) => void;
  mock.request.mockImplementation((input) =>
    input.op === "configure"
      ? new Promise((done) => {
          resolve = done;
        })
      : Promise.resolve(state),
  );
  await click("Save");
  await click("Enable computer use");
  expect(mock.request.mock.calls.map(([input]) => input.op)).toContain("stop");
  expect(switchState()).toBe("false");
  await act(async () => resolve(state));
  expect(switchState()).toBe("false");
});
it("ignores an accepted save response arriving after Stop and retains the Stop version and unsaved owner options", async () => {
  const enabled = { ...config, enabled: true, version: 1 };
  mock.request.mockResolvedValueOnce({
    ...state,
    configuration: enabled,
    status: { ...state.status, installed: true, verified: true },
  });
  await render();
  await act(async () => {
    container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1].click();
  });
  let resolve!: (value: unknown) => void;
  mock.request.mockImplementation((input) =>
    input.op === "configure"
      ? new Promise((done) => {
          resolve = done;
        })
      : Promise.resolve({ ...state, configuration: { ...config, version: 2 } }),
  );
  await click("Save");
  await click("Enable computer use");
  await act(async () => resolve({ ...state, configuration: enabled }));
  const switches = container.querySelectorAll('[role="switch"]');
  expect(switches[0].getAttribute("aria-checked")).toBe("false");
  expect(switches[1].getAttribute("aria-checked")).toBe("true");
  mock.request.mockResolvedValue({ ...state, configuration: { ...config, version: 3 } });
  await click("Save");
  expect(
    mock.request.mock.calls.filter(([input]) => input.op === "configure").at(-1)?.[0],
  ).toMatchObject({
    expectedVersion: 2,
    configuration: { enabled: false, allowPhysicalInput: true },
  });
});
it("does not let a save's older fallback status erase the newer Stop receipt", async () => {
  mock.request.mockResolvedValueOnce({
    ...state,
    status: { ...state.status, installed: true, verified: true },
  });
  await render();
  let resolve!: (value: unknown) => void;
  mock.request.mockImplementation((input) =>
    input.op === "configure"
      ? Promise.resolve({ ...state, configuration: { ...config, enabled: true, version: 1 } })
      : input.op === "stop"
        ? Promise.resolve({ ...state, configuration: { ...config, version: 2 } })
        : new Promise((done) => {
            resolve = done;
          }),
  );
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await click("Save");
  await click("Enable computer use");
  await act(async () =>
    resolve({
      ...state,
      status: { ...state.status, installed: true, verified: true, enabled: true, active: true },
    }),
  );
  expect(container.textContent).not.toContain("Running");
  expect(switchState()).toBe("false");
});
it("refreshes status without overwriting an unsaved enable choice or adopting another writer's configuration version", async () => {
  await render();
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[role="switch"]')!.click();
  });
  mock.request.mockResolvedValue({ ...state, configuration: { ...config, version: 9 } });
  await click("Refresh");
  expect(container.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  await click("Save");
  expect(
    mock.request.mock.calls.filter(([input]) => input.op === "configure").at(-1)?.[0],
  ).toMatchObject({ expectedVersion: 0, configuration: { enabled: true } });
});
it("prepares a missing helper once when computer use is switched on, and never enables control", async () => {
  await render();
  expect(helperPrepares()).toBe(0);
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await flush();
  expect(helperPrepares()).toBe(1);
  expect(container.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  expect(mock.request.mock.calls.map(([input]) => input.op)).not.toContain("configure");
  expect(container.textContent).toContain("Not installed");
  await flush();
  expect(helperPrepares()).toBe(1);
});
it("applies an already prepared verified helper without preparing again", async () => {
  mock.request.mockResolvedValue({
    ...state,
    configuration: { ...config, enabled: true, version: 1 },
  });
  mock.helper.mockResolvedValue({ phase: "ready", helper });
  await render();
  await flush();
  expect(helperPrepares()).toBe(0);
  expect(mock.request.mock.calls.map(([input]) => input.op)).not.toContain("configure");
  expect(container.textContent).toContain("Ready");
});
it("registers the shell save and hides the local Save when a saveRef is supplied", async () => {
  const saveRef: { current: (() => Promise<void>) | null } = { current: null };
  await act(async () => root.render(createElement(DesktopControlSettings, { saveRef })));
  expect(typeof saveRef.current).toBe("function");
  expect(container.textContent).not.toContain("Save");
  expect(container.textContent).not.toContain("save separately");
  await act(async () =>
    container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1].click(),
  );
  await act(() => saveRef.current!());
  // The save is followed by a status refresh, so the configure request is not the last call.
  expect(mock.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "configure",
      expectedVersion: 0,
      configuration: expect.objectContaining({ allowPhysicalInput: true, enabled: false }),
    }),
  );
});
it("makes the shell save throw on refusal and keeps the owner's unsaved choice", async () => {
  const saveRef: { current: (() => Promise<void>) | null } = { current: null };
  await act(async () => root.render(createElement(DesktopControlSettings, { saveRef })));
  await act(async () =>
    container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1].click(),
  );
  mock.request.mockRejectedValueOnce(new Error("Desktop settings changed; reload before saving."));
  let failure: unknown;
  await act(async () => {
    try {
      await saveRef.current!();
    } catch (cause) {
      failure = cause;
    }
  });
  expect(String(failure)).toContain("Desktop settings changed");
  expect(container.querySelectorAll('[role="switch"]')[1].getAttribute("aria-checked")).toBe(
    "true",
  );
});

const badgeText = () =>
  [...container.querySelectorAll("span")]
    .filter((node) => !node.children.length || node.hasAttribute("data-status"))
    .map((node) => node.textContent)
    .filter((text) => ["Running", "Stopped", "Turns on when saved"].includes(text ?? ""));
const switchState = () => container.querySelector('[role="switch"]')?.getAttribute("aria-checked");
it("shows only the switch while off, and says when the shell save will turn it on", async () => {
  mock.helper.mockResolvedValue({ phase: "ready", helper });
  const saveRef = { current: null as null | (() => Promise<void>) };
  await act(async () => root.render(createElement(DesktopControlSettings, { saveRef })));
  // The switch itself says off; no badge repeats it.
  expect(switchState()).toBe("false");
  expect(badgeText()).toEqual([]);
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await flush();
  expect(switchState()).toBe("true");
  expect(badgeText()).toEqual(["Turns on when saved"]);
  expect(mock.request.mock.calls.map(([input]) => input.op)).toEqual(["status"]);
  // Nothing reached the Host yet, so switching back is only a draft edit.
  await act(async () => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(switchState()).toBe("false");
  expect(mock.request.mock.calls.map(([input]) => input.op)).toEqual(["status"]);
});
it("separates an idle switch-on from Running", async () => {
  const enabled = { ...config, enabled: true, version: 1 };
  mock.helper.mockResolvedValue({ phase: "ready", helper });
  mock.request.mockResolvedValue({
    ...state,
    configuration: enabled,
    status: { ...state.status, installed: true, verified: true, enabled: true },
  });
  await render();
  await flush();
  expect(switchState()).toBe("true");
  expect(badgeText()).toEqual([]);
  await act(() => root.unmount());
  root = createRoot(container);
  mock.request.mockResolvedValue({
    ...state,
    configuration: enabled,
    status: { ...state.status, installed: true, verified: true, enabled: true, active: true },
  });
  await render();
  await flush();
  expect(switchState()).toBe("true");
  expect(badgeText()).toEqual(["Running"]);
});
it("turns on again with the switch after an emergency stop", async () => {
  const stopped = { ...config, binaryPath: "/verified/helper.exe", version: 7 };
  mock.helper.mockResolvedValue({ phase: "ready", helper });
  mock.request.mockImplementation(async (input) =>
    input.op === "configure"
      ? { ...state, configuration: { ...stopped, enabled: true, version: 8 } }
      : { ...state, configuration: stopped, status: { ...state.status, stopped: true } },
  );
  await render();
  await flush();
  expect(switchState()).toBe("false");
  expect(badgeText()).toEqual([]);
  await click("Enable computer use");
  await flush();
  expect(configures()[0][0]).toMatchObject({
    expectedVersion: 7,
    configuration: { enabled: true },
  });
  expect(switchState()).toBe("true");
});
