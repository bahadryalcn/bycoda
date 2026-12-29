import { describe, expect, it } from "vitest";
import { PEOPLE_PAGE_SIZE, audienceQuery } from "./useAudienceData";
import { SEGMENT_LIST, STATIC_LIST } from "./audienceTestKit";

describe("audienceQuery", () => {
  it("asks for everyone when no list and no search text is set", () => {
    expect(audienceQuery(undefined, "")).toEqual({});
    expect(audienceQuery(undefined, "   ")).toEqual({});
  });

  it("puts the trimmed search text into the filter", () => {
    expect(audienceQuery(undefined, "  ada ")).toEqual({ filter: { query: "ada" } });
  });

  it("keeps a static list by id and adds the search beside it", () => {
    expect(audienceQuery(STATIC_LIST, "")).toEqual({ listId: "l1" });
    expect(audienceQuery(STATIC_LIST, "ada")).toEqual({ listId: "l1", filter: { query: "ada" } });
  });

  it("searches inside a segment without losing the segment's own conditions", () => {
    expect(audienceQuery(SEGMENT_LIST, "ada")).toEqual({
      filter: { language: "tr", query: "ada" },
    });
    expect(SEGMENT_LIST.filter).toEqual({ language: "tr" });
  });

  it("keeps the saved segment text query when adding a narrower search", () => {
    const list = { ...SEGMENT_LIST, filter: { language: "tr", query: "Ada" } };
    expect(audienceQuery(list, "Hopper")).toEqual({ listId: list.id, search: "Hopper" });
  });

  it("loads one hundred people per page", () => {
    expect(PEOPLE_PAGE_SIZE).toBe(100);
  });

  it("merges live quick filters with search on All people and static lists, without altering smart lists", () => {
    expect(audienceQuery(undefined, "ada", { platforms: ["x"], stages: ["replied"] })).toEqual({
      filter: { platforms: ["x"], stages: ["replied"], query: "ada" },
    });
    expect(audienceQuery(STATIC_LIST, "", { tags: ["vip"] })).toEqual({
      listId: "l1",
      filter: { tags: ["vip"] },
    });
    expect(audienceQuery(SEGMENT_LIST, "", { platforms: ["x"] })).toEqual({
      filter: { language: "tr" },
    });
  });
});
