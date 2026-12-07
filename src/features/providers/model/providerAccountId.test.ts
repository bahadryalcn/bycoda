import { expect, it } from "vitest";
import { distinctProviderAccounts, parseProviderAccountId } from "./providerAccountId";
import { PROVIDER_ACCOUNT_PROVIDERS } from "./providerAccounts";

it("lists a Host's CLI profile once, under the account it is signed in to", () => {
  const catalog = [
    { id: "default", label: "Host default", color: "#111", duplicateOf: "account-1" },
    { id: "account-1", label: "Claude account 1", color: "#222" },
    { id: "account-2", label: "Claude account 2", color: "#333" },
  ];
  expect(distinctProviderAccounts(catalog).map(({ label }) => label)).toEqual([
    "Claude account 1",
    "Claude account 2",
  ]);
  expect(distinctProviderAccounts(catalog, "account-2").map(({ id }) => id)).toEqual([
    "account-1",
    "account-2",
  ]);
  // A conversation already on the CLI profile keeps that profile, named as its sign-in.
  expect(distinctProviderAccounts(catalog, "default")).toEqual([
    { id: "default", label: "Claude account 1", color: "#222", duplicateOf: "account-1" },
    { id: "account-2", label: "Claude account 2", color: "#333" },
  ]);
});

it("accepts an account profile for every provider that has profiles, and none for others", () => {
  for (const provider of PROVIDER_ACCOUNT_PROVIDERS)
    expect(parseProviderAccountId("work-2", provider), provider).toBe("work-2");
  expect(parseProviderAccountId(undefined, "opencode")).toBeUndefined();
  expect(() => parseProviderAccountId("work-2", "opencode")).toThrow("Invalid provider account ID");
  expect(() => parseProviderAccountId("../escape", "grok")).toThrow("Invalid provider account ID");
});
