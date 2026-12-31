// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProvidersPage, resetRetainedProvidersPage } from "./ProviderSettings";
import { SettingsSaveBar } from "../../../shared/ui/settings";
import * as harnessUpdates from "../../providers/model/harnessUpdateActions";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  editProviderAccount,
} from "../../providers/model/providerAccounts";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
  convertFileSrc: (path: string) => path,
  isTauri: () => false,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => id === "claude" || id === "cursor",
  hasProbedHarnessAvailability: () => true,
  hasSettledHarnessAvailability: () => true,
  isHarnessAvailabilityProbing: () => false,
  harnessAvailabilityVerdict: (id: string) =>
    id === "claude" || id === "cursor" ? "present" : "missing",
  getHarnessAvailabilitySnapshot: () => 0,
  subscribeHarnessAvailability: () => () => {},
  probeHarnessAvailability: async () => {},
  harnessUnavailableHint: () => "",
}));

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetRetainedProvidersPage();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(invoke).mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function DraftEditor({ wait }: { wait?: Promise<void> }) {
  const [dirty, setDirty] = useState(true);
  const [pending, setPending] = useState(false);
  return createElement(SettingsSaveBar, {
    id: "test-editor",
    title: "Defaults",
    changes: dirty ? [{ id: "effort", label: "Effort" }] : [],
    pending,
    saved: false,
    onSave: async () => {
      setPending(true);
      await wait;
      setDirty(false);
      setPending(false);
      return true;
    },
    onDiscard: () => setDirty(false),
  });
}

async function render(withPendingChange = false, wait?: Promise<void>) {
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ProvidersPage, { cwd: "/repo" }),
        withPendingChange ? createElement(DraftEditor, { wait }) : null,
      ),
    ),
  );
}

describe("providers scope inheritance", () => {
  it("does not repeat the default designation beside an account named Default", async () => {
    editProviderAccount("claude", DEFAULT_PROVIDER_ACCOUNT_ID, { label: "Default" });
    await render();
    const row = container.querySelector(".provider-account-row")!;
    expect(row.querySelector(".provider-account-name")?.textContent).toBe("Default");
    expect(row.textContent).not.toContain("Default account");
  });

  it("keeps ACP management inside its provider panel without duplicate sections", async () => {
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "generic_acp_list" ? [] : undefined,
    );
    await render();
    const providerButton = (name: string) =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>(".provider-cli-selector button"),
      ).find((button) => button.textContent?.trim().startsWith(name))!;
    // ACP is not the selected provider yet, so its management is not mounted.
    expect(container.querySelector("#setting-acp-agents")).toBeNull();
    await act(async () => providerButton("ACP Agent").click());
    expect(container.querySelectorAll("#setting-acp-agents")).toHaveLength(1);
    const management = container.querySelector<HTMLElement>("#setting-acp-agents")!;
    const panel = management.closest<HTMLElement>(".provider-cli-panel")!;
    expect(panel).not.toBeNull();
    expect(management.closest(".provider-cli-workspace")).not.toBeNull();
    expect(panel.hidden).toBe(false);
    await act(async () => providerButton("Claude Code").click());
    expect(panel.hidden).toBe(true);
    await act(async () => providerButton("ACP Agent").click());
    expect(panel.hidden).toBe(false);
    await act(async () => providerButton("Codex").click());
    expect(panel.hidden).toBe(true);
    expect(container.querySelector("#setting-acp-agents")).toBe(management);
  });
});

it("lists the three Models tabs and mounts a provider's setup rows only once it is opened", async () => {
  await render();
  const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs.map((node) => node.textContent?.trim())).toEqual([
    "Providers",
    "Defaults",
    "Automatic models",
  ]);
  // Only the selected provider's detail is mounted; the others wait until they are opened.
  expect(
    container.querySelector(
      '[data-setting-id="provider-accounts"] [data-setting-id="cli-path-claude"]',
    ),
  ).not.toBeNull();
  expect(container.querySelector('[data-setting-id="cli-path-codex"]')).toBeNull();
  expect(container.querySelectorAll('[data-setting-id^="cli-path-"]')).toHaveLength(1);
  await act(async () => tabs.find((node) => node.textContent === "Providers")!.click());
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>(".provider-cli-selector button")]
      .find((button) => button.textContent?.trim().startsWith("Codex"))!
      .click(),
  );
  const row = container.querySelector('[data-setting-id="cli-path-codex"]')!;
  expect(row).not.toBeNull();
  expect(row.closest("[hidden]")).toBeNull();
  // Leaving the provider or the tab keeps the opened detail (and its drafts) mounted but hidden.
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>(".provider-cli-selector button")]
      .find((button) => button.textContent?.trim().startsWith("Claude Code"))!
      .click(),
  );
  expect(container.querySelector('[data-setting-id="cli-path-codex"]')).toBe(row);
  expect(row.closest<HTMLElement>("[hidden]")).not.toBeNull();
  await act(async () => tabs.find((node) => node.textContent === "Defaults")!.click());
  expect(container.querySelector('[data-setting-id="cli-path-codex"]')).toBe(row);
  expect(row.closest<HTMLElement>("[hidden]")).not.toBeNull();
  expect(container.querySelectorAll('[data-setting-id^="cli-path-"]')).toHaveLength(2);
});

