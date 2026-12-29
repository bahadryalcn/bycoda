// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentTranscript } from "./AgentTranscript";
import { extractChatCitations, withChatCitations, type ChatCitation } from "../model/chatCitation";
import { chatCitationRange } from "../model/chatCitationHighlight";
import { terminalResultFixture } from "../model/terminalResult.fixture";
import { messageFilesFromClipboard } from "../../../platform/tauri/clipboard";

/** Opens the response's More menu and returns its row labels. */
async function openMore(scope: Element): Promise<(string | null)[]> {
  const more = scope.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!;
  await act(async () => more.click());
  return [
    ...document.querySelectorAll('[role="menu"][aria-label="More actions"] [data-menu-id]'),
  ].map((row) => row.getAttribute("aria-label"));
}
const menuRow = (id: string) =>
  document.querySelector<HTMLButtonElement>(`[role="menu"] [data-menu-id="${id}"]`);

vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: () => true,
  probeHarnessAvailability: () => Promise.resolve(),
  subscribeHarnessAvailability: () => () => undefined,
}));
vi.mock(import("../../../integrations/harness/core/registry"), async (importOriginal) => ({
  ...(await importOriginal()),
  refreshHarnessCatalogs: () => Promise.resolve(),
}));

let container: HTMLDivElement;
let root: Root;

it("saves a message with the name of its terminal result, not its raw marker", async () => {
  const onSaveNote = vi.fn();
  const text = withChatCitations("Why does [quote1] fail?", [terminalResultFixture]);
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [{ id: "prompt", role: "user", text }],
        onSaveNote,
      }),
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Save as note"]')!.click(),
  );
  expect(onSaveNote).toHaveBeenCalledWith("Why does pnpm test fail?");
});

it("lets a failed answer note be retried without losing the answer", async () => {
  const onSaveNote = vi.fn().mockRejectedValueOnce(new Error("Storage unavailable"));
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "answer",
            role: "user",
            text: "Scope: Desktop",
            questionAnswers: [{ prompt: "Scope", answers: ["Desktop"] }],
          },
        ],
        onSaveNote,
      }),
    ),
  );
  const save = () =>
    container.querySelector<HTMLButtonElement>(
      '[data-question-answer] [aria-label="Save as note"]',
    )!;
  await act(async () => save().click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not save note");
  await act(async () => save().click());
  expect(onSaveNote).toHaveBeenCalledTimes(2);
  expect(onSaveNote).toHaveBeenLastCalledWith("Scope: Desktop");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[aria-label="Saved to Notes"]')).not.toBeNull();
});

it("shows the user's send time next to the message actions", () => {
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "prompt",
            role: "user",
            text: "Hello",
            startedAt: Date.UTC(2026, 8, 17, 12, 30),
          },
        ],
      }),
    ),
  );
  const time = container.querySelector("time");
  expect(time).not.toBeNull();
  expect(time!.dateTime).toBe("2026-09-17T12:30:00.000Z");
  expect(time!.parentElement!.querySelector('[aria-label="Copy message"]')).not.toBeNull();
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Measurements here are driven explicitly; the observer never reports.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("awaits note saving in the response toolbar and prevents duplicate actions", async () => {
  let finish!: () => void;
  const onSaveNote = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          { id: "prompt", role: "user", text: "Question", durationMs: 1200 },
          { id: "answer", role: "assistant", text: "Keep this answer" },
        ],
        onSaveNote,
      }),
    ),
  );
  const toolbar = container.querySelector('[role="toolbar"][aria-label="Message actions"]')!;
  expect(toolbar).not.toBeNull();
  const more = toolbar.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!;
  await openMore(toolbar);
  await act(async () => menuRow("save-note")!.click());
  // Picking closes the menu; More carries the save's pending and result state.
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(onSaveNote).toHaveBeenCalledExactlyOnceWith("Keep this answer");
  expect(more.getAttribute("aria-busy")).toBe("true");
  // A running save cannot start twice.
  await act(async () => more.click());
  expect(menuRow("save-note")).toBeNull();
  expect(onSaveNote).toHaveBeenCalledOnce();
  // Saved is claimed only once the Notes write has settled.
  expect(
    Array.from(container.querySelectorAll('[role="status"]')).some(
      (status) => status.textContent === "Saved to Notes",
    ),
  ).toBe(false);
  await act(async () => finish());
  expect(more.getAttribute("aria-busy")).toBeNull();
  expect(more.getAttribute("data-button-tone")).toBe("success");
  expect(
    Array.from(container.querySelectorAll('[role="status"]')).filter(
      (status) => status.textContent === "Saved to Notes",
    ),
  ).toHaveLength(1);
  await openMore(toolbar);
  expect(menuRow("save-note")!.getAttribute("aria-label")).toBe("Saved to Notes");
});

