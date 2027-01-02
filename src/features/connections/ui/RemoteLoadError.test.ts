// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteConnectionStatus } from "../model/remoteConnection";
import { SUPERSEDED_CONNECTION } from "../model/remoteLifecycle";
import { RemoteLoadError } from "./RemoteLoadError";
import { WS_TLS_REASON, WS_SCHEMA_REASON } from "../model/connectionReason";

const state = vi.hoisted(() => ({
  status: "unreachable" as RemoteConnectionStatus,
  auto: true,
  requested: false,
  shared: true,
  reconnect: vi.fn(),
}));
vi.mock("../model/useRemoteConnection", () => ({
  useRemoteConnection: () => ({
    status: state.status,
    reconnecting: state.requested,
    reconnect: state.reconnect,
    machine: { id: "env", name: "Server", ssh: true },
  }),
}));
vi.mock("./RemoteConnectionFeedback", () => ({
  useRemoteConnectionFeedback: () => state.shared,
}));
vi.mock("../../settings/model/settings", () => ({
  loadRemoteAutoReconnect: () => state.auto,
  subscribeRemoteAutoReconnect: () => () => {},
}));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  state.status = "unreachable";
  state.auto = true;
  state.requested = false;
  state.shared = true;
  state.reconnect.mockReset();
  state.reconnect.mockResolvedValue({ ok: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render(message = "Machine is unreachable", stale = false) {
  await act(async () =>
    root.render(
      createElement(RemoteLoadError, {
        cwd: "remote://env/repo",
        failure: { kind: "unreachable", message },
        stale,
      }),
    ),
  );
}
it("suppresses duplicate status while the shared owner is mounted", async () => {
  await render();
  expect(container.textContent).toBe("");
  state.auto = false;
  await render();
  expect(container.textContent).toBe("");
});

it.each([
  ["host-key", "SSH host key", "Review SSH host key", "Review SSH host key"],
  ["needs-auth", "Permission denied", "Sign in to Server", "Sign in and reconnect"],
  ["connection-blocked", "Access refused", "Connection to Server blocked", "Connection settings"],
  ["connected", "RPC_WS_BLOCKED: refused", "Connection to Server blocked", "Connection settings"],
  ["connection-blocked", WS_TLS_REASON, "TLS connection to Server refused", "Connection settings"],
  [
    "connection-blocked",
    WS_SCHEMA_REASON,
    "Host protocol mismatch on Server",
    "Connection settings",
  ],
] as const)("names %s (%s) and offers its recovery", async (status, detail, title, action) => {
  state.shared = false;
  state.status = status;
  await render(detail);
  expect(container.textContent).toContain(title);
  expect(container.textContent).not.toContain("Can’t reach");
  expect(
    [...container.querySelectorAll("button")].some((button) => button.textContent === action),
  ).toBe(true);
});
it("retains loaded content without adding a duplicate status row", async () => {
  await render("Machine is unreachable", true);
  expect(container.textContent).toBe("");
});

it("keeps the compact notice to one row and the raw transport text behind Details", async () => {
  state.shared = false;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  await act(async () =>
    root.render(
      createElement(RemoteLoadError, {
        cwd: "env",
        failure: { kind: "unreachable", message: "SSH timed out" },
        compact: true,
      }),
    ),
  );
  const row = container.querySelector("[data-remote-feedback-row]");
  expect(row?.textContent).toContain("Server");
  expect(row?.textContent).toContain("Reconnect");
  expect(row?.querySelector("details")).toBeNull();
  // The bar never carries the raw message or the secondary actions.
  expect(container.textContent).not.toContain("SSH timed out");
  expect(container.textContent).not.toContain("Connection settings");
  const details = [...row!.querySelectorAll("button")].find(
    (entry) => entry.textContent === "Details",
  )!;
  expect(details.getAttribute("aria-haspopup")).toBe("dialog");
  await act(async () => details.click());
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("SSH timed out");
  expect(dialog?.textContent).toContain("Edit address…");
  expect(dialog?.textContent).toContain("Connection settings");
  // Opening another surface closes the popover first.
  await act(async () =>
    [...dialog!.querySelectorAll("button")]
      .find((entry) => entry.textContent?.includes("Connection settings"))!
      .click(),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  vi.unstubAllGlobals();
});

it("shows the secondary actions in the row when there is no message to explain", async () => {
  state.shared = false;
  await act(async () =>
    root.render(
      createElement(RemoteLoadError, {
        cwd: "env",
        failure: { kind: "unreachable", message: "" },
        compact: true,
      }),
    ),
  );
  const row = container.querySelector("[data-remote-feedback-row]");
  expect(row?.textContent).not.toContain("Details");
  expect(row?.textContent).toContain("Connection settings");
});

it("ignores a reconnect superseded by Cancel or an address edit", async () => {
  state.shared = false;
  state.reconnect.mockResolvedValue({
    ok: false,
    error: SUPERSEDED_CONNECTION,
  });
  await render();
  const button = [...container.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes("Reconnect"),
  );
  await act(async () => button?.click());
  expect(state.reconnect).toHaveBeenCalledTimes(1);
  expect(container.textContent).not.toContain("Reconnecting failed");
});

it("shows why a reconnect that really failed did not work", async () => {
  state.shared = false;
  state.reconnect.mockResolvedValue({ ok: false, error: "SSH timed out" });
  await render();
  const button = [...container.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes("Reconnect"),
  );
  await act(async () => button?.click());
  expect(container.textContent).toContain("Reconnecting failed");
  expect(container.textContent).not.toContain("SSH timed out");
  const details = [...container.querySelectorAll("button")].find(
    (entry) => entry.getAttribute("aria-label") === "Details: Reconnecting failed",
  );
  await act(async () => details?.click());
  expect(document.body.textContent).toContain("SSH timed out");
});

it("shows recovery status without transport error details or retry actions", async () => {
  state.shared = false;
  await act(async () =>
    root.render(
      createElement(RemoteLoadError, {
        cwd: "env",
        failure: { kind: "unreachable", message: "RPC_HOST_UNAVAILABLE: raw transport failure" },
        recovering: true,
      }),
    ),
  );
  expect(container.textContent).toContain("Server");
  expect(container.textContent).toContain("Reconnecting");
  expect(container.textContent).not.toContain("RPC_HOST_UNAVAILABLE");
  expect(container.querySelectorAll("button")).toHaveLength(0);
});

it("renders the session's machine notice inline with the raw text behind Details", async () => {
  state.shared = false;
  await act(async () =>
    root.render(
      createElement(RemoteLoadError, {
        cwd: "env",
        failure: { kind: "unreachable", message: "SSH timed out" },
        compact: true,
        coordinated: false,
      }),
    ),
  );
  expect(document.querySelector('[data-toast-region="top-center"]')).toBeNull();
  expect(container.textContent).toContain("Can’t reach Server");
  expect(container.textContent).toContain("Reconnect");
  expect(container.textContent).not.toContain("SSH timed out");
});

it("names a changed Host identity and offers only Review in Settings → Devices & sharing, never Reconnect", async () => {
  state.shared = false;
  await act(async () =>
    root.render(
      createElement(RemoteLoadError, {
        cwd: "env",
        failure: {
          kind: "identity",
          message: "Host identity changed. Add this machine again before continuing.",
        },
      }),
    ),
  );
  expect(container.textContent).toContain("Server’s identity changed");
  expect(container.textContent).not.toContain("Couldn’t load from the computer");
  const labels = [...container.querySelectorAll("button")].map((entry) => entry.textContent);
  expect(labels).toContain("Review in Settings → Devices & sharing");
  expect(labels.some((label) => label?.includes("Reconnect"))).toBe(false);
  expect(state.reconnect).not.toHaveBeenCalled();
});

it("says a busy machine is busy and adds no retry action the failure does not allow", async () => {
  state.shared = false;
  await act(async () =>
    root.render(
      createElement(RemoteLoadError, {
        cwd: "env",
        failure: { kind: "temporary", message: "[RPC_TIMEOUT] read deadline passed" },
      }),
    ),
  );
  expect(container.textContent).toContain("Server is busy right now");
  expect(container.textContent).not.toContain("Couldn’t load from the computer");
  expect(container.textContent).not.toContain("[RPC_TIMEOUT]");
  expect(
    [...container.querySelectorAll("button")].some((button) =>
      button.textContent?.includes("Retry"),
    ),
  ).toBe(false);
});
