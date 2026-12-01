import { describe, expect, it } from "vitest";
import {
  citationClipboard,
  citationPlainText,
  citationProse,
  citationsAfterEdit,
  compactCitations,
  findCitationTokens,
  joinCitationMessages,
  pastedCitations,
  removeCitation,
  removeCitationFromText,
  serializeCitationDraft,
  splitCitationTokens,
} from "./citationTokens";
import { deleteTokenAtCaret, findTokens } from "./attachmentTokens";
import {
  chatCitationToken,
  extractChatCitations,
  withChatCitations,
  type ComposerCitation,
} from "./chatCitation";
import { terminalResultFixture } from "./terminalResult.fixture";

describe("readable message text", () => {
  const other: ComposerCitation = {
    ...terminalResultFixture,
    id: "other",
    terminal: { ...terminalResultFixture.terminal, command: "pnpm lint" },
  };

  it("names every result once the text mentions it, and lists the others", () => {
    const text = withChatCitations("Why does [quote1] fail?", [terminalResultFixture, other]);
    expect(citationPlainText(text)).toBe("Why does pnpm test fail?\npnpm lint");
    expect(citationPlainText(withChatCitations("", [other]))).toBe("pnpm lint");
  });

  it("keeps only the typed words as prose", () => {
    expect(citationProse(withChatCitations("Fix it", [other]))).toBe("Fix it");
    expect(citationProse(withChatCitations("[quote1]", [other])).trim()).toBe("");
  });

  it("joins messages so every token still names its own result", () => {
    const joined = joinCitationMessages([
      "Look at this.",
      withChatCitations("Why does [quote1] fail?", [terminalResultFixture]),
      withChatCitations("", [{ ...terminalResultFixture, id: "alone" }]),
      withChatCitations("And [quote1]?", [other]),
    ]);
    const { text, citations } = extractChatCitations(joined);
    expect(text).toBe("Look at this.\n\nWhy does [quote1] fail?\n\nAnd [quote3]?");
    expect(citations.map((citation) => citation.id)).toEqual(["run", "alone", "other"]);
    expect(joinCitationMessages(["One", "Two"])).toBe("One\n\nTwo");
  });

  it("leaves a message without citations alone, even when it spells a token", () => {
    expect(citationPlainText("Use [quote1] here")).toBe("Use [quote1] here");
    expect(citationProse("Use [quote1] here")).toBe("Use [quote1] here");
  });
});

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
  const list: ComposerCitation[] = [messageQuote, result];
  const dropped = citationsAfterEdit("a [quote2]", "a ", list);
  expect(dropped).toEqual([messageQuote, { ...result, dropped: true }]);
  expect(citationsAfterEdit("a ", "a [quote2]", dropped)).toEqual(list);
  expect(removeCitation("a [quote2]", list, 1)).toEqual({ text: "a", citations: dropped });
  const copied = citationClipboard("[quote1] and [quote2]", [messageQuote, result])!;
  expect(copied.plain).toBe("and pnpm test");
  expect(pastedCitations(copied.payload, 3)).toMatchObject({
    text: "and [quote4]",
    citations: [{ text: "2 passed", terminal: { command: "pnpm test" } }],
  });
});

describe("file comment lifetime", () => {
  const citations = [fileComment("a", 244, "first"), messageQuote, fileComment("c", 250, "third")];

  const droppedIds = (list: ComposerCitation[]) =>
    list.filter((citation) => citation.dropped).map((citation) => citation.id);

  it("drops a file comment with its last token, in place, and revives it with the token", () => {
    const dropped = citationsAfterEdit("[quote1] [quote3]", " [quote3]", citations);
    expect(dropped.map((citation) => citation.id)).toEqual(["a", "quote", "c"]);
    expect(droppedIds(dropped)).toEqual(["a"]);
    // Typing in between changes nothing; an undo that reaches back past it still revives.
    expect(citationsAfterEdit(" [quote3]", " [quote3]!", dropped)).toBe(dropped);
    expect(citationsAfterEdit(" [quote3]!", "[quote1] [quote3]", dropped)).toEqual(citations);
  });

  it("keeps a file comment that still has a token or never had one", () => {
    expect(citationsAfterEdit("[quote1] [quote1]", "[quote1] ", citations)).toBe(citations);
    expect(citationsAfterEdit("plain", "plai", citations)).toBe(citations);
  });

  it("keeps a message quote whose token is deleted", () => {
    expect(citationsAfterEdit("x [quote2]", "x ", citations)).toBe(citations);
  });

  it("leaves dropped comments out of the saved draft and renumbers the rest there only", () => {
    const dropped = citationsAfterEdit("[quote1]", "", citations);
    const result = compactCitations("a  b [quote2] c [quote3]", dropped);
    expect(result.text).toBe("a  b [quote1] c [quote2]");
    expect(result.citations.map((citation) => citation.id)).toEqual(["quote", "c"]);
    const saved = extractChatCitations(serializeCitationDraft("[quote3]", dropped));
    expect(saved).toEqual({ text: "[quote2]", citations: [citations[1], citations[2]] });
  });

  it("removes a file comment by its row without moving other numbers", () => {
    const file = removeCitation("x [quote1] y [quote3]", citations, 0);
    expect(file.text).toBe("x y [quote3]");
    expect(droppedIds(file.citations)).toEqual(["a"]);
    const quote = removeCitation("x [quote2] y [quote3]", citations, 1);
    expect(quote.text).toBe("x y [quote2]");
    expect(quote.citations.map((citation) => citation.id)).toEqual(["a", "c"]);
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
