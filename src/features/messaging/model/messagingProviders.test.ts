// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveExperimentalFeature } from "../../settings/public/experimentalFeatures";
import {
  enabledMessagingProviders,
  isMessagingProviderEnabled,
  isPausedMessagingProvider,
} from "./messagingProviders";

describe("messaging provider switch", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it("disables every messaging provider by default and enables each independently", () => {
    expect(enabledMessagingProviders()).toEqual([]);
    for (const provider of ["email", "slack", "discord", "teams"] as const) {
      expect(isMessagingProviderEnabled(provider)).toBe(false);
      expect(isPausedMessagingProvider(provider)).toBe(true);
    }

    saveExperimentalFeature("messaging-email", true);
    saveExperimentalFeature("messaging-slack", true);
    expect(enabledMessagingProviders()).toEqual(["email", "slack"]);
    expect(isMessagingProviderEnabled("slack")).toBe(true);
    expect(isMessagingProviderEnabled("discord")).toBe(false);
    expect(isPausedMessagingProvider("email")).toBe(false);
    expect(isPausedMessagingProvider("discord")).toBe(true);
    expect(isPausedMessagingProvider("teams")).toBe(true);
  });

  it("never treats other integration ids as paused messaging providers", () => {
    expect(isPausedMessagingProvider("github")).toBe(false);
    expect(isPausedMessagingProvider("jira")).toBe(false);
    expect(isPausedMessagingProvider("toString")).toBe(false);
  });
});