it("keeps Copy and Reply in reach and every secondary action in a keyboard-accessible More menu", async () => {
  const onSecondOpinion = vi.fn();
  const onHandoff = vi.fn();
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "prompt",
            role: "user",
            text: "Question",
            durationMs: 1200,
            turnMetrics: { inputTokens: 100, outputTokens: 20 },
          },
          { id: "answer", role: "assistant", text: "Answer" },
        ],
        harness: "claude",
        onSaveNote: vi.fn(),
        onSecondOpinion,
        onHandoff,
        onReplyToAnswer: vi.fn(() => true),
      }),
    ),
  );
  const toolbar = container.querySelector('[role="toolbar"][aria-label="Message actions"]')!;
  const items = () => [...toolbar.querySelectorAll<HTMLButtonElement>("[data-fbg-item]")];
  expect(items().map((item) => item.getAttribute("aria-label"))).toEqual([
    "Copy response",
    "Reply to this answer",
    "More actions",
  ]);
  const more = items()[2]!;
  expect(more.getAttribute("aria-haspopup")).toBe("menu");
  expect(await openMore(toolbar)).toEqual([
    "Save as note",
    "Handoff",
    "Second opinion",
    "Turn metrics",
  ]);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  for (const [id, flyout] of [
    ["handoff", '[role="menu"][aria-label="Hand this session to another agent"]'],
    ["second-opinion", '[role="menu"][aria-label="Send this turn to another agent"]'],
    ["metrics", '[role="dialog"][aria-label="Turn metrics"]'],
  ] as const) {
    const row = menuRow(id)!;
    expect(row.getAttribute("aria-haspopup")).toBe("menu");
    await act(async () => {
      row.focus();
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.querySelector(flyout)).not.toBeNull();
    if (id === "metrics")
      expect(document.querySelector(flyout)!.textContent).toContain("100 input");
  }
  expect(onSecondOpinion).not.toHaveBeenCalled();
  expect(onHandoff).not.toHaveBeenCalled();
  for (let i = 0; i < 3 && document.querySelector('[role="menu"]'); i++) {
    await act(async () =>
      (document.activeElement ?? document).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
  }
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(more);
  await act(async () =>
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
  );
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Reply to this answer");
});

it("keeps a blocked branch visible in More with its reason", async () => {
  const branch = {
    blockedReason: () => "approval" as const,
    branch: vi.fn(),
    openSource: vi.fn(),
  };
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          { id: "prompt", role: "user", text: "Question", durationMs: 1200 },
          { id: "answer", role: "assistant", text: "Answer" },
        ],
        branch,
      }),
    ),
  );
  const toolbar = container.querySelector('[role="toolbar"][aria-label="Message actions"]')!;
  expect(await openMore(toolbar)).toEqual(["Branch from here"]);
  const row = menuRow("branch")!;
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(row.getAttribute("aria-description")).toBe(
    "Answer the open approval before branching from this reply.",
  );
  await act(async () => row.click());
  expect(branch.branch).not.toHaveBeenCalled();
});

it("replies with a compact quote of the final answer only, which still jumps to its source", async () => {
  const onReplyToAnswer = vi.fn((_quote: string, _mode: "reply") => true);
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        sessionId: "session-1",
        blocks: [
          { id: "prompt", role: "user", text: "Question", durationMs: 1200 },
          { id: "thinking", role: "reasoning", text: "Hidden chain of thought" },
          { id: "interim", role: "assistant", text: "Let me check." },
          {
            id: "tool",
            role: "tool",
            text: "Read file",
            tool: { kind: "read", status: "completed" },
          },
          { id: "final", role: "assistant", text: "First point.\n\nSecond **point**." },
        ],
        onReplyToAnswer,
      }),
    ),
  );
  const reply = container.querySelector<HTMLButtonElement>(
    '[role="toolbar"] [aria-label="Reply to this answer"]',
  )!;
  await act(async () => reply.click());
  expect(onReplyToAnswer).toHaveBeenCalledOnce();
  expect(onReplyToAnswer.mock.calls[0]![1]).toBe("reply");
  const { text, citations } = extractChatCitations(onReplyToAnswer.mock.calls[0]![0]);
  expect(text).toBe("");
  expect(citations).toHaveLength(1);
  const citation = citations[0] as ChatCitation;
  expect(citation).toMatchObject({
    sessionId: "session-1",
    blockId: "final",
    occurrence: 0,
    comment: "",
    text: "First point.\n\nSecond point.",
  });
  expect(citation.text).not.toContain("Hidden chain of thought");
  expect(citation.text).not.toContain("Let me check.");
  expect(chatCitationRange(citation, document)?.toString()).toContain("Second point.");
  expect(
    Array.from(container.querySelectorAll('[role="status"]')).filter(
      (status) => status.textContent === "Answer added to your message",
    ),
  ).toHaveLength(1);
});

