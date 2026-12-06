import { describe, expect, it } from "vitest";
import { typeaheadStep, type TypeaheadBuffer } from "./typeahead";

const empty: TypeaheadBuffer = { text: "", at: -Infinity };

describe("typeaheadStep", () => {
  it("cycles to the next row for a repeated single letter", () => {
    const first = typeaheadStep(empty, "C", 0);
    expect(first).toMatchObject({ query: "c", firstOffset: 1 });
    const second = typeaheadStep(first.buffer, "c", 100);
    expect(second).toMatchObject({ query: "c", firstOffset: 1 });
  });

  it("keeps the highlighted row for a growing prefix", () => {
    const first = typeaheadStep(empty, "c", 0);
    const second = typeaheadStep(first.buffer, "l", 100);
    expect(second).toMatchObject({ query: "cl", firstOffset: 0 });
    const third = typeaheadStep(second.buffer, "a", 200);
    expect(third).toMatchObject({ query: "cla", firstOffset: 0 });
  });

  it("starts a new lookup after the pause", () => {
    const first = typeaheadStep(empty, "c", 0);
    expect(typeaheadStep(first.buffer, "l", 5000)).toMatchObject({ query: "l", firstOffset: 1 });
  });

  it("treats a repeat after a cycle as a new cycle, not a prefix", () => {
    const first = typeaheadStep(typeaheadStep(empty, "c", 0).buffer, "c", 100);
    expect(typeaheadStep(first.buffer, "l", 200)).toMatchObject({ query: "cl", firstOffset: 0 });
  });
});
