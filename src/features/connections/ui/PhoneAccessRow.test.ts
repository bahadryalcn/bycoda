// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import type { PhonePairingApi } from "../model/phonePairingTypes";
import type { RemoteMachine } from "../model/protocol";
import { PhoneAccessRow } from "./PhoneAccessRow";

const api = vi.hoisted(() => ({
  access: vi.fn<PhonePairingApi["access"]>(),
  enable: vi.fn<PhonePairingApi["enable"]>(),
  disable: vi.fn<NonNullable<PhonePairingApi["disable"]>>(),
}));
vi.mock("../model/phonePairingApi", () => ({ phonePairingApi: api }));

const local: RemoteMachine = {
  id: "local",
  name: "Local sync",
  localHost: true,
  endpoint: "http://127.0.0.1:3776",
  environmentId: "local-environment",
};
type Listeners = Record<"lan" | "tailscale", MobileAccessStatus["state"]>;
const modes = (step: typeof api.enable | typeof api.disable) =>
  step.mock.calls.map(([, mode]) => mode).sort();

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function render(states: Listeners, lan: Partial<MobileAccessStatus> = {}) {
  api.access.mockImplementation(async (_machine, mode = "lan") => ({
    mode,
    state: states[mode],
    ...(mode === "lan" ? lan : {}),
  }));
  api.enable.mockImplementation(async (_machine, mode = "lan") => ({ mode, state: "ready" }));
  api.disable.mockImplementation(async (_machine, mode = "lan") => ({
    mode,
    state: "setup-required",
  }));
  await act(async () =>
    root.render(createElement(PhoneAccessRow, { machine: local, active: true })),
  );
  return container.querySelector<HTMLButtonElement>('[role="switch"]')!;
}

it("turns the home network and Tailscale on and off together", async () => {
  const toggle = await render({ lan: "setup-required", tailscale: "setup-required" });
  expect(api.enable).not.toHaveBeenCalled();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle.click());
  expect(api.enable.mock.calls.map(([, mode]) => mode)).toEqual(["lan", "tailscale"]);
  expect(container.textContent).toContain("Works at home and away");
  await act(async () => toggle.click());
  expect(modes(api.disable)).toEqual(["lan", "tailscale"]);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

it("works with the home network alone, and shows a warning about it", async () => {
  await render(
    { lan: "ready", tailscale: "unavailable" },
    { networkHint: "Windows treats this network as Public." },
  );
  expect(container.textContent).toContain("Works at home only");
  expect(container.textContent).toContain("Windows treats this network as Public.");
});

it("turns off a listener that is down too, and on again, so it follows the switch later", async () => {
  const toggle = await render({ lan: "ready", tailscale: "unavailable" });
  await act(async () => toggle.click());
  // The Host keeps the choice for each listener; one left on would open when its network returns.
  expect(modes(api.disable)).toEqual(["lan", "tailscale"]);
  await act(async () => toggle.click());
  expect(modes(api.enable)).toEqual(["lan", "tailscale"]);
});

it("offers Tailscale when only the home network was turned on before", async () => {
  await render({ lan: "ready", tailscale: "setup-required" });
  const add = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Use Tailscale too",
  );
  await act(async () => add?.click());
  expect(modes(api.enable)).toEqual(["lan", "tailscale"]);
  expect(container.textContent).toContain("Works at home and away");
});

it.each(["enable", "disable"] as const)(
  "says so when %s fails for one of the two, though the other one changed",
  async (step) => {
    const state = step === "enable" ? "setup-required" : "ready";
    const toggle = await render({ lan: state, tailscale: state });
    const works = api[step].getMockImplementation()!;
    api[step].mockImplementation(async (machine, mode) => {
      if (mode === "tailscale") throw new Error("busy");
      return works(machine, mode);
    });
    await act(async () => toggle.click());
    expect(modes(api[step])).toEqual(["lan", "tailscale"]);
    expect(container.textContent).toContain("Could not change phone access.");
  },
);

it("shows what is really on after turning off failed halfway", async () => {
  const toggle = await render({ lan: "ready", tailscale: "ready" });
  api.disable.mockRejectedValue(new Error("busy"));
  await act(async () => toggle.click());
  expect(container.textContent).toContain("Could not change phone access.");
  expect(api.access).toHaveBeenCalledTimes(4);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});
