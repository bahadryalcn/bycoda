// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BrowserSettings as BrowserSettingsValue } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import { BrowserSettings } from "./BrowserSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("../browser/LiveBrowserPanel", () => ({
  LiveBrowserPanel: () => null,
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

const settings = {
  accountId: "a1",
  visibility: "hidden" as const,
  desktopControl: { allowed: false },
} as BrowserSettingsValue;

async function render(set = vi.fn(async (next: BrowserSettingsValue) => next)) {
  const get = vi.fn(async () => settings);
  await act(async () =>
    root.render(
      createElement(BrowserSettings, {
        client: { browser: { settings: { get, set } } } as unknown as SocialClient,
        accountId: "a1",
        accountName: "Studio",
        disabled: false,
      }),
    ),
  );
  return set;
}

const toggle = (label: string) =>
  [...element.querySelectorAll<HTMLElement>('[role="switch"]')].find((node) => {
    const name =
      node.getAttribute("aria-label") ??
      node.closest("label")?.textContent ??
      document.getElementById(node.getAttribute("aria-labelledby") ?? "")?.textContent ??
      "";
    return name.includes(label);
  })!;
const isOn = (node: HTMLElement) =>
  (node as HTMLInputElement).checked === true || node.getAttribute("aria-checked") === "true";

it("saves the window choice as soon as it changes, with no Save button", async () => {
  const set = await render();
  expect(isOn(toggle("Show the browser window"))).toBe(false);
  await act(async () => toggle("Show the browser window").click());
  expect(set).toHaveBeenCalledExactlyOnceWith({ ...settings, visibility: "visible" });
  expect(isOn(toggle("Show the browser window"))).toBe(true);
  expect(
    [...element.querySelectorAll("button")].some((node) => node.textContent?.startsWith("Save")),
  ).toBe(false);
});

it("goes back to the saved state when the Host refuses the change", async () => {
  await render(
    vi.fn(async () => {
      throw new Error("busy");
    }),
  );
  await act(async () => toggle("Show the browser window").click());
  expect(element.querySelector('[role="alert"]')?.textContent).toContain(
    "The browser settings could not be saved. Try again.",
  );
  expect(isOn(toggle("Show the browser window"))).toBe(false);
});

it("never sends desktop control without its computer", async () => {
  const set = await render();
  await act(async () => toggle("Allow desktop control").click());
  expect(set).not.toHaveBeenCalled();
  expect(element.textContent).toContain("Desktop control turns on when you choose a computer.");
  await act(async () => toggle("Show the browser window").click());
  expect(set).toHaveBeenCalledExactlyOnceWith({ ...settings, visibility: "visible" });
});

it("uses the only linked computer for desktop control", async () => {
  vi.mocked(invoke).mockResolvedValueOnce([{ id: "m2", name: "Office" }]);
  const set = await render();
  await act(async () => toggle("Allow desktop control").click());
  expect(set).toHaveBeenCalledExactlyOnceWith({
    ...settings,
    desktopControl: { allowed: true, computerId: "m2" },
  });
});
