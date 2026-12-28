// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  local: vi.fn(),
  remote: vi.fn(),
  catalog: vi.fn(),
  probe: vi.fn(),
  machine: vi.fn(),
}));
vi.mock("../../connections/model/localHost", () => ({ localHostRequest: mock.local }));
vi.mock("../../connections/model/hostFeatureClient", () => ({ hostFeatureRequest: mock.remote }));
vi.mock("../../connections/model/connections", () => ({
  knownRemoteMachine: mock.machine,
  useRemoteMachines: () => ({ machines: [], loaded: true, loading: false, refresh: () => {} }),
}));
vi.mock("../../../integrations/harness/providers/generic-acp/genericAcpAdapter", () => ({
  refreshGenericAcpCatalog: mock.catalog,
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  probeHarnessAvailability: mock.probe,
}));
import { GenericAcpSettings } from "./GenericAcpSettings";
import { setLanguagePreference } from "../../../shared/i18n";

const config = {
  id: "test-agent",
  name: "Test agent",
  command: "C:/agent.exe",
  args: ["--acp"],
  envKeys: ["API_KEY"],
  authMethodId: "browser",
  contextWindow: 32000,
};
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mock.local.mockResolvedValue([config]);
  mock.remote.mockResolvedValue([config]);
  mock.machine.mockReturnValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function render(cwd = "C:/project") {
  await act(async () => root.render(createElement(GenericAcpSettings, { cwd })));
}
function button(text: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === text,
  )!;
}

it("keeps every advanced value when editing and saves on the selected host without overwriting stored environment", async () => {
  const cwd = "remote://host-one/project";
  await render(cwd);
  expect(container.textContent).toContain("Target computer: Remote computer.");
  expect(container.textContent).not.toContain("host-one");
  act(() => button("Edit").click());
  expect(container.querySelector("#acp-agent-form-disclosure h3")?.textContent).toBe("Edit agent");
  expect([...container.querySelectorAll("input")].map((input) => input.value)).toEqual([
    config.id,
    config.name,
    config.command,
    "",
    "browser",
    "32000",
  ]);
  expect(container.querySelector("textarea")?.value).toBe('["--acp"]');
  expect(container.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("");
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  const { envKeys: _keys, ...saved } = config;
  expect(mock.remote).toHaveBeenCalledWith(cwd, "generic-acp-v1", "generic_acp_save", {
    config: saved,
  });
  expect(mock.local).not.toHaveBeenCalled();
  expect(mock.catalog).not.toHaveBeenCalled();
  expect(mock.probe).not.toHaveBeenCalled();
  expect(container.textContent).toContain("ACP agent saved on the target computer.");
  expect(container.querySelector("input")?.value).toBe("");
});

it("retains the form after a failed save and allows retry", async () => {
  await render();
  act(() => button("Edit").click());
  mock.local.mockImplementation(async (command) => {
    if (command === "generic_acp_save") throw new Error("Host save failed");
    return [config];
  });
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not save the ACP agent.",
  );
  // A short plain reason reads under the title instead of behind Details.
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Host save failed");
  expect(container.querySelector("#acp-agent-form-disclosure h3")?.textContent).toBe("Edit agent");
  expect(container.querySelector("input")?.value).toBe(config.id);
  expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  expect(container.textContent).not.toContain("ACP agent saved on the target computer.");
  mock.local.mockResolvedValue([config]);
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(container.textContent).toContain("ACP agent saved on the target computer.");
  expect(container.querySelector("input")?.value).toBe("");
});

// Browsers compile `pattern` with the v flag and silently skip the check when it does not parse.
it("gives the agent id a pattern browsers can enforce", async () => {
  await render();
  const input = container.querySelector<HTMLInputElement>('input[placeholder="my-agent"]')!;
  const pattern = new RegExp(`^(?:${input.pattern})$`, "v");
  expect(pattern.test("my-agent_1.0")).toBe(true);
  expect(pattern.test("my agent")).toBe(false);
});

it("focuses the visible agent form from the Add agent action", async () => {
  await render();
  act(() => button("Add agent").click());
  expect(document.activeElement).toBe(container.querySelector("input"));
});

it("does not show an empty list before loading finishes or replace a new machine's list with a late response", async () => {
  let resolveOld!: (value: (typeof config)[]) => void;
  mock.remote.mockImplementation((cwd) =>
    cwd.includes("old-host")
      ? new Promise((resolve) => {
          resolveOld = resolve;
        })
      : Promise.resolve([]),
  );
  await render("remote://old-host/project");
  expect(container.textContent).toContain("Loading ACP agents…");
  expect(button("Save agent").disabled).toBe(true);
  await render("remote://new-host/project");
  await act(async () => resolveOld([config]));
  expect(container.textContent).toContain("Target computer: Remote computer.");
  expect(container.textContent).not.toContain("new-host");
  expect(container.textContent).toContain("No ACP agents configured");
  expect(container.textContent).not.toContain(config.name);
});

it("names the remote machine in the scope line instead of its environment id", async () => {
  mock.machine.mockImplementation((environmentId: string) =>
    environmentId === "host-one" ? { name: "Studio Mac" } : undefined,
  );
  await render("remote://host-one/project");
  expect(container.textContent).toContain("Target computer: Studio Mac.");
  expect(container.textContent).not.toContain("host-one");
});

