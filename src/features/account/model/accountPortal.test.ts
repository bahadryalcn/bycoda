import { afterEach, expect, it, vi } from "vitest";
import {
  accountAppearancesUrl,
  accountAppearanceUrl,
  accountWebUrl,
  deleteAccountUrl,
  exportDataUrl,
  securityUrl,
} from "./accountPortal";

afterEach(() => vi.unstubAllEnvs());

it("has no links when the portal is not configured", () => {
  vi.stubEnv("VITE_BYCODA_ACCOUNT_PORTAL_URL", "");
  expect([
    accountWebUrl(),
    securityUrl(),
    deleteAccountUrl(),
    exportDataUrl(),
    accountAppearancesUrl(),
    accountAppearanceUrl("abc123"),
  ]).toEqual([null, null, null, null, null, null]);
});

it("builds the portal pages from the configured origin", () => {
  vi.stubEnv("VITE_BYCODA_ACCOUNT_PORTAL_URL", "https://portal.example.test/ignored/");
  expect(securityUrl()).toBe("https://portal.example.test/security?lang=en");
  expect(deleteAccountUrl()).toBe("https://portal.example.test/delete?lang=en");
  expect(exportDataUrl()).toBe("https://portal.example.test/export?lang=en");
  expect(accountWebUrl()).toBe("https://portal.example.test/?lang=en");
  expect(accountAppearancesUrl()).toBe("https://portal.example.test/appearances?lang=en");
  expect(accountAppearanceUrl("abc_123-XYZ")).toBe(
    "https://portal.example.test/appearances/abc_123-XYZ?lang=en",
  );
  expect(accountAppearanceUrl("a/b c")).toBe(
    "https://portal.example.test/appearances/a%2Fb%20c?lang=en",
  );
  expect(accountAppearanceUrl("   ")).toBeNull();
});

it("rejects insecure or malformed portal origins", () => {
  for (const bad of ["http://portal.example.test", "javascript:alert(1)", "not a url"]) {
    vi.stubEnv("VITE_BYCODA_ACCOUNT_PORTAL_URL", bad);
    expect(securityUrl(), bad).toBeNull();
  }
  vi.stubEnv("VITE_BYCODA_ACCOUNT_PORTAL_URL", "http://127.0.0.1:5000");
  expect(securityUrl()).toBe("http://127.0.0.1:5000/security?lang=en");
});
