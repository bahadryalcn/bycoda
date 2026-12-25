// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AccountDetail } from "./AccountDetail";

vi.mock("../../../../platform/tauri/openExternal", () => ({
  openExternal: vi.fn(async () => undefined),
}));
vi.mock("./AccountPermissions", () => ({ AccountPermissions: () => null }));
vi.mock("./AutonomySettings", () => ({ AutonomySettings: () => null }));
vi.mock("./BrowserSettings", () => ({ BrowserSettings: () => null }));
vi.mock("./ReplyRules", () => ({ ReplyRules: () => null }));
vi.mock("./publishing/PostingTimes", () => ({ PostingTimes: () => null }));
vi.mock("./platform/InstagramAccountTools", () => ({
  InstagramAccountTools: () => null,
}));

let element: HTMLDivElement, root: Root;

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

const account = {
  id: "a1",
  platform: "instagram",
  name: "Studio",
  accountType: "member",
  connection: "browser",
  connected: true,
  paused: false,
  grants: {},
  executorId: "e1",
} as unknown as SocialAccount;

function snapshot(status: "expired" | "available"): SocialSnapshot {
  return {
    executorId: "e1",
    hostOnline: true,
    capabilities: {
      a1: [
        {
          operation: "publish",
          status,
          reason: "",
          reasonCode: status === "expired" ? "browser.reconnect" : "browser.ready",
          scopes: [],
          source: "browser",
        },
      ],
    },
  } as unknown as SocialSnapshot;
}

function render(
  status: "expired" | "available",
  browserBegin = vi.fn(async () => ({ status: "waiting", expiresAt: 1 })),
) {
  const client = {
    browserBegin,
    browserStatus: vi.fn(async () => ({ status: "connected" })),
    request: vi.fn(async () => ({})),
  } as unknown as SocialClient;
  act(() =>
    root.render(
      createElement(AccountDetail, {
        client,
        account,
        snapshot: snapshot(status),
        projects: [],
        needsHuman: false,
        hostOnline: true,
        onChanged: vi.fn(),
      }),
    ),
  );
  return browserBegin;
}

it("shows Connection needed for an expired browser session and starts the sign-in from its row", async () => {
  const browserBegin = render("expired");
  expect(element.textContent).toContain("Connection needed");
  expect(element.textContent).not.toContain("Awaiting access");
  const connect = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Sign in again in the browser",
  );
  expect(connect).toBeTruthy();
  await act(async () => connect?.click());
  expect(browserBegin).toHaveBeenCalledWith("a1", undefined);
});

it("hides the Connect action when the capability is available", () => {
  render("available");
  expect(element.querySelector('[aria-label="Available"]')).not.toBeNull();
  expect(
    [...element.querySelectorAll("button")].some((button) => button.textContent === "Connect"),
  ).toBe(false);
});

it("disables the account actions silently while the Host is offline (the shell shows the one notice)", () => {
  const client = {
    browserBegin: vi.fn(),
    request: vi.fn(),
  } as unknown as SocialClient;
  act(() =>
    root.render(
      createElement(AccountDetail, {
        client,
        account,
        snapshot: snapshot("available"),
        projects: [],
        needsHuman: false,
        hostOnline: false,
        onChanged: vi.fn(),
      }),
    ),
  );
  expect(element.textContent).not.toContain("Could not reach this computer.");
  const check = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Check connection",
  );
  expect(check?.hasAttribute("disabled") || check?.getAttribute("aria-disabled") === "true").toBe(
    true,
  );
});

it("keeps one row per LinkedIn tool when the account refreshes", () => {
  const client = {
    browserBegin: vi.fn(),
    browserStatus: vi.fn(async () => ({ status: "connected" })),
    request: vi.fn(async () => ({})),
  } as unknown as SocialClient;
  const linkedin = {
    ...account,
    platform: "linkedin",
    connection: "oauth",
    scopes: [],
  } as SocialAccount;
  const show = (next: SocialAccount) =>
    act(() =>
      root.render(
        createElement(AccountDetail, {
          client,
          account: next,
          snapshot: snapshot("available"),
          projects: [],
          needsHuman: false,
          hostOnline: true,
          onChanged: vi.fn(),
        }),
      ),
    );
  const rows = () => [...element.querySelectorAll("summary")].map((row) => row.textContent);
  show(linkedin);
  const first = rows();
  expect(first).toContain("LinkedIn Live");
  expect(new Set(first).size).toBe(first.length);
  // A status check returns the same account as a new object.
  show({ ...linkedin });
  expect(rows()).toEqual(first);
});

it("places Account settings above platform Tools while keeping both sections reachable", () => {
  const client = {
    browserBegin: vi.fn(),
    browserStatus: vi.fn(async () => ({ status: "connected" })),
    request: vi.fn(async () => ({})),
  } as unknown as SocialClient;
  const linkedin = {
    ...account,
    platform: "linkedin",
    connection: "oauth",
    scopes: [],
  } as SocialAccount;
  act(() =>
    root.render(
      createElement(AccountDetail, {
        client,
        account: linkedin,
        snapshot: snapshot("available"),
        projects: [],
        needsHuman: false,
        hostOnline: true,
        onChanged: vi.fn(),
      }),
    ),
  );

  const settings = element.querySelector('section[aria-label="Account settings"]');
  const tools = element.querySelector('section[aria-label="Tools"]');
  expect(settings).not.toBeNull();
  expect(tools).not.toBeNull();
  expect(settings!.compareDocumentPosition(tools!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
