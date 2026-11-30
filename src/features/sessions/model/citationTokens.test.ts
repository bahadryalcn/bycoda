import { describe, expect, it } from "vitest";
import {
  citationClipboard,
  citationTokensRestored,
  dropCitations,
  fileCitationsDroppedByEdit,
  findCitationTokens,
  pastedCitations,
  removeCitationFromText,
  splitCitationTokens,
} from "./citationTokens";
import { deleteTokenAtCaret, findTokens } from "./attachmentTokens";
import { chatCitationToken, type ComposerCitation } from "./chatCitation";

const fileComment = (id: string, line: number, comment: string): ComposerCitation => ({
  version: 1,
  id,
  text: "let x = 1;",
  comment,
  file: { path: "tests/wave2.rs", line, kind: "add" },
});

const messageQuote: ComposerCitation = {
  version: 1,
  id: "quote",
  text: "earlier answer",
  comment: "",
  sessionId: "s",
  blockId: "b",
  sourceText: "earlier answer",
  occurrence: 0,
};

it("treats a terminal result like a file comment: it lives and travels with its chip", () => {
  const result: ComposerCitation = {
    version: 1,
    id: "run",
    text: "2 passed",
    comment: "",
    terminal: {
      command: "pnpm test",
      cwd: "/work/shop",
      shell: "bash",
      exitCode: 0,
      truncated: false,
    },
  };
  expect(fileCitationsDroppedByEdit("a [quote2]", "a ", [messageQuote, result])).toEqual([1]);
  const copied = citationClipboard("[quote1] and [quote2]", [messageQuote, result])!;
  expect(copied.plain).toBe("and pnpm test");
  expect(pastedCitations(copied.payload, 3)).toMatchObject({
    text: "and [quote4]",
    citations: [{ text: "2 passed", terminal: { command: "pnpm test" } }],
  });
});

describe("file comment lifetime", () => {
  const citations = [fileComment("a", 244, "first"), messageQuote, fileComment("c", 250, "third")];

  it("lets an undo restore comments only when their tokens are back in the text", () => {
    const before = { citations };
    const after = { citations: [citations[1], citations[2]] };
    expect(citationTokensRestored("x [quote1] [quote3]", before, after)).toBe(true);
    expect(citationTokensRestored("x [quote2] [quote3]", before, after)).toBe(false);
    expect(citationTokensRestored("x [quote1]", before, before)).toBe(false);
  });

  it("drops a file comment when an edit removes its last token", () => {
    expect(fileCitationsDroppedByEdit("x [quote1] y", "x  y", citations)).toEqual([0]);
  });

  it("keeps a file comment that still has a token or never had one", () => {
    expect(fileCitationsDroppedByEdit("[quote1] [quote1]", "[quote1] ", citations)).toEqual([]);
    expect(fileCitationsDroppedByEdit("plain", "plai", citations)).toEqual([]);
  });

  it("keeps a message quote whose token is deleted", () => {
    expect(fileCitationsDroppedByEdit("x [quote2]", "x ", citations)).toEqual([]);
  });

  it("drops citations and renumbers the remaining tokens", () => {
    const result = dropCitations("a  b [quote2] c [quote3]", citations, [0]);
    expect(result.text).toBe("a  b [quote1] c [quote2]");
    expect(result.citations.map((citation) => citation.id)).toEqual(["quote", "c"]);
  });

  it("carries cut tokens with their comments and renumbers them on paste", () => {
    const clipboard = citationClipboard("see [quote3] here", citations);
    expect(clipboard?.plain).toBe("see wave2.rs L250 here");
    const payload = clipboard?.payload;
    const pasted = pastedCitations(payload!, 2);
    expect(pasted?.text).toBe("see [quote3] here");
    expect(pasted?.citations).toHaveLength(1);
    expect(pasted?.citations[0]).toMatchObject({ comment: "third", file: { line: 250 } });
    expect(pasted?.citations[0].id).not.toBe("c");

    const intoEmpty = pastedCitations(payload!, 0);
    expect(intoEmpty?.text).toBe("see [quote1] here");
  });

  it("leaves message quotes out of the clipboard so a paste never duplicates one", () => {
    expect(citationClipboard("only [quote2]", citations)).toBeNull();
    const mixed = citationClipboard("[quote1] and [quote2]", citations);
    expect(mixed?.plain).toBe("wave2.rs L244 and");
    expect(pastedCitations(mixed!.payload, 0)?.citations.map((c) => c.comment)).toEqual(["first"]);
  });

  it("puts nothing special on the clipboard for text without tokens", () => {
    expect(citationClipboard("plain words", citations)).toBeNull();
    expect(pastedCitations("plain words", 0)).toBeNull();
  });
});

describe("citation tokens", () => {
  it("finds only tokens for existing citations, outside code and words", () => {
    const text = "see [quote1] and [quote3], `[quote2]`, arr[quote1] then [quote2]";
    expect(findCitationTokens(text, 2).map((match) => match.token)).toEqual([
      "[quote1]",
      "[quote2]",
    ]);
    expect(findCitationTokens(text, 0)).toEqual([]);
  });

  it("splits text around quote tokens", () => {
    expect(splitCitationTokens("a [quote1] b", 1)).toEqual([
      { text: "a " },
      { token: "[quote1]", index: 0 },
      { text: " b" },
    ]);
  });

  it("removes a citation token and renumbers the rest", () => {
    expect(removeCitationFromText("x [quote1] y [quote2] z [quote3]", 3, 0)).toBe(
      "x y [quote1] z [quote2]",
    );
    expect(removeCitationFromText("x [quote1]", 1, 5)).toBe("x [quote1]");
  });

  it("does not treat quote tokens as attachment tokens", () => {
    expect(
      findTokens("[quote1] [image1]", [{ kind: "image", size: 1 }]).map((m) => m.token),
    ).toEqual(["[image1]"]);
  });

  it("deletes a whole quote token with backspace when passed as an extra token", () => {
    expect(deleteTokenAtCaret("hi [quote1] there", 11, "back", [], [chatCitationToken(0)])).toEqual(
      {
        text: "hi there",
        caret: 3,
      },
    );
  });
});
