import type { ChatCitation } from "./chatCitation";
import type { Block } from "./session";
import { SELECTABLE_AGENT_RESPONSE_ATTR } from "./transcriptSelection";

/** The turn's final settled answer: its last assistant prose, never reasoning, tool output or a streaming reply. */
export function lastAnswerBlockId(turn: readonly Block[]): string | undefined {
  for (let index = turn.length - 1; index >= 0; index -= 1) {
    const block = turn[index];
    if (block.role === "assistant" && !block.streaming && block.text.trim()) return block.id;
  }
  return undefined;
}

/**
 * The reply quote keeps the start of a long answer: the draft carries a reference, not a second
 * copy of the conversation, and the provider already has the whole answer in its history.
 */
export const ANSWER_REPLY_MAX_TEXT = 4000;

const PARAGRAPH = new Set([
  "P",
  "PRE",
  "BLOCKQUOTE",
  "UL",
  "OL",
  "TABLE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HR",
]);
const LINE = new Set(["LI", "TR", "DIV", "DT", "DD", "FIGCAPTION"]);
const CELL = new Set(["TD", "TH"]);
/** Reply chrome, not answer content. It only ever leads the answer, so skipping it keeps the quote one passage. */
const CHROME = "[data-reply-section-nav]";

function collect(node: Node, out: string[]) {
  if (node.nodeType === Node.TEXT_NODE) {
    out.push(node.nodeValue ?? "");
    return;
  }
  if (!(node instanceof Element) || node.matches(CHROME)) return;
  if (node.tagName === "BR") {
    out.push("\n");
    return;
  }
  const separator = PARAGRAPH.has(node.tagName) ? "\n\n" : LINE.has(node.tagName) ? "\n" : "";
  // Consecutive lines (list items, rows) share one break instead of leaving a blank line.
  if (separator !== "\n" || !out[out.length - 1]?.endsWith("\n")) out.push(separator);
  for (const child of node.childNodes) collect(child, out);
  // Cells only need a gap after them; a row's line break drops the last one.
  out.push(CELL.has(node.tagName) ? " " : separator);
}

/**
 * The visible text of a rendered answer with its paragraph breaks, like a selection of the whole
 * answer. Only whitespace is added to the text nodes, so the quote still resolves against the
 * answer's `textContent` (`quoteOffsets` ignores whitespace when the quote spans paragraphs).
 */
export function renderedAnswerText(element: Element): string {
  const out: string[] = [];
  for (const child of element.childNodes) collect(child, out);
  return out
    .join("")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const space = text.lastIndexOf(" ", max);
  const newline = text.lastIndexOf("\n", max);
  let end = Math.max(space, newline);
  if (end < max / 2) {
    end = max;
    // Never split a surrogate pair.
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

/**
 * The settled answer `blockId` as a message quote, read from the rendered answer inside its own
 * session root so a click on the quote jumps to and highlights it. Null when the answer is not
 * rendered there or has no text. Reasoning and tool output never carry the selectable attribute.
 */
export function answerReplyCitation(
  sessionRoot: Element,
  blockId: string,
  id: string,
): ChatCitation | null {
  const sessionId = sessionRoot.getAttribute("data-chat-citation-session");
  if (!sessionId) return null;
  const source = Array.from(
    sessionRoot.querySelectorAll<HTMLElement>(`[${SELECTABLE_AGENT_RESPONSE_ATTR}]`),
  ).find((element) => element.getAttribute(SELECTABLE_AGENT_RESPONSE_ATTR) === blockId);
  if (!source) return null;
  const text = clip(renderedAnswerText(source), ANSWER_REPLY_MAX_TEXT);
  if (!text) return null;
  return {
    version: 1,
    id,
    sessionId,
    blockId,
    text,
    sourceText: source.textContent ?? "",
    occurrence: 0,
    comment: "",
  };
}
