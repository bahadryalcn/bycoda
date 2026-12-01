import { expect, it } from "vitest";
import { withChatCitations } from "./chatCitation";
import { readableMessageText, shownMessageText } from "./messageText";
import type { Block } from "./session";
import { terminalResultFixture } from "./terminalResult.fixture";
import { findTranscriptBlocks } from "./transcriptFind";

const result = withChatCitations("Why does [quote1] fail?", [terminalResultFixture]);

it("names a terminal result instead of its marker", () => {
  expect(readableMessageText({ text: result })).toBe("Why does pnpm test fail?");
  expect(readableMessageText({ text: " Check\r\nthe shop " })).toBe("Check\nthe shop");
  expect(shownMessageText({ role: "user", text: result })).toBe("Why does pnpm test fail?");
});

it("finds a second opinion by its card, not by its prompt", () => {
  const block: Block = {
    id: "review",
    role: "user",
    text: "Give a second opinion\n\n```json\n{}\n```",
    secondOpinion: { from: "claude", to: "codex", request: "Fix the shop filters" },
  };
  expect(shownMessageText(block)).toBe("Fix the shop filters");
  expect(findTranscriptBlocks([block], "shop filters")).toEqual(["review"]);
  expect(findTranscriptBlocks([block], "json")).toEqual([]);
  // A handoff's message shows what the owner wrote.
  expect(
    shownMessageText({ ...block, secondOpinion: { ...block.secondOpinion!, kind: "handoff" } }),
  ).toBe(block.text);
});
