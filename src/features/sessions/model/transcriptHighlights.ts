import { foldSearchText } from "../../../shared/lib/searchFold";
import { transcriptMatchOffsets, transcriptQuery } from "./transcriptFind";

const MATCH_HIGHLIGHT = "bycoda-transcript-search-match";
const CURRENT_HIGHLIGHT = "bycoda-transcript-search-current";
const CURRENT_ITEM = '[data-transcript-search-item][data-transcript-search-current="true"]';
const MATCH_CAP = 1000;
const BLOCK_ELEMENTS = new Set([
  "blockquote",
  "dd",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "p",
  "pre",
  "td",
]);

let highlightOwner: symbol | null = null;
let paintedMatches: Range[] | null = null;

export function transcriptMutationNeedsRepaint(records: MutationRecord[], query: string): boolean {
  const needle = transcriptQuery(query);
  if (!needle.phrase) return false;
  const seen = new Set<HTMLElement>();
  for (const record of records) {
    if (record.removedNodes.length) return true;
    // A match can span multiple text nodes, so a character edit may remove part
    // of a match even when neither the old node nor the new item contains it.
    if (record.type === "characterData") return true;
    const target =
      record.target.nodeType === Node.TEXT_NODE
        ? record.target.parentElement
        : (record.target as Element);
    const item = target?.closest<HTMLElement>("[data-transcript-search-item]");
    if (!item) return true;
    if (seen.has(item)) continue;
    seen.add(item);
    if (!transcriptMatchOffsets([foldSearchText(item.textContent ?? "")], needle).next().done)
      return true;
  }
  return false;
}

function* itemWordRanges(
  item: HTMLElement,
  needle: ReturnType<typeof transcriptQuery>,
  skip = 0,
): Generator<Range> {
  const content = item.querySelectorAll<HTMLElement>("[data-selectable-agent-response]");
  const runs = content.length ? [...content].flatMap(textRuns) : textRuns(item);
  const folded = runs.map(({ text }) => foldSearchText(text));
  for (const { run, from, to } of transcriptMatchOffsets(folded, needle)) {
    if (skip > 0) {
      skip--;
      continue;
    }
    const range = toRange(runs[run], from, to, item.ownerDocument);
    if (range) yield range;
  }
}

function currentSearchContent(item: HTMLElement): HTMLElement {
  const id = item.dataset.transcriptSearchBlock;
  if (!id) return item;
  const selector = `[data-transcript-virtual-block-id="${CSS.escape(id)}"]`;
  return item.querySelector<HTMLElement>(selector) ?? item;
}

/** The selected occurrence can be beyond the background paint limit. */
export function currentTranscriptRange(
  root: HTMLElement,
  query: string,
  exclude?: Element,
  occurrence = 0,
): Range | null {
  const item = root.querySelector<HTMLElement>(CURRENT_ITEM);
  if (!item || exclude?.contains(item)) return null;
  const ranges = itemWordRanges(currentSearchContent(item), transcriptQuery(query), occurrence);
  for (const range of ranges) return range;
  return null;
}

export function transcriptWordRanges(
  root: HTMLElement,
  query: string,
  exclude?: Element,
  occurrence = 0,
): { matches: Range[]; current: Range | null } {
  const needle = transcriptQuery(query);
  if (!needle.phrase) return { matches: [], current: null };
  const matches: Range[] = [];
  let current: Range | null = null;
  const selectedItem = root.querySelector<HTMLElement>(CURRENT_ITEM);
  const selectedContent =
    selectedItem && !exclude?.contains(selectedItem) ? currentSearchContent(selectedItem) : null;

  for (const item of root.querySelectorAll<HTMLElement>("[data-transcript-search-item]")) {
    if (exclude?.contains(item)) continue;
    let index = 0;
    for (const range of itemWordRanges(item, needle)) {
      matches.push(range);
      if (item === selectedContent && index++ === occurrence) current = range;
      if (matches.length >= MATCH_CAP) {
        return {
          matches,
          current: current ?? currentTranscriptRange(root, query, exclude, occurrence),
        };
      }
    }
  }
  if (selectedContent && selectedContent !== selectedItem) {
    current = currentTranscriptRange(root, query, exclude, occurrence);
  }
  return { matches, current };
}

export function paintTranscriptHighlights(
  owner: symbol,
  ranges: Range[],
  current: Range | null,
): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  if (highlightOwner !== owner || paintedMatches !== ranges) {
    CSS.highlights.set(MATCH_HIGHLIGHT, new Highlight(...ranges));
    paintedMatches = ranges;
    highlightOwner = owner;
  }
  if (current) CSS.highlights.set(CURRENT_HIGHLIGHT, new Highlight(current));
  else CSS.highlights.delete(CURRENT_HIGHLIGHT);
}

export function clearTranscriptHighlights(owner: symbol): void {
  if (highlightOwner !== owner) return;
  if (typeof CSS !== "undefined" && "highlights" in CSS) {
    CSS.highlights.delete(MATCH_HIGHLIGHT);
    CSS.highlights.delete(CURRENT_HIGHLIGHT);
  }
  highlightOwner = null;
  paintedMatches = null;
}

type Segment = { node: Text; from: number; to: number };
type TextRun = { text: string; segments: Segment[]; key: Element };
const UNSEARCHED = "script, style, noscript, [hidden], [aria-hidden='true']";

function textRuns(root: HTMLElement): TextRun[] {
  if (root.closest(UNSEARCHED)) return [];
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    // Skip a hidden subtree once, instead of checking the ancestors of each of its text nodes.
    (node) =>
      node instanceof Element && node.matches(UNSEARCHED)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  );
  const runs: TextRun[] = [];
  let run: TextRun | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element && node.localName === "br") {
      run = undefined;
      continue;
    }
    if (!(node instanceof Text) || !node.data) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    const key = blockContainer(parent, root);
    if (!run || run.key !== key) {
      run = { text: "", segments: [], key };
      runs.push(run);
    }
    const from = run.text.length;
    run.text += node.data;
    run.segments.push({ node, from, to: run.text.length });
  }
  return runs;
}

function blockContainer(element: Element, root: HTMLElement): Element {
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (current === root || BLOCK_ELEMENTS.has(current.localName)) return current;
  }
  return root;
}

/** The segment that holds `offset`. Segments are contiguous; highlighted code has thousands per run. */
function segmentAt(segments: Segment[], offset: number): Segment | undefined {
  let low = 0;
  let high = segments.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const segment = segments[middle];
    if (offset < segment.from) high = middle - 1;
    else if (offset >= segment.to) low = middle + 1;
    else return segment;
  }
  return undefined;
}

function toRange(run: TextRun, from: number, to: number, document: Document): Range | null {
  const start = segmentAt(run.segments, from);
  const end = segmentAt(run.segments, to - 1);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, from - start.from);
  range.setEnd(end.node, to - end.from);
  return range;
}
