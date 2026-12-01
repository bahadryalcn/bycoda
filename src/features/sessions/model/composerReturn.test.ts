import { describe, expect, it } from "vitest";
import { providerCommand, skillInvocationTokens } from "../../skills/public/commandText";
import { attachmentDraftTokens, attachmentTokens, findTokens } from "./attachmentTokens";
import { MAX_ATTACHMENTS } from "./attachments";
import { extractChatCitations, withChatCitations } from "./chatCitation";
import { joinMessages, joinReturnedMessage } from "./composerReturn";
import type { Attachment } from "./session";
import { parseShellCommand } from "./shellRun";
import { terminalResultFixture } from "./terminalResult.fixture";

const item = (id: string, over: Partial<Attachment> = {}): Attachment => ({
  id,
  name: `${id}.png`,
  mimeType: "image/png",
  kind: "image",
  size: 2048,
  ...over,
});
const doc = (id: string) =>
  item(id, { kind: "file", name: `${id}.txt`, mimeType: "text/plain", size: 10 });
const only = (text: string, ...attachments: Attachment[]) => ({ text, attachments });
/** The ids of the files that the tokens name, in text order. */
const named = ({ text, attachments }: { text: string; attachments: Attachment[] }) =>
  findTokens(text, attachments).map((match) => attachments[match.index].id);

