import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

const render = (blocks: Block[]) =>
  renderToStaticMarkup(createElement(AgentTranscript, { blocks, busy: false }));

const file = {
  id: "pdf",
  name: "guide.pdf",
  kind: "file" as const,
  mimeType: "application/pdf",
  size: 1024,
};

describe("answered agent question", () => {
  const blocks: Block[] = [
    { id: "u", role: "user", text: "Make a page", durationMs: 4_000 },
    {
      id: "ask",
      role: "tool",
      text: "AskUserQuestion",
      tool: { kind: "AskUserQuestion", status: "completed" },
    },
    {
      id: "q",
      role: "user",
      text: "Which theme?\nLight",
      questionAnswers: [{ prompt: "Which theme?", answers: ["Light"] }],
    },
    { id: "a", role: "assistant", text: "Done." },
  ];

  it("stays one turn: one footer, no raw tool row, the question card in place", () => {
    const markup = render(blocks);

    expect(markup.match(/aria-label="Copy response"/g)).toHaveLength(1);
    expect(markup).not.toContain("AskUserQuestion");
    expect(markup).toContain("data-question-answer");
    expect(markup).toContain("Which theme?");
  });
});

describe("user turn layout", () => {
  it("puts attachments above the bubble and draws no empty bubble for a bare attachment", () => {
    const markup = render([{ id: "u", role: "user", text: "", attachments: [file] }]);

    expect(markup).toContain("user-message-attachments");
    expect(markup).not.toContain("user-message-bubble");
  });

  it("keeps the attachments before the bubble when text is sent with them", () => {
    const markup = render([{ id: "u", role: "user", text: "Read this", attachments: [file] }]);

    expect(markup.indexOf("user-message-attachments")).toBeLessThan(
      markup.indexOf("user-message-bubble"),
    );
  });

  it("places the actions under the bubble with the time leading", () => {
    const markup = render([{ id: "u", role: "user", text: "Hello", startedAt: Date.now() }]);

    const actions = markup.indexOf("user-message-actions");
    expect(actions).toBeGreaterThan(-1);
    expect(actions).toBeGreaterThan(markup.indexOf("user-message-bubble"));
    expect(markup.indexOf("<time")).toBeGreaterThan(actions);
    expect(markup.indexOf("<time")).toBeLessThan(markup.indexOf('aria-label="Copy message"'));
  });

  it("omits message actions while a steer is waiting", () => {
    const waitingSteer = render([{ id: "u", role: "user", text: "Steer me", steerWaiting: true }]);

    expect(waitingSteer).not.toContain("user-message-actions");
  });

  it.each([undefined, "interrupt"] as const)(
    "shows the stop once after the latest reply, with notice tag %s",
    (notice) => {
      const markup = render([
        { id: "u", role: "user", text: "Start", turnOutcome: "stopped" },
        { id: "steer", role: "user", text: "Refine", continuationOf: "u" },
        { id: "a", role: "assistant", text: "Partial reply" },
        { id: "stop", role: "system", text: "Stopped by you.", notice },
      ]);
      expect(markup.match(/data-stopped-turn/g)).toHaveLength(1);
      expect(markup.match(/>Stopped by you</g)).toHaveLength(1);
      expect(markup.indexOf("data-stopped-turn")).toBeGreaterThan(markup.indexOf("Partial reply"));
      expect(markup).not.toContain('data-tone="danger"');
    },
  );

  it("places a metadata-only stop after the last reply, even after a steer", () => {
    const markup = render([
      { id: "u", role: "user", text: "Start", turnOutcome: "stopped" },
      { id: "steer", role: "user", text: "Refine", continuationOf: "u" },
      { id: "a", role: "assistant", text: "Partial reply" },
    ]);
    expect(markup.match(/data-stopped-turn/g)).toHaveLength(1);
    expect(markup.indexOf("data-stopped-turn")).toBeGreaterThan(markup.indexOf("Partial reply"));
    expect(markup).not.toContain('data-tone="danger"');
  });

  it("renders a standalone user-stop interrupt notice in neutral ink rather than danger", () => {
    const markup = render([
      { id: "u", role: "user", text: "Start" },
      { id: "stop", role: "system", text: "Stopped by you.", notice: "interrupt" },
    ]);
    expect(markup).toContain("Stopped by you");
    expect(markup).not.toContain("text-(--ui-tone-danger-fg)");
  });

  it("shows the draft footer outside the bubble", () => {
    const draft = render([
      { id: "d", role: "user", text: "Later", draft: true, followUpDelivery: "uncertain" },
    ]);
    expect(draft).toContain("May have been delivered");
    expect(draft.indexOf("Later")).toBeLessThan(draft.indexOf("May have been delivered"));
  });

  it("groups sent user images into single or gallery layouts while keeping files separate", () => {
    const makeImage = (id: string) => ({
      id,
      name: `${id}.png`,
      kind: "image" as const,
      mimeType: "image/png",
      size: 1024,
      previewUrl: `blob:${id}`,
    });

    const single = render([{ id: "u1", role: "user", text: "", attachments: [makeImage("shot")] }]);
    expect(single).toContain('data-user-attachment-images="single"');
    expect(single).not.toContain("data-user-attachment-files");

    const pair = render([
      { id: "u2", role: "user", text: "", attachments: [makeImage("a"), makeImage("b")] },
    ]);
    expect(pair).toContain('data-user-attachment-images="gallery"');
    expect(pair).toContain('data-image-count="2"');

    const mixed = render([
      {
        id: "u3",
        role: "user",
        text: "See both",
        attachments: [
          file,
          makeImage("one"),
          makeImage("two"),
          makeImage("three"),
          { ...makeImage("gone"), previewUrl: undefined, missing: true },
        ],
      },
    ]);
    expect(mixed).toContain("data-user-attachment-files");
    expect(mixed).toContain('data-user-attachment-images="gallery"');
    expect(mixed).toContain('data-image-count="3"');
    expect(mixed.indexOf("data-user-attachment-files")).toBeGreaterThan(
      mixed.indexOf('data-user-attachment-images="gallery"'),
    );

    // Eight images keep six tiles; the last one says how many it stands for.
    const many = render([
      {
        id: "u4",
        role: "user",
        text: "",
        attachments: Array.from({ length: 8 }, (_, index) => makeImage(`many-${index}`)),
      },
    ]);
    expect(many.match(/data-attachment-chip="image"/g)).toHaveLength(6);
    expect(many).toContain('aria-label="3 more"');

    // Four or more files become one list with its first three rows.
    const files = render([
      {
        id: "u5",
        role: "user",
        text: "",
        attachments: Array.from({ length: 6 }, (_, index) => ({
          ...file,
          id: `list-${index}`,
          name: `list-${index}.pdf`,
        })),
      },
    ]);
    expect(files).toContain('data-user-attachment-files="list"');
    expect(files.match(/data-attachment-chip="file"/g)).toHaveLength(3);
    expect(files).toContain("Show 3 more files");
  });

  it("keeps user and assistant action rows on uniform sm controls, icon-sm glyphs, and caption timestamps", () => {
    const startedAt = Date.now() - 5_000;
    const markup = renderToStaticMarkup(
      createElement(AgentTranscript, {
        blocks: [
          { id: "u", role: "user", text: "Hello", startedAt, durationMs: 3_000 },
          { id: "a", role: "assistant", text: "Reply text" },
        ],
        busy: false,
        onSaveNote: () => {},
        canRewindMessage: () => true,
        onRewindMessage: () => {},
      }),
    );

    const userActionsStart = markup.indexOf("user-message-actions");
    const assistantActionsStart = markup.indexOf("data-transcript-actions-row");
    expect(userActionsStart).toBeGreaterThan(-1);
    expect(assistantActionsStart).toBeGreaterThan(userActionsStart);

    // The reply after the user's row opens with the fold line, whose mark is a row-size logo.
    const userActionsSlice = markup.slice(
      userActionsStart,
      markup.indexOf("data-transcript-reply", userActionsStart),
    );
    expect(userActionsSlice).not.toContain("icon-md");
    expect(userActionsSlice.match(/data-button-size="sm"/g)?.length).toBeGreaterThanOrEqual(3);

    const times = [...markup.matchAll(/<time\b[^>]*class="([^"]*)"/g)].map((match) => match[1]);
    expect(times.length).toBe(2);
    for (const cls of times) expect(cls).toContain("tabular-nums");
    expect(times[0]).toContain("text-ui-caption");
    // The reply's time takes the receipt line's size.
    expect(markup).toMatch(/data-transcript-receipt[^>]*text-ui-caption/);
  });
});