it("keeps a refused reply honest and lets it be retried", async () => {
  const onReplyToAnswer = vi.fn<(quote: string) => boolean>().mockReturnValueOnce(false);
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        sessionId: "session-1",
        blocks: [
          { id: "prompt", role: "user", text: "Question", durationMs: 1200 },
          { id: "answer", role: "assistant", text: "Answer" },
        ],
        onReplyToAnswer,
      }),
    ),
  );
  const reply = container.querySelector<HTMLButtonElement>('[aria-label="Reply to this answer"]')!;
  await act(async () => reply.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not add this answer to your message.",
  );
  expect(reply.getAttribute("data-button-tone")).toBe("danger");
  onReplyToAnswer.mockReturnValueOnce(true);
  await act(async () => reply.click());
  expect(onReplyToAnswer).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("shows response note failures without confirming success", async () => {
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          { id: "prompt", role: "user", text: "Question", durationMs: 1200 },
          { id: "answer", role: "assistant", text: "Keep this answer" },
        ],
        onSaveNote: async () => {
          throw new Error("Storage unavailable");
        },
      }),
    ),
  );
  const toolbar = container.querySelector('[role="toolbar"]')!;
  await openMore(toolbar);
  await act(async () => menuRow("save-note")!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Storage unavailable");
  expect(
    toolbar.querySelector('[aria-label="More actions"]')!.getAttribute("data-button-tone"),
  ).toBe("danger");
  expect(container.querySelector('[role="status"]')?.textContent).toBe("");
  // The failed action offers a retry instead of a confirmation.
  await openMore(toolbar);
  const save = menuRow("save-note")!;
  expect(save.getAttribute("aria-label")).toBe("Retry save");
  expect(save.disabled).toBe(false);
});

it("copies the full user prompt and confirms success", async () => {
  const text = "First line\nSecond line\nThird line\nFourth line\nFifth line";
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [{ id: "prompt", role: "user", text }],
      }),
    ),
  );
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]');
  expect(button).not.toBeNull();
  await act(async () => button!.click());
  expect(await navigator.clipboard.readText()).toBe(text);
  expect(button!.getAttribute("aria-label")).toBe("Copied");
});

it("lets keyboard users expand and collapse a truncated prompt", async () => {
  const measures: Array<() => void> = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private deliver: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.getAttribute("data-selectable-agent-response") === "prompt")
          measures.push(() => this.deliver([{ target } as ResizeObserverEntry], this));
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(20);
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "prompt",
            role: "user",
            text: "First line\nSecond line\nThird line\nFourth line\nFifth line\nSixth line\nSeventh line",
          },
        ],
      }),
    ),
  );

  act(() => measures.forEach((measure) => measure()));
  const button = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
  expect(button?.textContent).toBe("Show more");
  expect(button?.parentElement?.classList).toContain("justify-end");
  const prompt = container.querySelector('[data-selectable-agent-response="prompt"]')!;
  expect(prompt.classList).toContain("line-clamp-6");
  expect(prompt.hasAttribute("data-prompt-overflow")).toBe(true);

  await act(async () => button!.click());
  expect(button!.getAttribute("aria-expanded")).toBe("true");
  expect(button!.textContent).toBe("Show less");
  expect(prompt.classList).not.toContain("line-clamp-6");
  expect(prompt.hasAttribute("data-prompt-overflow")).toBe(false);
  await act(async () => button!.click());
  expect(prompt.hasAttribute("data-prompt-overflow")).toBe(true);
});

it("keeps one prompt corner radius whatever the pane width", () => {
  const blocks = [{ id: "prompt", role: "user" as const, text: "A long pasted prompt" }];
  const show = (visible: boolean) =>
    act(() => root.render(createElement(AgentTranscript, { blocks, visible })));
  const bubble = () => container.querySelector(".user-message-bubble")!;

  show(true);
  expect(bubble().classList).toContain("rounded-(--ui-radius-popup)");
  expect(bubble().classList).not.toContain("rounded-full");
  show(false);
  show(true);
  expect(bubble().classList).toContain("rounded-(--ui-radius-popup)");
});

