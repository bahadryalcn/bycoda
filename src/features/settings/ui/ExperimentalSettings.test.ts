// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExperimentalPage } from "./ExperimentalSettings";
import {
  EXPERIMENTAL_FEATURE_IDS,
  isExperimentalFeatureEnabled,
} from "../model/experimentalFeatures";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("renders every experimental feature off by default and persists toggles independently", async () => {
  await act(async () => root.render(createElement(ExperimentalPage)));

  const switches = [...container.querySelectorAll<HTMLElement>('[role="switch"]')];
  expect(switches).toHaveLength(EXPERIMENTAL_FEATURE_IDS.length);
  for (const toggle of switches) {
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  }

  const socialSwitch = container.querySelector<HTMLElement>(
    '[role="switch"][aria-label="Social Media"]',
  )!;
  const gitlabSwitch = container.querySelector<HTMLElement>(
    '[role="switch"][aria-label="GitLab"]',
  )!;
  const slackSwitch = container.querySelector<HTMLElement>('[role="switch"][aria-label="Slack"]')!;

  await act(async () => {
    socialSwitch.click();
    gitlabSwitch.click();
    slackSwitch.click();
  });

  expect(isExperimentalFeatureEnabled("social")).toBe(true);
  expect(isExperimentalFeatureEnabled("inbox-gitlab")).toBe(true);
  expect(isExperimentalFeatureEnabled("messaging-slack")).toBe(true);
  expect(isExperimentalFeatureEnabled("inbox-linear")).toBe(false);
  expect(isExperimentalFeatureEnabled("inbox-azuredevops")).toBe(false);
  expect(isExperimentalFeatureEnabled("messaging-email")).toBe(false);
  expect(isExperimentalFeatureEnabled("messaging-discord")).toBe(false);
  expect(isExperimentalFeatureEnabled("messaging-teams")).toBe(false);

  expect(socialSwitch.getAttribute("aria-checked")).toBe("true");
  expect(gitlabSwitch.getAttribute("aria-checked")).toBe("true");
  expect(slackSwitch.getAttribute("aria-checked")).toBe("true");
});

it("explains where to connect enabled services visibly at the top instead of behind Messages", async () => {
  await act(async () => root.render(createElement(ExperimentalPage)));

  expect(container.textContent).toContain(
    "Turn a feature on to show it in bycoda, then connect Inbox and messaging accounts under Services. Turning one off keeps saved accounts and data.",
  );
  expect(container.querySelector('[aria-label="About experimental features"]')).toBeNull();
});
