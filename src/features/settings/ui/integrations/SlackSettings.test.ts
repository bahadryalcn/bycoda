// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessagingAccount } from "../../../messaging";
import { SLACK_REDIRECT_URL, SlackSettings } from "./SlackSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => undefined) }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(invoke).mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
    item.textContent?.includes(label),
  );

describe("SlackSettings", () => {
  it("avoids repeating identity as meta when workspace label is empty", async () => {
    const saved: MessagingAccount[] = [
      {
        id: "slack-1",
        provider: "slack",
        label: "",
        identity: "Acme Corp (ada)",
        config: {},
        connected: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    vi.mocked(invoke).mockResolvedValue(saved);
    await act(async () => root.render(createElement(SlackSettings)));
    const row = container.querySelector('[role="listitem"]')!;
    expect(row.textContent?.match(/Acme Corp \(ada\)/g)).toHaveLength(1);
    expect(row.textContent).toContain("Slack workspace");
  });

  it("offers bot-token fallback on browser sign-in failure and validates xoxb- prefix", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "messaging_list_accounts") return [];
      if (command === "messaging_browser_sign_in_start")
        throw new Error("Slack sign-in needs an app registration.");
      throw new Error(`Unexpected command: ${command}`);
    });
    await act(async () => root.render(createElement(SlackSettings)));
    await act(async () => button("Sign in with Slack")!.click());

    // BrowserSignIn fallback action switches straight to bot token entry.
    const fallback = button("Use a bot token instead");
    expect(fallback).toBeDefined();
    await act(async () => fallback!.click());

    const tokenInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Slack bot token"]',
    )!;
    expect(tokenInput).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        tokenInput,
        "xoxp-wrong-token",
      );
      tokenInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(tokenInput.getAttribute("aria-invalid")).toBe("true");
    expect(container.textContent).toContain("Bot tokens start with xoxb-.");
    expect(button("Save and test connection")?.getAttribute("aria-disabled")).toBe("true");

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        tokenInput,
        "xoxb-valid-token",
      );
      tokenInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(tokenInput.getAttribute("aria-invalid")).toBeNull();
    expect(button("Save and test connection")?.getAttribute("aria-disabled")).toBeNull();
  });

  it("exposes copyable redirect URL and scopes inside Advanced custom app settings", async () => {
    vi.mocked(invoke).mockResolvedValue([]);
    await act(async () => root.render(createElement(SlackSettings)));
    const advanced = [...container.querySelectorAll("summary")].find((el) =>
      el.textContent?.includes("Advanced"),
    )!;
    await act(async () => advanced.click());
    expect(container.textContent).toContain(SLACK_REDIRECT_URL);
    expect(button("Copy redirect URL")).toBeDefined();
    expect(button("Copy scopes")).toBeDefined();
  });
});
