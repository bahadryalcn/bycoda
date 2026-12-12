import { describe, expect, it } from "vitest";
import type { Block } from "./session";
import { findTranscriptBlocks, findTranscriptOccurrences } from "./transcriptFind";
import { withChatCitations } from "./chatCitation";
import { terminalResultFixture } from "./terminalResult.fixture";

describe("findTranscriptBlocks", () => {
  const blocks: Block[] = [
    { id: "user", role: "user", text: "Find the sidebar chip" },
    {
      id: "tool",
      role: "tool",
      text: "",
      tool: {
        kind: "search",
        status: "completed",
        preview: { kind: "search", query: "sidebar chip" },
      },
    },
    { id: "assistant", role: "assistant", text: "The sidebar chip is fixed." },
    { id: "reasoning", role: "reasoning", text: "sidebar chip" },
  ];

  it("finds matching transcript blocks in reading order, including tool previews", () => {
    expect(findTranscriptBlocks(blocks, "SIDEBAR chip")).toEqual(["user", "tool", "assistant"]);
  });

  it("matches Turkish text across case and diacritics", () => {
    const turkish: Block[] = [
      { id: "a", role: "user", text: "ISPARTA'daki gül bahçesi" },
      { id: "b", role: "assistant", text: "İstanbul'da kırmızı ışık" },
    ];
    expect(findTranscriptBlocks(turkish, "ısparta")).toEqual(["a"]);
    expect(findTranscriptBlocks(turkish, "GUL BAHCESI")).toEqual(["a"]);
    expect(findTranscriptBlocks(turkish, "istanbul")).toEqual(["b"]);
    expect(findTranscriptBlocks(turkish, "Kırmızı Işık")).toEqual(["b"]);
  });

  it("accepts the words of a query in any order", () => {
    const words: Block[] = [
      { id: "a", role: "user", text: "fix the websocket reconnect" },
      { id: "b", role: "user", text: "websocket only" },
    ];
    expect(findTranscriptBlocks(words, "reconnect websocket")).toEqual(["a"]);
  });

  it("finds a terminal result by its command, never by its raw marker", () => {
    const text = withChatCitations("Why does [quote1] fail?", [terminalResultFixture]);
    const sent: Block = { id: "sent", role: "user", text };
    expect(findTranscriptBlocks([sent], "pnpm test")).toEqual(["sent"]);
    for (const raw of ["quote1", "bycoda-citation", "exitCode"])
      expect(findTranscriptBlocks([sent], raw)).toEqual([]);
  });

  it("ignores empty queries and hidden reasoning", () => {
    expect(findTranscriptBlocks(blocks, "  ")).toEqual([]);
    expect(findTranscriptBlocks(blocks, "reasoning only")).toEqual([]);
  });

  it("re-folds replaced blocks and keeps ASCII/Turkish folding consistent", () => {
    const a: Block = { id: "a", role: "assistant", text: "ISTANBUL Chip" };
    expect(findTranscriptBlocks([a], "istanbul")).toEqual(["a"]);
    expect(findTranscriptBlocks([a], "İSTANBUL")).toEqual(["a"]);
    const b: Block = { ...a, text: "ıstanbul değil" };
    expect(findTranscriptBlocks([b], "ISTANBUL degil")).toEqual(["a"]);
    expect(findTranscriptBlocks([b], "chip")).toEqual([]);
  });
});

describe("findTranscriptOccurrences", () => {
  it("counts rendered phrases in order, including Turkish and split Markdown text", () => {
    const blocks: Block[] = [
      {
        id: "prompt",
        role: "user",
        text: "**GÜL** bahçesi, gül bahçesi, [gül bahçesi](https://gül.bahçesi/gül%20bahçesi)",
      },
      { id: "reply", role: "assistant", text: "Bahçesi çok güzel, gül var." },
    ];
    expect(findTranscriptOccurrences(blocks, "gul bahcesi")).toEqual([
      { blockId: "prompt", occurrence: 0 },
      { blockId: "prompt", occurrence: 1 },
      { blockId: "prompt", occurrence: 2 },
      { blockId: "reply", occurrence: 0 },
    ]);
    expect(findTranscriptOccurrences([blocks[0]], "gul")).toHaveLength(3);
    expect(
      findTranscriptOccurrences([{ id: "split", role: "user", text: "**nee**dle" }], "needle"),
    ).toEqual([{ blockId: "split", occurrence: 0 }]);
  });

  it("counts the full body once and appends matches from a new streaming frame", () => {
    const prompt: Block = { id: "prompt", role: "user", text: "needle needle" };
    const preview: Block = {
      id: "remote",
      role: "assistant",
      text: "needle preview",
      remoteContent: { revision: 1, bytes: 50000 },
    };
    const stream: Block = { id: "live", role: "assistant", text: "needle", streaming: true };
    expect(findTranscriptOccurrences([prompt, preview, stream], "needle")).toEqual([
      { blockId: "prompt", occurrence: 0 },
      { blockId: "prompt", occurrence: 1 },
      { blockId: "live", occurrence: 0 },
    ]);
    const loaded = { ...preview, text: "needle needle", remoteContent: undefined };
    expect(
      findTranscriptOccurrences(
        [prompt, loaded, { ...stream, text: "needle then needle" }],
        "needle",
      ),
    ).toEqual([
      { blockId: "prompt", occurrence: 0 },
      { blockId: "prompt", occurrence: 1 },
      { blockId: "remote", occurrence: 0 },
      { blockId: "remote", occurrence: 1 },
      { blockId: "live", occurrence: 0 },
      { blockId: "live", occurrence: 1 },
    ]);
  });

  it("projects inline Markdown in a long paragraph without counting link destinations", () => {
    const block: Block = {
      id: "long",
      role: "user",
      text: `**gül** ${"boring text ".repeat(600)}[gül](https://example.test/gül)`,
    };
    expect(findTranscriptOccurrences([block], "gul")).toEqual([
      { blockId: "long", occurrence: 0 },
      { blockId: "long", occurrence: 1 },
    ]);
  });
});
