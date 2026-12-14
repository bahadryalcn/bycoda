import { describe, expect, it } from "vitest";
import { fuzzyIncludes, fuzzyMatch, prepareFuzzyQuery, scorePath } from "./fuzzy";

it("accepts the same texts for filtering as for ranked fuzzy matching", () => {
  const texts = ["", "a_x_ab", "İ😀𐐀File", "İΟΣ", "Fix sidebar search"];
  for (const query of ["", " ", "aa ab", "ab ab", "file İ", "😀𐐨", "ος", "srh fix", "absent"]) {
    const needle = prepareFuzzyQuery(query);
    for (const text of texts) {
      expect(fuzzyIncludes(needle, text)).toBe(fuzzyMatch(needle, text) !== null);
    }
  }
});

describe("fuzzy highlight offsets", () => {
  it("picks the earliest best single-character boundary and keeps the oversized fallback", () => {
    expect(fuzzyMatch("s", "asS/s/s")).toEqual({ score: 13, positions: [4] });
    expect(fuzzyMatch("s", "as/s" + "x".repeat(16_384))?.positions).toEqual([1]);
    expect(fuzzyMatch("s", "İs/s")?.positions).toEqual([3]);
  });

  it("maps lowercase expansions back to original UTF-16 positions", () => {
    expect(fuzzyMatch("file", "İFile")?.positions).toEqual([1, 2, 3, 4]);
    expect(fuzzyMatch("file", "İİFile")?.positions).toEqual([2, 3, 4, 5]);
    expect(fuzzyMatch("file", "😀İFile")?.positions).toEqual([3, 4, 5, 6]);
  });

  it("matches expanded query characters without duplicate highlight positions", () => {
    expect(fuzzyMatch("İ", "İ")?.positions).toEqual([0]);
    expect(fuzzyMatch("i", "İ")?.positions).toEqual([0]);
    expect(fuzzyMatch("\u0307", "İ")?.positions).toEqual([0]);
    expect(fuzzyMatch("İf", "İFile")?.positions).toEqual([0, 1]);
  });

  it("preserves supplementary-character code units and context-sensitive matching", () => {
    expect(fuzzyMatch("𐐨f", "İ𐐀File")?.positions).toEqual([1, 2, 3]);
    expect(fuzzyMatch("ος", "İΟΣ")?.positions).toEqual([1, 2]);
  });

  it("maps each prepared query token and filename offset", () => {
    expect(fuzzyMatch(prepareFuzzyQuery("file name"), "İFile İName")?.positions).toEqual([
      1, 2, 3, 4, 7, 8, 9, 10,
    ]);
    expect(scorePath("file", "src/İFile", "İFile")?.positions).toEqual([5, 6, 7, 8]);
    expect(scorePath("file", "İFile/other", "other")?.positions).toEqual([1, 2, 3, 4]);
  });

  it("keeps ASCII scores, misses and empty-query behavior", () => {
    expect(fuzzyMatch("file", "File")).toEqual({ score: 58, positions: [0, 1, 2, 3] });
    expect(fuzzyMatch("file", "src/File")).toEqual({ score: 54, positions: [4, 5, 6, 7] });
    expect(fuzzyMatch("f", "myFile")).toEqual({ score: 10, positions: [2] });
    expect(fuzzyMatch("missing", "İFile")).toBeNull();
    expect(fuzzyMatch(" ", "İFile")).toEqual({ score: 0, positions: [] });
  });

  it("uses original boundaries for scoring after an expansion", () => {
    expect(fuzzyMatch("file", "İ/File")).toEqual({ score: 55, positions: [2, 3, 4, 5] });
  });
});

describe("fuzzy best alignment", () => {
  it("scores and highlights the consecutive word-start run, not the leftmost scatter", () => {
    expect(fuzzyMatch("ab", "a_x_ab")).toEqual({ score: 24, positions: [4, 5] });
    expect(fuzzyMatch("ab", "xaxbab")).toEqual({ score: 10, positions: [4, 5] });
  });

  it("ranks a contiguous match above a scattered one", () => {
    const contiguous = fuzzyMatch("ab", "a_x_ab");
    // Give both alignments the same word-boundary bonus and text length.
    const scattered = fuzzyMatch("ab", "a_xxxb");
    expect(contiguous && scattered && contiguous.score > scattered.score).toBe(true);
  });

  it("breaks equal scores toward the earliest alignment", () => {
    expect(fuzzyMatch("a", "a a")).toEqual({ score: 17, positions: [0] });
  });

  it("lists a character shared by several tokens once", () => {
    expect(fuzzyMatch("ab a", "ab")).toEqual({ score: 46, positions: [0, 1] });
  });

  it("keeps the leftmost alignment for inputs beyond the search bound", () => {
    const text = `${"x".repeat(10_000)}a_x_ab`;
    expect(fuzzyMatch("ab", text)?.positions).toEqual([10_000, 10_005]);
  });
});
