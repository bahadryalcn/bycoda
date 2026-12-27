import { describe, expect, it } from "vitest";
import type { SocialList } from "../../model/audience";
import {
  ALL_STAGES,
  errorMessage,
  isCommentersList,
  isFilterEmpty,
  peopleScope,
  rateText,
  stageTone,
  uniqueTags,
  visibleTags,
} from "./audienceModel";

describe("stageTone", () => {
  it("maps each stage to its badge tone", () => {
    expect(ALL_STAGES.map((stage) => [stage, stageTone(stage)])).toEqual([
      ["new", "neutral"],
      ["contacted", "info"],
      ["replied", "accent"],
      ["interested", "warning"],
      ["customer", "success"],
      ["closed", "neutral"],
      ["opted_out", "danger"],
    ]);
  });
});

describe("visibleTags", () => {
  it("shows everything when it fits", () => {
    expect(visibleTags(["a", "b"])).toEqual({ shown: ["a", "b"], hidden: 0 });
    expect(visibleTags([])).toEqual({ shown: [], hidden: 0 });
  });

  it("folds the rest into a count", () => {
    expect(visibleTags(["a", "b", "c", "d", "e"])).toEqual({ shown: ["a", "b"], hidden: 3 });
    expect(visibleTags(["a", "b", "c"], 1)).toEqual({ shown: ["a"], hidden: 2 });
  });
});

describe("errorMessage", () => {
  it("shows the Host reason of an Error and a generic sentence for anything else", () => {
    expect(errorMessage(new Error("Rate limit reached."))).toBe("Rate limit reached.");
    expect(errorMessage(new Error(""))).toBe("Something went wrong. Try again.");
    expect(errorMessage("boom")).toBe("Something went wrong. Try again.");
    expect(errorMessage(undefined)).toBe("Something went wrong. Try again.");
  });
});

describe("isCommentersList", () => {
  it("is true only for the ready-made commenters list", () => {
    const base = { id: "l", name: "Commenters", kind: "static", projectIds: [], createdAt: 1 };
    expect(isCommentersList({ ...base, system: "commenters" } as SocialList)).toBe(true);
    expect(isCommentersList(base as SocialList)).toBe(false);
  });
});

const staticList = {
  id: "l1",
  name: "Buyers",
  kind: "static",
  projectIds: [],
  createdAt: 1,
} as SocialList;
const segment = {
  id: "s1",
  name: "Turkish",
  kind: "dynamic",
  filter: { language: "tr" },
  projectIds: [],
  createdAt: 1,
} as SocialList;

describe("peopleScope", () => {
  it("queries a static list by its id", () => {
    expect(peopleScope(staticList)).toEqual({ listId: "l1" });
  });

  it("evaluates a dynamic segment from its filter", () => {
    expect(peopleScope(segment)).toEqual({ filter: { language: "tr" } });
  });

  it("queries everyone when no list is selected", () => {
    expect(peopleScope(undefined)).toEqual({});
  });
});

describe("uniqueTags", () => {
  it("trims, drops empty values and keeps the first spelling of duplicates", () => {
    expect(uniqueTags([" vip ", "", "vip", "lead", "  "])).toEqual(["vip", "lead"]);
  });
});

describe("isFilterEmpty", () => {
  it("is true only when no condition is set", () => {
    expect(isFilterEmpty({})).toBe(true);
    expect(isFilterEmpty({ tags: [] })).toBe(true);
    expect(isFilterEmpty({ minScore: 0 })).toBe(false);
    expect(isFilterEmpty({ platforms: ["x"] })).toBe(false);
  });
});

describe("rateText", () => {
  it("shows a dash when nothing was sent, so an empty board never reads as 0%", () => {
    expect(rateText(0, 0)).toBe("–");
  });

  it("formats the share as a percentage", () => {
    expect(rateText(1, 10)).toBe("10%");
  });
});