it("shows a load failure reason without a raw Error prefix", async () => {
  mock.local.mockRejectedValue(new Error("Host offline"));
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load the ACP agents.",
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Host offline");
  expect(document.body.textContent).not.toContain("Error: Host offline");
});

it("keeps the agent form draft and focuses its first field when adding", async () => {
  await render();
  act(() => button("Edit").click());
  await act(async () => {
    button("Add agent").click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  const field = container.querySelector<HTMLInputElement>("#acp-agent-form-disclosure input")!;
  expect(field.value).toBe(config.id);
  expect(document.activeElement).toBe(field);
});

it.each([false, true])(
  "reports removal outcome independently of a later refresh failure (%s)",
  async (removed) => {
    await render();
    let now = 1000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    let reject!: (reason: Error) => void;
    mock.local.mockImplementation(async (command) => {
      if (command === "generic_acp_remove") {
        if (!removed)
          return new Promise((_resolve, fail) => {
            reject = fail;
          });
        return;
      }
      if (removed && command === "generic_acp_list") throw new Error("List refresh failed");
      return [config];
    });
    try {
      await act(async () => button("Remove").click());
      now += 400;
      await act(async () => button("Confirm delete").click());
      if (!removed) {
        expect(container.querySelector('[data-state="pending"]')).not.toBeNull();
        await act(async () => reject(new Error("Remove failed")));
        expect(container.querySelector('[data-state="error"]')).not.toBeNull();
        expect(container.querySelector('[data-state="done"]')).toBeNull();
        expect(container.querySelector('[role="alert"]')?.textContent).toContain("Remove failed");
      } else {
        expect(container.querySelector('[data-state="done"]')?.textContent).toContain("Removed");
        expect(container.querySelector('[role="alert"]')?.textContent).toContain(
          "List refresh failed",
        );
      }
    } finally {
      clock.mockRestore();
    }
  },
);

it("retains install cancellation across a language change for the original operation", async () => {
  let finish!: () => void;
  mock.local.mockImplementation((command) => {
    if (command === "generic_acp_registry")
      return Promise.resolve([
        {
          id: "test-install",
          name: "Fixture agent",
          version: "1.2.3",
          description: "Fixture only",
          package: "fixture-agent@1.2.3",
          args: [],
          supported: true,
        },
      ]);
    if (command === "generic_acp_install")
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    if (command === "generic_acp_cancel_install") return Promise.resolve();
    return Promise.resolve([config]);
  });
  await render();
  await act(async () =>
    container.querySelector<HTMLElement>("#setting-acp-registry summary")!.click(),
  );
  await vi.waitFor(() => expect(button("Install fixture-agent@1.2.3")).toBeDefined());
  await act(async () => button("Install fixture-agent@1.2.3").click());
  expect(button("Stop installation")).toBeDefined();
  try {
    await act(async () => {
      await setLanguagePreference("tr");
    });
    const cancel = button("Kurulumu durdur");
    expect(cancel).toBeDefined();
    await act(async () => cancel.click());
    expect(mock.local).toHaveBeenCalledWith(
      "generic_acp_cancel_install",
      { id: "test-install" },
      true,
    );
    expect(
      mock.local.mock.calls.filter(([command]) => command === "generic_acp_install"),
    ).toHaveLength(1);
  } finally {
    await act(async () => {
      finish();
      await setLanguagePreference("en");
    });
  }
});

it("reports no failure for an installation the user stopped", async () => {
  let reject!: (reason: Error) => void;
  mock.local.mockImplementation((command) => {
    if (command === "generic_acp_registry")
      return Promise.resolve([
        {
          id: "test-install",
          name: "Fixture",
          version: "1.2.3",
          description: "Fixture agent",
          package: "fixture-agent@1.2.3",
          supported: true,
        },
      ]);
    if (command === "generic_acp_install")
      return new Promise((_, fail) => {
        reject = fail;
      });
    if (command === "generic_acp_cancel_install") return Promise.resolve();
    return Promise.resolve([config]);
  });
  await render();
  await act(async () =>
    container.querySelector<HTMLElement>("#setting-acp-registry summary")!.click(),
  );
  await vi.waitFor(() => expect(button("Install fixture-agent@1.2.3")).toBeDefined());
  await act(async () => button("Install fixture-agent@1.2.3").click());
  await act(async () => button("Stop installation").click());
  await act(async () => reject(new Error("installation cancelled")));
  expect(container.textContent).not.toContain("Could not install the ACP agent.");
});

it("keeps the status line mounted through a reload so the agent list does not move", async () => {
  await render();
  const status = container.querySelector<HTMLElement>("[data-acp-status]")!;
  let finish!: (value: (typeof config)[]) => void;
  mock.local.mockImplementation((command) =>
    command === "generic_acp_list"
      ? new Promise<(typeof config)[]>((resolve) => {
          finish = resolve;
        })
      : Promise.resolve([config]),
  );
  // The reload request starts after the (empty) action settles, so let that microtask run.
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Reload agents"]')!.click(),
  );
  expect(container.querySelector("[data-acp-status]")).toBe(status);
  expect(status.textContent).toContain("Loading ACP agents…");
  await act(async () => finish([config]));
  expect(container.querySelector("[data-acp-status]")).toBe(status);
  expect(status.textContent).toBe("");
  expect(container.textContent).toContain(config.name);
});
