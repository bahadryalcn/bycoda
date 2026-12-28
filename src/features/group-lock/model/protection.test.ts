import { describe, expect, it } from "vitest";
import { protectionOf, type ProtectionFacts } from "./protection";

const facts = (part: Partial<ProtectionFacts>): ProtectionFacts => ({
  own: new Set(["secret"]),
  roots: [],
  filings: [],
  ...part,
});
const answer = (part: Partial<ProtectionFacts>) => {
  const { groupIds, names } = protectionOf(facts(part));
  return { groups: [...groupIds].sort(), names: [...names].sort() };
};

describe("protectionOf", () => {
  it.each<[string, Partial<ProtectionFacts>, string[], string[]]>([
    ["a project filed in it", { filings: [["a", "secret"]] }, [], ["a"]],
    [
      "every root of it, on whichever computer",
      {
        roots: [
          ["secret", "a"],
          ["secret", "b"],
        ],
      },
      [],
      ["a", "b"],
    ],
    [
      "a workspace that any of its roots nests in it",
      {
        roots: [
          ["shop", "a"],
          ["shop", "b"],
        ],
        filings: [
          ["b", "secret"],
          ["member", "shop"],
        ],
      },
      ["shop"],
      ["a", "b", "member"],
    ],
    [
      "a workspace nested in it only elsewhere",
      { roots: [["shop", "a"]], parents: [["shop", "secret"]] },
      ["shop"],
      ["a"],
    ],
    [
      "every name of a folder in it, over several links",
      {
        filings: [["old", "secret"]],
        sameFolder: [
          ["old", "new"],
          ["alias", "new"],
          ["x", "y"],
        ],
      },
      [],
      ["alias", "new", "old"],
    ],
    [
      "a project that an open group holds as well",
      { roots: [["secret", "a"]], filings: [["a", "open"]] },
      [],
      ["a"],
    ],
  ])("covers %s", (_case, part, groups, names) => {
    expect(answer(part)).toEqual({ groups: ["secret", ...groups].sort(), names });
    expect(answer({ ...part, own: new Set() })).toEqual({ groups: [], names: [] });
  });

  it("does not nest a workspace in another one, and keeps the rest open", () => {
    const roots = [
      ["secret", "a"],
      ["shop", "a"],
      ["shop", "b"],
    ] as const;
    expect(
      answer({
        roots,
        filings: [
          ["b", "secret"],
          ["member", "shop"],
        ],
      }),
    ).toEqual({
      groups: ["secret"],
      names: ["a", "b"],
    });
  });

  it("ends when names point at each other", () => {
    const sameFolder = [
      ["a", "b"],
      ["b", "a"],
      ["b", "c"],
    ] as const;
    expect(answer({ sameFolder, filings: [["c", "secret"]] }).names).toEqual(["a", "b", "c"]);
  });
});