it("shows a copy error instead of success and allows retry", async () => {
  const write = vi
    .spyOn(navigator.clipboard, "write")
    .mockRejectedValue(new Error("Clipboard unavailable"));
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "p",
            role: "user",
            text: "File",
            attachments: [
              {
                id: "f",
                name: "a.txt",
                mimeType: "text/plain",
                kind: "file",
                size: 1,
                data: "YQ==",
              },
            ],
          },
        ],
      }),
    ),
  );
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!;
  await act(async () => button.click());
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Copy failed. Try again.");
  expect(alert?.textContent).not.toContain("Clipboard unavailable");
  expect(alert?.querySelector('button[aria-haspopup="dialog"]')).not.toBeNull();
  expect(button.getAttribute("aria-label")).toBe("Copy message");
  write.mockResolvedValue();
  await act(async () => button.click());
  expect(button.getAttribute("aria-label")).toBe("Copied");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("copies attachments even when the user message has no text", async () => {
  let written: ClipboardItem[] = [];
  vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
    written = items;
  });
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "image",
            role: "user",
            text: "",
            attachments: [
              {
                id: "a",
                name: "picture.png",
                mimeType: "image/png",
                kind: "image",
                size: 3,
                data: "YWJj",
              },
            ],
          },
        ],
      }),
    ),
  );
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]');
  expect(button).not.toBeNull();
  await act(async () => button!.click());
  const html = await (await written[0].getType("text/html")).text();
  expect(messageFilesFromClipboard({ getData: () => html })?.[0].name).toBe("picture.png");
});

it("saves the user prompt to Notes from the action row outside the bubble", async () => {
  const onSaveNote = vi.fn();
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "prompt",
            role: "user",
            text: "Keep this prompt\nWith its formatting",
          },
        ],
        onSaveNote,
      }),
    ),
  );
  const save = container.querySelector<HTMLButtonElement>('button[aria-label="Save as note"]');
  expect(save).not.toBeNull();
  expect(save!.closest(".user-message-bubble")).toBeNull();
  const copy = container.querySelector('button[aria-label="Copy message"]');
  expect(copy!.closest(".user-message-bubble")).toBeNull();
  expect(save!.parentElement).toBe(copy!.parentElement);
  await act(async () => {
    save!.click();
    save!.click();
  });
  expect(onSaveNote).toHaveBeenCalledOnce();
  expect(onSaveNote).toHaveBeenCalledWith("Keep this prompt\nWith its formatting");
  expect(save!.getAttribute("aria-label")).toBe("Saved to Notes");
});

it("shows response actions on settled turns without durationMs (imported, recovered, or paged mid-turn)", async () => {
  const branch = {
    blockedReason: () => undefined,
    branch: vi.fn(),
    openSource: vi.fn(),
  };
  for (const blocks of [
    // Imported or recovered turn: user block exists, but no durationMs was recorded.
    [
      { id: "imported-user", role: "user" as const, text: "Explain this", startedAt: 1_000 },
      { id: "imported-answer", role: "assistant" as const, text: "Here is the explanation." },
    ],
    // Long turn paged past the 100-block window: user block is outside the loaded page.
    [
      {
        id: "paged-tool",
        role: "tool" as const,
        text: "Read file",
        tool: { kind: "read", status: "completed" },
      },
      { id: "paged-answer", role: "assistant" as const, text: "Finished the long turn." },
    ],
  ]) {
    await act(async () =>
      root.render(
        createElement(AgentTranscript, {
          blocks,
          harness: "claude",
          branch,
          onSaveNote: vi.fn(),
          onHandoff: vi.fn(),
          onSecondOpinion: vi.fn(),
        }),
      ),
    );
    const toolbar = container.querySelector('[role="toolbar"][aria-label="Message actions"]');
    expect(toolbar).not.toBeNull();
    const labels = [...toolbar!.querySelectorAll<HTMLButtonElement>("[data-fbg-item]")].map(
      (item) => item.getAttribute("aria-label"),
    );
    expect(labels).toEqual(["Copy response", "More actions"]);
    expect(await openMore(toolbar!)).toEqual([
      "Save as note",
      "Branch from here",
      "Handoff",
      "Second opinion",
    ]);
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    // Untimed turns must not fabricate a duration label or completion timestamp.
    const row = container.querySelector("[data-transcript-actions-row]")!;
    expect(row.getAttribute("aria-label")).toBeNull();
    expect(row.querySelector("time")).toBeNull();
  }
});

