// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import {
  ANSWER_REPLY_MAX_TEXT,
  answerReplyCitation,
  lastAnswerBlockId,
  renderedAnswerText,
} from "./answerReply";
import { chatCitationRange } from "./chatCitationHighlight";
import type { Block } from "./session";

const mount = (html: string, session = "session-1") => {
  document.body.innerHTML = `<div data-chat-citation-session="${session}">${html}</div>`;
  return document.body.firstElementChild!;
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("lastAnswerBlockId", () => {
  it("names the final settled assistant prose, never reasoning, tools or a streaming reply", () => {
    const turn: Block[] = [
      { id: "u", role: "user", text: "Question" },
      { id: "a1", role: "assistant", text: "Interim" },
      { id: "r", role: "reasoning", text: "Thinking" },
      { id: "a2", role: "assistant", text: "Final" },
      { id: "t", role: "tool", text: "Read", tool: { kind: "read", status: "completed" } },
      { id: "empty", role: "assistant", text: "  " },
    ];
    expect(lastAnswerBlockId(turn)).toBe("a2");
    expect(
      lastAnswerBlockId([...turn, { id: "live", role: "assistant", text: "Hi", streaming: true }]),
    ).toBe("a2");
    expect(lastAnswerBlockId(turn.filter((block) => block.role !== "assistant"))).toBeUndefined();
  });
});

describe("answerReplyCitation", () => {
  it("quotes the rendered answer with its paragraphs, without section navigation, and resolves to it", () => {
    const root = mount(
      `<div data-selectable-agent-response="answer"><div data-reply-section-nav><span>Sections (3)</span></div>` +
        `<h2>Plan</h2><p>First <strong>step</strong>.</p><ul><li>One</li><li>Two</li></ul>` +
        `<pre><code>  indented\n  code</code></pre></div>`,
    );
    const citation = answerReplyCitation(root, "answer", "quote-1")!;
    expect(citation).toMatchObject({
      version: 1,
      id: "quote-1",
      sessionId: "session-1",
      blockId: "answer",
      occurrence: 0,
      comment: "",
      text: "Plan\n\nFirst step.\n\nOne\nTwo\n\n  indented\n  code",
    });
    expect(citation.sourceText).toBe(root.firstElementChild!.textContent);
    const range = chatCitationRange(citation, document)!;
    expect(range.toString()).toBe("PlanFirst step.OneTwo  indented\n  code");
  });

  it("keeps a long answer to a bounded prefix that still resolves", () => {
    const words = Array.from({ length: 2_000 }, (_, index) => `word${index}`).join(" ");
    const root = mount(`<div data-selectable-agent-response="long"><p>${words}</p></div>`);
    const citation = answerReplyCitation(root, "long", "quote-1")!;
    expect(citation.text.length).toBeLessThanOrEqual(ANSWER_REPLY_MAX_TEXT);
    expect(words.startsWith(citation.text)).toBe(true);
    expect(citation.text.endsWith(" ")).toBe(false);
    expect(chatCitationRange(citation, document)?.toString()).toBe(citation.text);
  });

  it("refuses an answer that is not rendered in this session or has no text", () => {
    const root = mount(`<div data-selectable-agent-response="blank"><p> </p></div>`);
    expect(answerReplyCitation(root, "missing", "quote-1")).toBeNull();
    expect(answerReplyCitation(root, "blank", "quote-1")).toBeNull();
    expect(answerReplyCitation(document.createElement("div"), "blank", "quote-1")).toBeNull();
  });

  it("reads only visible text: separators are whitespace, so the quote matches its source", () => {
    const element = mount(
      `<div><p>a</p><table><tr><td>b</td><td>c</td></tr></table>d<br>e</div>`,
    ).firstElementChild!;
    expect(renderedAnswerText(element)).toBe("a\n\nb c\n\nd\ne");
  });
});
