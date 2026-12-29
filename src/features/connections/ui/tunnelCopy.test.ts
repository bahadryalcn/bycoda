// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import { issueCopy } from "./tunnelCopy";

afterEach(async () => {
  await setLanguagePreference("en");
});

it("explains exhausted Tailscale Funnel ports distinctly from connection failures in all locales", async () => {
  expect(issueCopy("funnel-ports-busy")).toContain("443, 8443, 10000");
  expect(issueCopy("funnel-ports-busy")).not.toBe(issueCopy("connection-failed"));
  expect(issueCopy("funnel-ports-busy", "Home Mac")).toContain("Home Mac");

  await setLanguagePreference("de");
  const localized = issueCopy("funnel-ports-busy");
  expect(localized).toContain("443, 8443, 10000");
  expect(localized).not.toContain("are already in use");
  expect(issueCopy("funnel-ports-busy", "Home Mac")).toContain("Home Mac");
});
