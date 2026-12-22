// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tunnelAccessApi } from "../model/tunnelAccess";
import type { RemoteMachine } from "../model/protocol";
import { TunnelAccessRow } from "./TunnelAccessRow";

vi.mock("../model/tunnelAccess", () => ({
  tunnelAccessApi: { status: vi.fn(), setEnabled: vi.fn() },
}));

const machine = { id: "local", environmentId: "env" } as RemoteMachine;
let root: Root;
let container: HTMLDivElement;
const toggle = () => container.querySelector<HTMLElement>('[role="switch"]');
const mount = () =>
  act(async () => root.render(createElement(TunnelAccessRow, { machine, active: true })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(tunnelAccessApi.status).mockResolvedValue({ enabled: true });
  vi.mocked(tunnelAccessApi.setEnabled).mockResolvedValue({ enabled: false });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("shows the Host's setting and turns it off", async () => {
  await mount();
  expect(toggle()?.getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle()!.click());
  expect(tunnelAccessApi.setEnabled).toHaveBeenCalledWith(machine, false);
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
});

it("is hidden on a Host without the setting", async () => {
  vi.mocked(tunnelAccessApi.status).mockRejectedValue(new Error("Unsupported host method"));
  await mount();
  expect(container.textContent).toBe("");
});
