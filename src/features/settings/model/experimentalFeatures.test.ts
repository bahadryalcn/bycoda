// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  EXPERIMENTAL_FEATURE_IDS,
  experimentalFeatureSettings,
  isExperimentalFeatureEnabled,
  isInboxProviderEnabled,
  isMessagingExperimentalEnabled,
  isSocialExperimentalEnabled,
  saveExperimentalFeature,
  useExperimentalFeature,
} from "./experimentalFeatures";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("defaults every experimental feature to off and keeps GitHub and Jira enabled", () => {
  for (const id of EXPERIMENTAL_FEATURE_IDS) {
    expect(isExperimentalFeatureEnabled(id)).toBe(false);
    expect(experimentalFeatureSettings[id].load()).toBe(false);
  }
  expect(isSocialExperimentalEnabled()).toBe(false);
  expect(isInboxProviderEnabled("github")).toBe(true);
  expect(isInboxProviderEnabled("jira")).toBe(true);
  expect(isInboxProviderEnabled("gitlab")).toBe(false);
  expect(isInboxProviderEnabled("azuredevops")).toBe(false);
  expect(isInboxProviderEnabled("linear")).toBe(false);
  expect(isMessagingExperimentalEnabled("email")).toBe(false);
  expect(isMessagingExperimentalEnabled("slack")).toBe(false);
  expect(isMessagingExperimentalEnabled("discord")).toBe(false);
  expect(isMessagingExperimentalEnabled("teams")).toBe(false);
});

it("persists toggles independently and notifies subscribers immediately", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let value = false;
  function Probe() {
    value = useExperimentalFeature("inbox-linear");
    return createElement("span", null, String(value));
  }
  await act(async () => root.render(createElement(Probe)));
  expect(value).toBe(false);

  await act(async () => {
    saveExperimentalFeature("inbox-linear", true);
  });
  expect(value).toBe(true);
  expect(isInboxProviderEnabled("linear")).toBe(true);
  expect(isInboxProviderEnabled("gitlab")).toBe(false);

  await act(async () => {
    saveExperimentalFeature("social", true);
    saveExperimentalFeature("messaging-slack", true);
  });
  expect(isSocialExperimentalEnabled()).toBe(true);
  expect(isMessagingExperimentalEnabled("slack")).toBe(true);
  expect(isMessagingExperimentalEnabled("email")).toBe(false);

  await act(async () => {
    saveExperimentalFeature("inbox-linear", false);
  });
  expect(value).toBe(false);
  expect(isInboxProviderEnabled("linear")).toBe(false);

  await act(async () => root.unmount());
});
