// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ remote: vi.fn() }));
vi.mock("../../connections/model/connections", () => ({ remoteRequest: mock.remote }));
import { readRemoteMcpStatus, type RemoteMcpStatus } from "../model/externalMcp";
import { ExternalMcpRemoteAccess } from "./ExternalMcpRemoteAccess";

const machine = {
  id: "synthetic-host",
  endpoint: "http://127.0.0.1:1",
  environmentId: "synthetic",
  name: "Fixture",
};
const PUBLIC_URL = "https://remote-fixture.trycloudflare.com/mcp";
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  mock.remote.mockReset();
  vi.unstubAllGlobals();
});

async function render(status: RemoteMcpStatus | undefined, onChange = vi.fn()) {
  await act(async () =>
    root.render(createElement(ExternalMcpRemoteAccess, { machine, status, onChange })),
  );
  return onChange;
}
const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!;

it("turns remote access on through the owner RPC and shows the public address to copy", async () => {
  mock.remote.mockResolvedValue({ enabled: true, urls: [PUBLIC_URL] });
  const onChange = await render({ enabled: false, urls: [] });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(container.textContent).not.toContain(PUBLIC_URL);
  await act(async () => toggle().click());
  expect(mock.remote).toHaveBeenCalledWith("synthetic-host", "mcp.remote.set", { enabled: true });
  expect(onChange).toHaveBeenCalledWith({ enabled: true, urls: [PUBLIC_URL] });
  await render({ enabled: true, urls: [PUBLIC_URL] });
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(container.textContent).toContain(PUBLIC_URL);
  expect(
    [...container.querySelectorAll("button")].some(
      (button) => button.getAttribute("aria-label") === "Copy public MCP address",
    ),
  ).toBe(true);
});

it("says so when no public tunnel is running", async () => {
  await render({ enabled: true, urls: [] });
  expect(container.textContent).toContain("No public tunnel is running for this computer.");
});

it("keeps the setting and reports a failed change", async () => {
  mock.remote.mockRejectedValue(new Error("offline"));
  const onChange = await render({ enabled: false, urls: [] });
  await act(async () => toggle().click());
  expect(onChange).not.toHaveBeenCalled();
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(container.textContent).toContain("Remote MCP access could not be changed.");
});

it("disables the switch when the Host did not report the setting", async () => {
  await render(undefined);
  expect(toggle().disabled).toBe(true);
  expect(container.textContent).toContain("Remote MCP access is unavailable.");
});

it("reads only well-formed statuses and https addresses", () => {
  expect(readRemoteMcpStatus({ enabled: true, urls: [PUBLIC_URL, "http://a/mcp", 1] })).toEqual({
    enabled: true,
    urls: [PUBLIC_URL],
  });
  for (const value of [undefined, null, "on", { enabled: "yes", urls: [] }, { enabled: true }])
    expect(readRemoteMcpStatus(value)).toBeUndefined();
});
