import { expect, it } from "vitest";
import type { MessagingAccount } from "../../../messaging";
import {
  FAILED_SUMMARY,
  loadingSummary,
  summarizeAccounts,
  summarizeAzureDevOps,
  summarizeGithub,
  summarizeJira,
  summarizeLinear,
  summarizeUrl,
} from "./useServiceSummaries";

const account = (over: Partial<MessagingAccount>): MessagingAccount => ({
  id: "a",
  provider: "email",
  label: "Shop mail",
  identity: "shop@example.test",
  config: {},
  connected: true,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

it("reads GitHub CLI state without inventing an account name", () => {
  const base = { connected: false, installed: false, authenticated: false, installing: false };
  expect(
    summarizeGithub({ ...base, connected: true, installed: true, authenticated: true }),
  ).toMatchObject({
    state: "connected",
    label: "Connected",
  });
  expect(summarizeGithub({ ...base, installed: true })).toMatchObject({
    state: "attention",
    label: "Sign in required",
  });
  expect(summarizeGithub({ ...base, installing: true })).toMatchObject({ label: "Installing" });
  expect(summarizeGithub({ ...base, installError: "offline" })).toMatchObject({
    label: "Setup failed",
  });
});

it("shows the host, site or organization of a configured service and nothing secret", () => {
  expect(summarizeUrl({ connected: true, url: "https://gitlab.example.test/team" }).account).toBe(
    "gitlab.example.test",
  );
  expect(
    summarizeAzureDevOps({ connected: true, url: "https://dev.example.test", organization: "shop" })
      .account,
  ).toBe("shop");
  const jira = summarizeJira({ connected: true, site: "shop.example.test" });
  expect(jira.account).toBe("shop.example.test");
  expect(summarizeLinear({ connected: true })).toMatchObject({ state: "connected", account: null });
  expect(summarizeUrl({ connected: false, url: "" })).toMatchObject({
    state: "disconnected",
    account: null,
  });
});

it("summarizes one, several and missing-credential accounts", () => {
  expect(summarizeAccounts([])).toMatchObject({ state: "disconnected" });
  expect(summarizeAccounts([account({})])).toMatchObject({
    state: "connected",
    account: "Shop mail",
  });
  expect(summarizeAccounts([account({}), account({ id: "b" })])).toMatchObject({
    state: "connected",
    account: "2 accounts",
  });
  expect(summarizeAccounts([account({}), account({ id: "b", connected: false })])).toMatchObject({
    state: "attention",
    label: "Credentials missing",
  });
});

it("a failed read keeps the last account and never reads as not connected", () => {
  const failed = FAILED_SUMMARY({ state: "connected", label: "Connected", account: "shop" });
  expect(failed).toMatchObject({ state: "error", label: "Check failed", account: "shop" });
  expect(loadingSummary().state).toBe("loading");
});
