// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Capability, SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AccountConnection } from "./AccountConnection";

vi.mock("./AccountSignInPanel", () => ({
  AccountSignInPanel: () => createElement("div", { "data-testid": "sign-in" }),
}));
vi.mock("./BrowserSettings", () => ({
  BrowserSettings: () => createElement("div", { "data-testid": "browser" }),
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

const row = (operation: string, status: string, reasonCode: string) =>
  ({
    operation,
    status,
    reason: "",
    reasonCode,
    scopes: [],
    source: "api",
  }) as unknown as Capability;

function render(
  patch: Partial<SocialAccount> = {},
  props: { onThisComputer?: boolean; signInAbove?: boolean; capabilities?: Capability[] } = {},
) {
  act(() =>
    root.render(
      createElement(AccountConnection, {
        client: { request: vi.fn() } as unknown as SocialClient,
        account: {
          id: "a1",
          platform: "x",
          name: "Studio",
          accountType: "member",
          connection: "oauth",
          connected: true,
          paused: false,
          scopes: [],
          grants: {},
          executorId: "e1",
          ...patch,
        } as unknown as SocialAccount,
        capabilities: props.capabilities ?? [],
        onThisComputer: props.onThisComputer ?? true,
        disabled: false,
        signInAbove: props.signInAbove ?? false,
        onCheckFailed: vi.fn(),
        onChanged: vi.fn(),
      }),
    ),
  );
}

const has = (id: string) => element.querySelector(`[data-testid="${id}"]`) !== null;

it("offers the sign-in once: here, or in the status block when the account needs it", () => {
  render();
  expect(has("sign-in")).toBe(true);
  render({}, { signInAbove: true });
  expect(has("sign-in")).toBe(false);
});

it("shows the browser window options only for a browser account", () => {
  render();
  expect(has("browser")).toBe(false);
  render({ connection: "browser" });
  expect(has("browser")).toBe(true);
});

it("says where the account is connected, and claims it only for a connected one", () => {
  const note = "This account is connected on another computer.";
  render({}, { onThisComputer: false });
  expect(element.textContent).toContain(note);
  render({ connected: false }, { onThisComputer: false });
  expect(element.textContent).not.toContain(note);
});

it("lists what works and what is missing, and leaves out what the platform never has", () => {
  render(
    {},
    {
      capabilities: [
        row("publish", "available", "api.ready"),
        row("reply", "pending", "x.api_required"),
        row("analytics", "unsupported", "unsupported.platform"),
      ],
    },
  );
  expect(element.textContent).toContain("Publishing");
  expect(element.textContent).toContain("Permission needed");
  expect(element.textContent).not.toContain("Analytics");
});
