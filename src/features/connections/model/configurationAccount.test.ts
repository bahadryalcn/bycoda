import { expect, it } from "vitest";
import { configurationAccountId } from "./configurationAccount";

it("names the account a configuration runs on", () => {
  const claude = { harness: "claude" };
  expect(configurationAccountId({ ...claude, providerAccountId: "work" }, undefined)).toBe("work");
  expect(
    configurationAccountId(
      { ...claude, providerAccountId: null },
      { ...claude, providerAccountId: "work" },
    ),
  ).toBe("default");
  // Back on the saved provider after a detour, with no account in the pick.
  expect(configurationAccountId(claude, { ...claude, providerAccountId: "work" })).toBe("work");
  expect(configurationAccountId(claude, { ...claude, providerAccountId: null })).toBe("default");
  expect(configurationAccountId(claude, { harness: "codex", providerAccountId: "work" })).toBe(
    "default",
  );
  // A draft without an account is created without one.
  expect(configurationAccountId(claude, undefined)).toBe("default");
});
