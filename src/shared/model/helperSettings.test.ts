import { expect, it } from "vitest";
import { clearDefaultAccountId, decidedHelpers, onlyDecidedHelpers } from "./helperSettings";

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
});