describe("joinMessages", () => {
  it("keeps the order with an empty line and leaves out empty texts", () => {
    expect(joinMessages([only("One"), only(" "), only("Two\n")]).text).toBe("One\n\nTwo\n");
    expect(joinMessages([only("  as typed  ")]).text).toBe("  as typed  ");
    expect(joinMessages([])).toEqual(only(""));
  });

  it("keeps [image1] and [file1] of every message on its own file", () => {
    const joined = joinMessages([
      only("See [image1] and [file1]", item("a"), doc("b")),
      only("Not [image1] but [file1]", item("c"), doc("d")),
    ]);
    expect(joined.text.startsWith("See [image1] and [file1]\n\nNot ")).toBe(true);
    expect(joined.attachments.map((entry) => entry.id)).toEqual(["a", "b", "c", "d"]);
    expect(named(joined)).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps each spelling, named references and code", () => {
    const second = item("b", { size: 4096 });
    const [draftToken] = attachmentDraftTokens([second]);
    const [shortToken] = attachmentTokens([second]);
    const reference = "[Image: b.png; ref=b]";
    const joined = joinMessages([
      only("First", item("a")),
      only(`${draftToken} ${shortToken} ${reference} \`[image1]\``, second),
    ]);
    const all = joined.attachments;
    expect(joined.text).toBe(
      `First\n\n${attachmentDraftTokens(all)[1]} ${attachmentTokens(all)[1]} ${reference} \`[image1]\``,
    );
    expect(named(joined)).toEqual(["b", "b", "b"]);
  });

  it("adds a shared file once, and its tokens name the kept copy", () => {
    const copy = item("a-again", { path: "/work/shop/a.png" });
    const joined = joinMessages([
      only("[image1]", item("a", { path: "/work/shop/a.png" })),
      only("[image1] [image2] [Image: a.png; ref=a-again]", copy, item("b")),
    ]);
    expect(joined.attachments.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(named(joined)).toEqual(["a", "a", "b", "a"]);
  });

  it("keeps the same path on another computer as its own file", () => {
    const joined = joinMessages([
      only("", item("a", { path: "/a.png" })),
      only("", item("b", { path: "/a.png", hostEnvironmentId: "other" })),
    ]);
    expect(joined.attachments.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("keeps two versions of the same path", () => {
    const path = "/shop/a.png";
    const version = (id: string, over: Partial<Attachment>) =>
      only("[image1]", item(id, { path, ...over }));
    for (const [first, second] of [
      [{ size: 2048 }, { size: 4096 }],
      [{ data: "old" }, { data: "new" }],
      [{ data: "old" }, {}],
    ]) {
      const joined = joinMessages([version("a", first), version("b", second)]);
      expect(joined.attachments.map((entry) => entry.id)).toEqual(["a", "b"]);
      expect(named(joined)).toEqual(["a", "b"]);
    }
  });

  it("never replaces a file that works with a missing one", () => {
    const joined = joinMessages([
      only("[image1]", item("a", { missing: true })),
      only("[image1]", item("a", { data: "abc", size: 4096 })),
    ]);
    expect(joined.attachments).toEqual([item("a", { data: "abc" })]);
    expect(named(joined)).toEqual(["a", "a"]);
    const byPath = joinMessages([
      only("", item("a", { path: "/a.png", missing: true })),
      only("", item("b", { path: "/a.png" })),
    ]);
    expect(byPath.attachments.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("keeps every file when the messages together are over the limit", () => {
    const files = (prefix: string) =>
      Array.from({ length: MAX_ATTACHMENTS }, (_, index) => item(`${prefix}${index}`));
    const joined = joinMessages([only("", ...files("a")), only("[image1]", ...files("b"))]);
    expect(joined.attachments).toHaveLength(MAX_ATTACHMENTS * 2);
    expect(named(joined)).toEqual(["b0"]);
  });

  it("keeps every [quote1] on its own result, also without a token", () => {
    const result = (id: string) => ({ ...terminalResultFixture, id });
    const joined = joinMessages([
      only("Look at this."),
      only(withChatCitations("Why does [quote1] fail?", [result("run")])),
      only(withChatCitations("", [result("alone")])),
      only(withChatCitations("And [quote1]?", [result("other")])),
      only(withChatCitations("Again [quote1]", [result("run")])),
    ]);
    const { text, citations } = extractChatCitations(joined.text);
    expect(text).toBe(
      "Look at this.\n\nWhy does [quote1] fail?\n\nAnd [quote3]?\n\nAgain [quote1]",
    );
    expect(citations.map((citation) => citation.id)).toEqual(["run", "alone", "other"]);
  });

  it("keeps both versions of an edited result under different ids", () => {
    const edited = { ...terminalResultFixture, comment: "Look at the last line" };
    const joined = joinMessages([
      only(withChatCitations("[quote1]", [terminalResultFixture])),
      only(withChatCitations("[quote1]", [edited])),
    ]);
    const { text, citations } = extractChatCitations(joined.text);
    expect(text).toBe("[quote1]\n\n[quote2]");
    expect(citations.map((citation) => citation.comment)).toEqual(["", edited.comment]);
    expect(citations[1].id).not.toBe(citations[0].id);
  });
});

describe("joinReturnedMessage", () => {
  it("puts the returned message before the draft", () => {
    const joined = joinReturnedMessage(
      only(withChatCitations("Old [quote1] [image1]", [terminalResultFixture]), item("a")),
      only(
        withChatCitations("New [quote1] [image1]", [{ ...terminalResultFixture, id: "new" }]),
        item("b"),
      ),
    );
    const { text, citations } = extractChatCitations(joined.text);
    expect(text.startsWith("Old [quote1] [image1]\n\nNew [quote2] ")).toBe(true);
    expect(citations.map((citation) => citation.id)).toEqual(["run", "new"]);
    expect(named({ text, attachments: joined.attachments })).toEqual(["a", "b"]);
  });

  it("does not add the same message twice, but keeps a changed one", () => {
    const returned = only("Same [image1]", item("a"));
    expect(joinReturnedMessage(returned, returned)).toEqual({
      ...returned,
      caret: returned.text.length,
      changed: false,
    });
    expect(joinReturnedMessage(only("Same"), only("Same, changed")).text).toBe(
      "Same\n\nSame, changed",
    );
    expect(joinReturnedMessage(only("Same"), only("Same", item("b"))).attachments).toHaveLength(1);
  });

  it.each([
    only("Old [image1]\r\nline", item("a")),
    only("/epic Plan the shop"),
    only(withChatCitations("Why [quote1]?", [terminalResultFixture])),
  ])("keeps the draft when the same message returns again: %o", (returned) => {
    const first = joinReturnedMessage(returned, only("New [image1]", item("b")));
    const second = joinReturnedMessage(returned, first);
    expect(second).toEqual({ ...first, changed: false });
    // The composer can spell the same tokens with their file names.
    const { text, citations } = extractChatCitations(first.text);
    const drafts = attachmentDraftTokens(first.attachments);
    const matches = findTokens(text, first.attachments);
    const spelled = matches.reduceRight(
      (value, { start, end, index }) => value.slice(0, start) + drafts[index] + value.slice(end),
      text,
    );
    const again = joinReturnedMessage(
      returned,
      only(withChatCitations(spelled, citations), ...first.attachments),
    );
    expect(extractChatCitations(again.text).text).toBe(spelled);
    expect(spelled.slice(again.caret)).toMatch(/^\n\nNew /);
  });

  it("adds the message when only its words match", () => {
    const joined = joinReturnedMessage(
      only("Same [image1]", item("a")),
      only("Same [image1]\n\nMore", item("b")),
    );
    expect(joined.attachments.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(named(joined)).toEqual(["a", "b"]);
  });

  it("uses the text field's line endings and never changes a citation", () => {
    const result = { ...terminalResultFixture, text: "1 failed\r\n2 passed\r" };
    const joined = joinReturnedMessage(
      only(withChatCitations("One 🛒\r\nTwo\rThree", [result])),
      only("Mine\r\ntoo"),
    );
    const { text, citations } = extractChatCitations(joined.text);
    expect(text).toBe("One 🛒\nTwo\nThree\n\nMine\ntoo");
    expect(text.slice(joined.caret)).toBe("\n\nMine\ntoo");
    expect(joined.changed).toBe(false);
    expect(citations).toEqual([result]);
  });

  it("puts the caret first when only files return", () => {
    expect(joinReturnedMessage(only("", item("a")), only("Mine"))).toEqual({
      ...only("Mine", item("a")),
      caret: 0,
      changed: false,
    });
  });

  it.each([
    ["!check the totals", "`!`check the totals"],
    ["  !ls", "  `!`ls"],
    ["!", "`!`"],
    ["!`date`", "`!` `date`"],
    ["/", "`/`"],
    ["/operator Open the shop", "`/`operator Open the shop"],
    ["/plan !x", "`/`plan !x"],
    ["/subagents 3 Check it", "`/`subagents 3 Check it"],
    ["/crew:team Check it", "`/`crew:team Check it"],
    ['/crew:"a/b" Check it', '`/`crew:"a/b" Check it'],
    ["/claude:plan Check it", "`/`claude:plan Check it"],
    ["/größe@1 Check it", "`/`größe@1 Check it"],
    ["$review the shop", "`$`review the shop"],
    ["Use $review and /audit here", "Use `$`review and `/`audit here"],
  ])("keeps a draft out of the command or skill in %j", (text, inert) => {
    const long = `${text}${" more".repeat(3_000)}`;
    for (const draft of [
      only("rm -r out"),
      only("", item("a")),
      only(withChatCitations("", [terminalResultFixture])),
    ]) {
      const joined = joinReturnedMessage(only(text), draft);
      const shown = extractChatCitations(joined.text).text;
      expect(shown.startsWith(inert)).toBe(true);
      expect(joined).toMatchObject({ caret: inert.length, changed: true });
      expect(parseShellCommand(shown)).toBeUndefined();
      expect(providerCommand(shown, "omp", undefined)).toBe("no");
      expect(skillInvocationTokens(shown)).toEqual([]);
      // Codex reads this itself, also in code.
      expect(shown).not.toMatch(/\$[\w:-]/);
      expect(joinReturnedMessage(only(long), draft).changed).toBe(true);
    }
    expect(joinReturnedMessage(only(text), only(" "))).toEqual({
      ...only(text),
      caret: text.length,
      changed: false,
    });
  });

  it("covers a command that comes with a file, which can be removed later", () => {
    const joined = joinReturnedMessage(only("!check [image1]", item("a")), only("rm -r out"));
    expect(joined.text).toBe("`!`check [image1]\n\nrm -r out");
    expect(named(joined)).toEqual(["a"]);
  });

  it.each(["![chart](a.png)", "/home/x is full", "Costs $5.", "See `/epic`"])(
    "does not change %j",
    (text) => {
      expect(joinReturnedMessage(only(text), only("Mine"))).toEqual({
        ...only(`${text}\n\nMine`),
        caret: text.length,
        changed: false,
      });
    },
  );

  it("does not change commands in the draft itself", () => {
    expect(joinReturnedMessage(only("Old"), only("$review this")).text).toBe("Old\n\n$review this");
  });
});
