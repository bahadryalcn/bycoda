// @vitest-environment happy-dom
// The app-level card for a session's MCP sign-in request: who asked, until when, and the two
// answers; while the provider's page is open it only offers to stop.
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { McpSignInRequests as State } from "../hooks/useMcpSignInRequests";
import type { McpSignInEntry } from "../model/mcpDeviceSignIn";

const mock = vi.hoisted(() => ({ state: undefined as unknown as State }));
vi.mock("../hooks/useMcpSignInRequests", () => ({ useMcpSignInRequests: () => mock.state }));
import { toast, ToastRegion } from "../../../shared/ui/ToastRegion";
import { McpSignInRequests } from "./McpSignInRequests";

const ENTRY: McpSignInEntry = {
  id: "7c4b1f0e-2f61-4c0b-9d7e-3f3a1d2c5b6a",
  server: "linear",
  projectId: "host-project",
  projectName: "Web",
  sessionId: "session-1",
  sessionTitle: "Fix the sign-in",
  createdAt: 1,
  expiresAt: Date.UTC(2026, 11, 9, 12, 30),
  host: { machineId: "local", environmentId: "local-env", local: true },
};

let unmount = async () => {};
async function render(state: Partial<State>) {
  mock.state = {
    requests: [ENTRY],
    dismissing: "",
    signIn: vi.fn(async () => {}),
    dismiss: vi.fn(async () => {}),
    cancel: vi.fn(),
    ...state,
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(Fragment, null, createElement(ToastRegion), createElement(McpSignInRequests)),
    ),
  );
  unmount = async () => {
    await act(async () => {
      toast.dismissAll();
      root.unmount();
    });
    container.remove();
  };
}
const section = () => document.querySelector<HTMLElement>('section[aria-label="MCP sign-in"]');
const button = (name: string) =>
  [...(section()?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent?.trim() === name,
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(async () => {
  await unmount();
  unmount = async () => {};
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("names the server, the project and the session, and answers with Sign in or Decline on all devices", async () => {
  await render({});
  const card = section();
  expect(card?.textContent).toContain("Sign in to linear");
  expect(
    Array.from(card!.querySelectorAll('[role="listitem"]'), (item) => item.textContent),
  ).toEqual(["Web", "Fix the sign-in", expect.stringContaining("Expires")]);
  await act(async () => button("Sign in")!.click());
  expect(mock.state.signIn).toHaveBeenCalledWith(ENTRY);
  await act(async () => button("Decline on all devices")!.click());
  expect(mock.state.dismiss).toHaveBeenCalledWith(ENTRY);
});

it("names the sign-in host and cautions about a connection from project files", async () => {
  await render({
    requests: [{ ...ENTRY, serverHost: "mcp.linear.app", projectFileSource: true }],
  });
  const card = section();
  expect(
    Array.from(card!.querySelectorAll('[role="listitem"]'), (item) => item.textContent),
  ).toEqual(["mcp.linear.app", "Web", "Fix the sign-in", expect.stringContaining("Expires")]);
  expect(card?.textContent).toContain(
    "A project file added this connection. Sign in only if you trust that service.",
  );
});

it("shows no caution for a connection the owner added", async () => {
  await render({ requests: [{ ...ENTRY, serverHost: "mcp.linear.app" }] });
  expect(section()?.textContent).not.toContain("A project file added this connection.");
});

it("offers only Cancel while the provider's page is open", async () => {
  await render({ active: { id: ENTRY.id, waiting: true } });
  expect(section()?.textContent).toContain("Finish signing in in your browser…");
  expect(button("Sign in")).toBeUndefined();
  expect(button("Decline on all devices")).toBeUndefined();
  await act(async () => button("Cancel")!.click());
  expect(mock.state.cancel).toHaveBeenCalled();
});

it("holds other requests while one sign-in runs", async () => {
  const other = { ...ENTRY, id: "0b9e5a43-8f1d-4f7e-b2a1-6c3d9e8f7a10", server: "github" };
  await render({ requests: [ENTRY, other], active: { id: ENTRY.id, waiting: false } });
  const signIns = [...section()!.querySelectorAll("button")].filter(
    (node) => node.textContent?.trim() === "Sign in",
  );
  expect(signIns).toHaveLength(2);
  // An explained disabled action stays focusable so its reason can be read.
  expect(signIns[1]!.getAttribute("aria-disabled")).toBe("true");
});

it("renders nothing when no session waits", async () => {
  await render({ requests: [] });
  expect(section()).toBeNull();
});
