// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  saveSuggestions: vi.fn(),
  saveDefault: vi.fn(),
  autoSettle: undefined as
    | undefined
    | { afterDays: number | null; change: (settings: object) => Promise<void> },
}));
vi.mock("../../sessions/public/sessionLifecycle", () => ({
  AUTO_SETTLE_DAY_OPTIONS: [1, 3, 7, 14, 30],
  useAutoSettleSetting: () => mocks.autoSettle,
}));
vi.mock("../model/messageSuggestions", () => ({
  MESSAGE_SUGGESTIONS_DEFAULT: true,
  loadMessageSuggestions: () => true,
  saveMessageSuggestions: mocks.saveSuggestions,
  useMessageSuggestions: () => true,
}));
vi.mock("../model/agentDefaults", () => ({ saveAgentDefaultConfirmed: mocks.saveDefault }));
vi.mock("./TemplatesSettings", () => ({ TemplatesSettings: () => null }));

import { ChatPage } from "./ChatSettings";
import { ConversationDisplaySettings } from "./ConversationDisplaySettings";
import { APPEARANCE_DEFAULTS } from "../model/appearancePreferences";

let container: HTMLDivElement;
let root: Root;
const click = (selector: string) =>
  act(async () => container.querySelector<HTMLButtonElement>(selector)!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  mocks.saveSuggestions.mockReset().mockReturnValue(false);
  mocks.saveDefault.mockReset().mockResolvedValue(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("says so when the message suggestions switch cannot be saved", async () => {
  await act(async () => root.render(createElement(ChatPage)));
  await click('[role="switch"][aria-label="Message suggestions"]');
  expect(container.querySelector("#setting-message-suggestions")?.textContent).toContain(
    "Could not save changes",
  );
});

it("shows automatic settling once the Host answers and turns it off from the reset", async () => {
  mocks.autoSettle = undefined;
  await act(async () => root.render(createElement(ChatPage)));
  expect(container.querySelector("#setting-auto-settle")?.textContent).toContain("Unavailable");
  const change = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  mocks.autoSettle = { afterDays: 5, change };
  await act(async () => root.render(createElement(ChatPage, { key: "answered" })));
  const row = container.querySelector("#setting-auto-settle")!;
  expect(row.textContent).toContain("5 days");
  await act(async () => row.querySelector<HTMLButtonElement>("button.settings-reset")!.click());
  expect(change).toHaveBeenCalledWith({ afterDays: null });
  expect(row.textContent).toContain("Could not save changes");
});

it("reports a failed streaming animation save on its row only, without a toast", async () => {
  const appearance = { preferences: APPEARANCE_DEFAULTS, onPreferences: vi.fn() };
  await act(async () =>
    root.render(createElement(ConversationDisplaySettings, { appearance: appearance as never })),
  );
  const instant = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (node) => node.textContent === "Instant",
  )!;
  await act(async () => instant.click());
  expect(mocks.saveDefault).toHaveBeenCalledWith("streamingTextMode", "instant", { silent: true });
  expect(container.querySelector("#setting-streaming-text-mode")?.textContent).toContain(
    "Could not save changes",
  );
});
