import { expect, it } from "vitest";
import { withChatCitations } from "./chatCitation";
import { readableMessageText, shownMessageText } from "./messageText";
import { buildDeterministicHandoff } from "./handoff";
import { buildSecondOpinionRequest, shortUserRequest } from "./secondOpinion";
import { newSession, type Block } from "./session";
import { terminalResultFixture } from "./terminalResult.fixture";
import { findTranscriptBlocks } from "./transcriptFind";

const result = withChatCitations("Why does [quote1] fail?", [terminalResultFixture]);

it("names a terminal result instead of its marker", () => {
  expect(readableMessageText({ text: result })).toBe("Why does pnpm test fail?");
  expect(readableMessageText({ text: " Check\r\nthe shop " })).toBe("Check\nthe shop");
  expect(shownMessageText({ role: "user", text: result })).toBe("Why does pnpm test fail?");
});

it("uses the original request for a review of a review and for a handoff from a review", () => {
  const review = (turn: Block[]): Block[] => {
    const { prompt, options } = buildSecondOpinionRequest({
      from: "claude",
      to: "codex",
      cwd: "/shop",
      turn,
    });
    return [
      { id: "review", role: "user", text: prompt, secondOpinion: options.secondOpinion },
      { id: "answer", role: "assistant", text: "The filters work." },
    ];
  };
  const first = review([{ id: "request", role: "user", text: "Fix the shop filters" }]);
  const second = review(first);
  expect(second[0]!.secondOpinion!.request).toBe("Fix the shop filters");
  expect(second[0]!.text).toContain('"userRequest": "Fix the shop filters"');
  expect(findTranscriptBlocks(second, "shop filters")).toEqual(["review"]);
  expect(findTranscriptBlocks(second, "Give a second opinion")).toEqual([]);

  const handoff = buildDeterministicHandoff({ ...newSession("codex", "/shop"), blocks: second });
  expect(handoff).toContain("User: Fix the shop filters");
  expect(handoff).not.toContain("Give a second opinion");

  // Without a request, the hidden prompt is still not used.
  const card = { from: "claude", to: "codex" } as const;
  expect(readableMessageText({ text: "Give a second opinion", secondOpinion: card })).toBe("");
  // A handoff's message is what the owner wrote.
  expect(readableMessageText({ text: "Go on", secondOpinion: { ...card, kind: "handoff" } })).toBe(
    "Go on",
  );
});

it("passes the whole request on to a review of a review and a handoff from it", () => {
  const request = `Fix the shop filters.\n${"Keep them quick. ".repeat(30)}\nDon't change the API.`;
  let turn: Block[] = [{ id: "request", role: "user", text: request }];
  for (let round = 0; round < 3; round++) {
    const { prompt, options } = buildSecondOpinionRequest({
      from: "claude",
      to: "codex",
      cwd: "/shop",
      turn,
    });
    expect(prompt).toContain("Don't change the API.");
    expect(options.secondOpinion.request).toHaveLength(240);
    expect(options.secondOpinion.request).toMatch(/ \[text cut\]$/);
    turn = [
      { id: "review", role: "user", text: prompt, secondOpinion: options.secondOpinion },
      { id: "answer", role: "assistant", text: "The filters work." },
    ];
    expect(shortUserRequest(turn)).toBe(request);
  }
  // Its summary shortens every user message to the same length, and says so.
  const handoff = buildDeterministicHandoff({ ...newSession("codex", "/shop"), blocks: turn });
  expect(handoff).toContain("User: Fix the shop filters. Keep them quick.");
  expect(handoff).toContain("[truncated]");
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
