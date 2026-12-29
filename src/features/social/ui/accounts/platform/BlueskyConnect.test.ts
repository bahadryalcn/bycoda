// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { AccountSignInPanel } from "../AccountSignInPanel";
import { BlueskyConnect } from "./BlueskyConnect";

let element: HTMLDivElement, root: Root;
const account = {
  id: "b1",
  platform: "bluesky",
  platformId: "",
  accountType: "member",
  connection: "token",
  name: "Bluesky",
  scopes: [],
  connected: false,
} as unknown as SocialAccount;

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

const inputs = () => [...element.querySelectorAll<HTMLInputElement>("input")];
const connectButton = () =>
  [...element.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Connect",
  )!;
function type(field: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function show(blueskyConnect: SocialClient["blueskyConnect"], onConnected = vi.fn()) {
  act(() =>
    root.render(
      createElement(BlueskyConnect, {
        client: { blueskyConnect } as unknown as SocialClient,
        account,
        prepare: async () => account.id,
        disabled: false,
        onConnected,
      }),
    ),
  );
  return onConnected;
}

it("connects with the typed handle and app password, then clears the password", async () => {
  const blueskyConnect = vi.fn(async () => ({}));
  const onConnected = show(blueskyConnect);
  const [handle, password, server] = inputs();
  expect(password!.type).toBe("password");
  act(() => connectButton().click());
  expect(blueskyConnect).not.toHaveBeenCalled();
  type(handle!, " bycoda.example.com ");
  type(password!, "abcd-efgh-ijkl-mnop");
  await act(async () => connectButton().click());
  expect(blueskyConnect).toHaveBeenLastCalledWith("b1", {
    handle: "bycoda.example.com",
    appPassword: "abcd-efgh-ijkl-mnop",
  });
  expect(onConnected).toHaveBeenCalledOnce();
  expect(password!.value).toBe("");
  type(password!, "abcd-efgh-ijkl-mnop");
  type(server!, "https://pds.example.com");
  await act(async () => connectButton().click());
  expect(blueskyConnect).toHaveBeenLastCalledWith(
    "b1",
    expect.objectContaining({ service: "https://pds.example.com" }),
  );
});

it("keeps what was typed when the sign-in fails", async () => {
  const onConnected = show(
    vi.fn(async () => {
      throw new Error("Bluesky did not accept this handle and app password.");
    }),
  );
  const [handle, password] = inputs();
  type(handle!, "bycoda.example.com");
  type(password!, "abcd-efgh-ijkl-mnop");
  await act(async () => connectButton().click());
  expect(onConnected).not.toHaveBeenCalled();
  expect(element.textContent).toContain("Bluesky could not connect");
  expect(password!.value).toBe("abcd-efgh-ijkl-mnop");
});

it("is the only way to connect in the account panel", () => {
  act(() =>
    root.render(
      createElement(AccountSignInPanel, {
        client: {} as SocialClient,
        account,
        capabilities: [],
        onThisComputer: true,
        disabled: false,
        onConnected: vi.fn(),
      }),
    ),
  );
  expect(inputs().map((input) => input.type)).toContain("password");
  expect(
    [...element.querySelectorAll("button")].filter((node) => node.textContent === "Connect"),
  ).toHaveLength(1);
});