it("shows response actions, metrics, and completion time on the final reply of a steered run", async () => {
  const startedAt = new Date(2026, 8, 17, 10, 0).getTime();
  const durationMs = 240_000;
  const branch = {
    blockedReason: () => undefined,
    branch: vi.fn(),
    openSource: vi.fn(),
  };
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "u1",
            role: "user",
            text: "Build the film",
            startedAt,
            durationMs,
            turnMetrics: { inputTokens: 200, outputTokens: 50 },
            turnModel: { harness: "claude", id: "claude:opus-5", name: "Opus 5" },
          },
          {
            id: "t1",
            role: "tool",
            text: "Run ffmpeg",
            tool: { kind: "shell", status: "completed" },
          },
          { id: "s1", role: "user", text: "Keep the archive", continuationOf: "u1" },
          { id: "a2", role: "assistant", text: "Kept the archive until you confirm." },
        ],
        harness: "claude",
        branch,
        onSaveNote: vi.fn(),
        onHandoff: vi.fn(),
        onSecondOpinion: vi.fn(),
      }),
    ),
  );
  // The earlier tool-only part of the steered run does not emit a premature receipt row.
  const firstTurn = container.querySelector('[data-transcript-turn="u1"]')!;
  expect(firstTurn.querySelector("[data-transcript-actions-row]")).toBeNull();

  // The final steered turn gets all six response actions and the run's completion timestamp.
  const steeredTurn = container.querySelector('[data-transcript-turn="s1"]')!;
  const toolbar = steeredTurn.querySelector('[role="toolbar"][aria-label="Message actions"]');
  expect(toolbar).not.toBeNull();
  const labels = [...toolbar!.querySelectorAll<HTMLButtonElement>("[data-fbg-item]")].map((item) =>
    item.getAttribute("aria-label"),
  );
  expect(labels).toEqual(["Copy response", "More actions"]);
  expect(await openMore(toolbar!)).toEqual([
    "Save as note",
    "Branch from here",
    "Handoff",
    "Second opinion",
    "Turn metrics",
  ]);
  const completionTime = steeredTurn.querySelector("[data-transcript-receipt] time");
  expect(completionTime?.getAttribute("datetime")).toBe(
    new Date(startedAt + durationMs).toISOString(),
  );
});

it("keeps intermediate steered reply actions while placing run metrics and timestamp at the end", async () => {
  const startedAt = new Date(2026, 8, 17, 10, 0).getTime();
  const durationMs = 120_000;
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          {
            id: "u1",
            role: "user",
            text: "Start",
            startedAt,
            durationMs,
            turnMetrics: { inputTokens: 100, outputTokens: 20 },
          },
          { id: "a1", role: "assistant", text: "Intermediate answer." },
          { id: "s1", role: "user", text: "One more thing", continuationOf: "u1" },
          { id: "a2", role: "assistant", text: "Final answer." },
        ],
        harness: "claude",
        onSaveNote: vi.fn(),
        onHandoff: vi.fn(),
        onSecondOpinion: vi.fn(),
      }),
    ),
  );
  const firstRow = container.querySelector(
    '[data-transcript-turn="u1"] [data-transcript-actions-row]',
  );
  expect(firstRow).not.toBeNull();
  expect(firstRow!.querySelector('[aria-label="Copy response"]')).not.toBeNull();
  expect(await openMore(firstRow!)).not.toContain("Turn metrics");
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(firstRow!.querySelector("time")).toBeNull();

  const finalRow = container.querySelector(
    '[data-transcript-turn="s1"] [data-transcript-actions-row]',
  );
  expect(finalRow).not.toBeNull();
  expect(finalRow!.querySelector('[aria-label="Copy response"]')).not.toBeNull();
  expect(await openMore(finalRow!)).toContain("Turn metrics");
  expect(
    finalRow!.closest("[data-transcript-receipt]")!.querySelector("time")?.getAttribute("datetime"),
  ).toBe(new Date(startedAt + durationMs).toISOString());
});

it("does not show response actions while a turn without durationMs is still live", async () => {
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [
          { id: "u1", role: "user", text: "Working" },
          { id: "a1", role: "assistant", text: "Streaming answer...", streaming: true },
        ],
        busy: true,
        harness: "claude",
        onSaveNote: vi.fn(),
      }),
    ),
  );
  expect(container.querySelector("[data-transcript-actions-row]")).toBeNull();
});
