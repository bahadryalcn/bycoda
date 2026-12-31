// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LegalDocuments, PoliciesSettings } from "./PoliciesSettings";
import { POLICIES } from "../model/policies";
import { searchSettings } from "../model/settings";

const language = vi.hoisted(() => ({ locale: "en" }));
const external = vi.hoisted(() => ({ open: vi.fn(), copy: vi.fn() }));
vi.mock("../../../platform/tauri/openExternal", () => ({ openExternal: external.open }));
vi.mock("../../../platform/tauri/clipboard", () => ({ copyText: external.copy }));
vi.mock("../../../shared/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/i18n")>()),
  useLocale: () => language.locale,
}));
vi.mock("../../sessions/ui/AgentMarkdown", () => ({
  AgentMarkdown: ({ text }: { text: string }) => createElement("div", null, text),
}));

const container = document.createElement("div");
document.body.append(container);
const root = createRoot(container);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await act(async () => root.render(null));
  language.locale = "en";
  vi.unstubAllGlobals();
});

async function openPolicy(id: (typeof POLICIES)[number]["id"] = POLICIES[0].id) {
  await act(async () =>
    root.render(
      createElement<{ initialPolicyId?: string }>(PoliciesSettings, {
        key: id,
        initialPolicyId: id,
      }),
    ),
  );
}
it("opens privacy by default and replaces the inline reader with each full offline document", async () => {
  await act(async () => root.render(createElement(PoliciesSettings)));
  expect(document.querySelector("article")?.textContent).toContain(POLICIES[0].en);
  for (const policy of POLICIES) {
    expect(searchSettings(policy.title).some((result) => result.section === "policies")).toBe(true);
    await openPolicy(policy.id);
    expect(container.querySelector("article")?.getAttribute("aria-label")).toBe(policy.title);
    expect(document.querySelectorAll("article")).toHaveLength(1);
    expect(document.querySelector("article")?.textContent).toContain(policy.en);
    expect(document.querySelector("article")?.lang).toBe("en");
  }
});

it("follows Turkish locale while retaining the original MIT license", async () => {
  language.locale = "tr";
  await act(async () => root.render(createElement(PoliciesSettings)));
  await openPolicy();
  expect(document.querySelector("article")?.lang).toBe("tr");
  expect(document.querySelector("article")?.textContent).toContain(
    "bycoda neyi toplar, neyi toplamaz",
  );
  await openPolicy("software-license");
  expect(document.querySelector("article")?.lang).toBe("en");
  expect(document.querySelector("article")?.textContent).toContain(POLICIES[3].en);
  language.locale = "de";
  await act(async () => root.render(createElement(PoliciesSettings)));
  await openPolicy();
  expect(document.querySelector("article")?.textContent).toContain(
    "What bycoda collects, and what it does not",
  );
});

it("allows a document language override without changing the app locale", async () => {
  await openPolicy();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>("button[aria-label='Policy language: English']")!
      .click(),
  );
  const turkish = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((option) =>
    option.textContent?.includes("Türkçe"),
  )!;
  await act(async () => turkish.click());
  expect(document.querySelector("article")?.lang).toBe("tr");
  expect(language.locale).toBe("en");
});

it("lists every document as a row and opens the reader dialog at the chosen one", async () => {
  await act(async () => root.render(createElement(LegalDocuments)));
  expect(document.querySelector("article")).toBeNull();
  const rows = POLICIES.map((policy) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="Open: ${policy.title}"]`),
  );
  expect(rows.every(Boolean)).toBe(true);
  expect(container.querySelector("#setting-privacy-policy")).not.toBeNull();
  await act(async () => rows[1]!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(
    dialog.querySelector("h2, h1, [data-modal-title]")?.textContent ?? dialog.textContent,
  ).toContain(POLICIES[1].title);
  expect(dialog.querySelector("article")?.textContent).toContain(POLICIES[1].en);
  expect(dialog.querySelector('[aria-label^="Policy documents"]')).toBeNull();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("confirms the copied contact address when the email app does not open", async () => {
  external.open.mockRejectedValueOnce(new Error("no mail app"));
  external.copy.mockResolvedValue(undefined);
  await openPolicy();
  const link = document.createElement("a");
  link.href = "mailto:info@bycoda.codes";
  container.querySelector("article")!.append(link);
  await act(async () => link.click());
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((node) => node.textContent === label)!;
  await act(async () => button("Copy").click());
  expect(external.copy).toHaveBeenCalledWith("info@bycoda.codes");
  expect(button("Copied")).toBeDefined();
});
