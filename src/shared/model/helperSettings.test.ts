import { expect, it } from "vitest";
import {
  clearDefaultAccountId,
  decidedHelpers,
  implicitHelperAccountId,
  hostImplicitAccount,
  onlyDecidedHelpers,
} from "./helperSettings";

it("decides the changed and repicked helpers, with Claude's own setting for the same one", () => {
  const before = { effort: "low", crossAdvisor: "null", imageModels: "[]" };
  expect(decidedHelpers(before, { ...before, effort: "high" })).toEqual([]);
  expect(decidedHelpers(before, before, "effort")).toEqual([]);
  expect(decidedHelpers(before, before, "crossAdvisor")).toEqual(["crossAdvisor", "advisor"]);
  // Removing a value is a choice too.
  expect(decidedHelpers(before, { effort: "low", crossAdvisor: "null" })).toEqual(["imageModels"]);
  expect(onlyDecidedHelpers(before, ["imageModels"])).toEqual({ effort: "low", imageModels: "[]" });
});

it("names a default account only when there is exactly one", () => {
  expect(clearDefaultAccountId([])).toBe("default");
  expect(clearDefaultAccountId([{ id: "default" }, { id: "work", isDefault: true }])).toBe("work");
  expect(
    clearDefaultAccountId([
      { id: "default", isDefault: true },
      { id: "work", isDefault: true },
    ]),
  ).toBeUndefined();
  // When managed accounts exist without the default (e.g. default signed out), never pick unmanaged "default".
  expect(clearDefaultAccountId([{ id: "default" }, { id: "work", isDefault: false }])).toBe("work");
  expect(
    clearDefaultAccountId([
      { id: "default" },
      { id: "work", isDefault: false },
      { id: "team", isDefault: false },
    ]),
  ).toBeUndefined();
});

it("reads a helper without an account as one account, or as none", () => {
  const work = { id: "work" };
  // The original profile keeps what it always meant while it is one of the owner's accounts.
  expect(implicitHelperAccountId([{ id: "default" }, work])).toBe("default");
  expect(implicitHelperAccountId([work])).toBe("work");
  expect(implicitHelperAccountId([work, { id: "home" }])).toBeUndefined();
  expect(implicitHelperAccountId([])).toBeUndefined();
});

it("ignores Host profiles that are not the owner's accounts", () => {
  const system = { id: "default" };
  const work = { id: "work", isDefault: true };
  expect(hostImplicitAccount([system, work])).toBe("work");
  expect(hostImplicitAccount([system, work, { id: "home", isDefault: false }])).toBeUndefined();
  expect(hostImplicitAccount([{ ...system, isDefault: false }, work])).toBe("default");
  // A Host that has no account list yet keeps its original profile.
  expect(hostImplicitAccount([system, { id: "work" }])).toBe("default");
});