it("asks before switching Models tabs while an editor has pending changes", async () => {
  await render(true);
  const target = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (node) => node.textContent === "Defaults",
  )!;
  await act(async () => target.click());
  expect(target.getAttribute("aria-selected")).toBe("false");
  expect(document.body.textContent).toContain("Save changes before leaving?");
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Keep editing")!
      .click(),
  );
  expect(target.getAttribute("aria-selected")).toBe("false");
});

it("waits for the save before leaving a Models tab", async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await render(true, wait);
  const target = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (node) => node.textContent === "Defaults",
  )!;
  await act(async () => target.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Save and leave")!
      .click(),
  );
  expect(target.getAttribute("aria-selected")).toBe("false");
  await act(async () => finish());
  await vi.waitFor(() => expect(target.getAttribute("aria-selected")).toBe("true"));
  expect(document.body.textContent).not.toContain("Some changes were not saved.");
});

it("does not offer discard while a save is committing", async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await render(true, wait);
  await act(async () =>
    [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[data-settings-save-bar="test-editor"] button',
      ),
    ]
      .find((node) => node.textContent === "Save")!
      .click(),
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((node) => node.textContent === "Defaults")!
      .click(),
  );
  expect(document.body.textContent).not.toContain("Discard and leave");
  expect(
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === "Save and leave",
    )!.disabled,
  ).toBe(true);
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Keep editing")!
      .click(),
  );
  await act(async () => finish());
});

it("validates new account names against the selected provider before sign-in", async () => {
  await render();
  const add = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === "Add account",
  )!;
  await act(async () => add.click());
  const dialog = document.querySelector('[role="dialog"][data-modal-placement]')!;
  const editor = dialog.querySelector("form")!;
  const input = editor.querySelector("input")!;
  expect(editor.textContent).toContain("Account name");
  expect(input.getAttribute("aria-invalid")).not.toBe("true");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "Default account",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(editor.textContent).toContain("An account with this name already exists");
  const submit = dialog.querySelector<HTMLButtonElement>(
    `button[form="${editor.id}"][type="submit"]`,
  )!;
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  const cancel = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Cancel",
  )!;
  await act(async () => cancel.click());
  expect(document.activeElement).toBe(add);
});

it.each([
  { targets: [], label: undefined },
  { targets: ["claude"], label: undefined },
  { targets: ["codex"], label: "Update all (1)" },
  { targets: ["claude", "codex"], label: "Update all (2)" },
] as const)("shows a bulk action only when needed for $targets", async ({ targets, label }) => {
  const spy = vi.spyOn(harnessUpdates, "getHarnessUpdateSnapshot").mockReturnValue({
    checking: false,
    runs: {},
    checks: targets.map((harness) => ({
      harness,
      installed: "1.0.0",
      latest: "2.0.0",
      status: "behind" as const,
    })),
  });
  try {
    await render();
    const buttons = [...container.querySelectorAll("button")];
    expect(
      buttons.find((button) => button.textContent?.startsWith("Update all"))?.textContent,
    ).toBe(label);
    if (targets.some((harness) => harness === "claude"))
      expect(buttons.find((button) => button.textContent === "Update")).toBeDefined();
  } finally {
    spy.mockRestore();
  }
});

it("does not claim every installed CLI is current from a checked subset", async () => {
  const snapshot = {
    checking: false,
    runs: {},
    checks: [
      {
        harness: "claude" as const,
        installed: "2.1.0",
        latest: "2.1.0",
        status: "current" as const,
      },
    ],
  };
  const spy = vi.spyOn(harnessUpdates, "getHarnessUpdateSnapshot").mockReturnValue(snapshot);
  try {
    await render();
    const cli = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (node) => node.textContent === "Providers",
    )!;
    await act(async () => cli.click());
    const summary = container.querySelector("#setting-harness-updates")!;
    expect(summary.textContent).toContain("Up to date");
    expect(summary.textContent).not.toContain("All CLIs are up to date");
  } finally {
    spy.mockRestore();
  }
});

it("truncates account identity and metadata while keeping row status and actions on one line", async () => {
  await render();
  const row = container.querySelector<HTMLElement>(".provider-account-row")!;
  const name = row.querySelector<HTMLElement>(".provider-account-name")!;
  const subtitle = row.querySelector<HTMLElement>(".provider-account-meta > span")!;
  expect(name.hasAttribute("data-truncate")).toBe(true);
  expect(subtitle.hasAttribute("data-truncate")).toBe(true);
  // The plan shortens with the line, so a long one cannot push the email out of the row.
  for (const part of subtitle.querySelectorAll(":scope > span:not([aria-hidden])"))
    expect(part.className).not.toContain("shrink-0");

  const css = readFileSync(resolve(import.meta.dirname, "ProviderSettings.css"), "utf8");
  expect(css).toMatch(/\.provider-account-row[^{]*\{[^}]*flex-wrap:\s*nowrap/);
  expect(css).toMatch(/\.provider-account-status\s*\{[^}]*flex-shrink:\s*0/);
  expect(css).not.toMatch(
    /@container\s+provider-page\s*\(max-width:\s*640px\)\s*\{\s*\.provider-account-row/,
  );
  expect(css).not.toMatch(/@container\s*\(max-width:\s*430px\)\s*\{\s*\.provider-account-row/);
});
