import { expect, it } from "vitest";
import { secondOpinionMeta, shownSecondOpinion } from "./second-opinion-meta";

const meta = { from: "claude", to: "codex", files: 2 };
const source = { sessionId: "source-chat", blockId: "reply", title: "Shop search" };

it("keeps the link back with the message but does not show it there", () => {
  const sent = secondOpinionMeta({ ...meta, source })!;
  expect(sent).toEqual({ ...meta, source });
  expect(shownSecondOpinion(sent)).toEqual(meta);
  expect(secondOpinionMeta(meta)).toEqual(meta);
});

it("refuses a damaged link", () => {
  for (const damaged of [
    null,
    "source-chat",
    { ...source, title: " " },
    { ...source, sessionId: "x".repeat(129) },
    { ...source, blockId: "a\0b" },
    { ...source, extra: true },
  ])
    expect(() => secondOpinionMeta({ ...meta, source: damaged })).toThrow(/second opinion/);
});
