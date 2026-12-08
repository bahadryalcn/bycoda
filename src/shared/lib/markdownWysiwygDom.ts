/**
 * DOM range & block manipulation helpers for the continuous WYSIWYG Markdown editor.
 * Keeps contentEditable commands, live Markdown shortcuts and active-format queries
 * isolated from React state and directly unit-testable.
 */

export type BlockKind =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "ul"
  | "ol"
  | "task"
  | "blockquote"
  | "code"
  | "table"
  | "hr";

export type SelectionFormatState = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  heading: number | null;
  ul: boolean;
  ol: boolean;
  blockquote: boolean;
};

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "BLOCKQUOTE",
  "PRE",
  "UL",
  "OL",
  "TABLE",
  "HR",
]);

/** Returns the direct top-level child block of `root` containing `node`. */
export function getTopLevelBlock(root: HTMLElement, node: Node | null): HTMLElement | null {
  let current: Node | null = node;
  while (current && current !== root) {
    if (current.parentNode === root && current instanceof HTMLElement) {
      return current;
    }
    current = current.parentNode;
  }
  return null;
}

/** Returns the nearest block element inside `root` containing `node`. */
export function getNearestBlock(root: HTMLElement, node: Node | null): HTMLElement | null {
  let current: Node | null = node;
  while (current && current !== root) {
    if (current instanceof HTMLElement && BLOCK_TAGS.has(current.tagName)) {
      return current;
    }
    current = current.parentNode;
  }
  return null;
}

function findAncestorTag(
  root: HTMLElement,
  node: Node | null,
  tagName: string,
): HTMLElement | null {
  const upper = tagName.toUpperCase();
  let current: Node | null = node;
  while (current && current !== root) {
    if (current instanceof HTMLElement && current.tagName === upper) return current;
    current = current.parentNode;
  }
  return null;
}

/** Queries active inline & block formatting at the current DOM selection inside `root`. */
export function readSelectionFormatState(root: HTMLElement): SelectionFormatState {
  const selection = window.getSelection();
  const anchor = selection && selection.rangeCount > 0 ? selection.anchorNode : null;
  if (!anchor || !root.contains(anchor)) {
    return {
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      code: false,
      heading: null,
      ul: false,
      ol: false,
      blockquote: false,
    };
  }
  let heading: number | null = null;
  let current: Node | null = anchor;
  while (current && current !== root) {
    if (current instanceof HTMLElement && /^H[1-6]$/.test(current.tagName)) {
      heading = Number(current.tagName.slice(1));
      break;
    }
    current = current.parentNode;
  }
  const safeQuery = (cmd: string) => {
    try {
      return document.queryCommandState(cmd);
    } catch {
      return false;
    }
  };
  return {
    bold: safeQuery("bold") || findAncestorTag(root, anchor, "STRONG") !== null,
    italic: safeQuery("italic") || findAncestorTag(root, anchor, "EM") !== null,
    underline: safeQuery("underline") || findAncestorTag(root, anchor, "U") !== null,
    strike:
      safeQuery("strikeThrough") ||
      findAncestorTag(root, anchor, "DEL") !== null ||
      findAncestorTag(root, anchor, "S") !== null,
    code:
      findAncestorTag(root, anchor, "CODE") !== null &&
      findAncestorTag(root, anchor, "PRE") === null,
    heading,
    ul: findAncestorTag(root, anchor, "UL") !== null,
    ol: findAncestorTag(root, anchor, "OL") !== null,
    blockquote: findAncestorTag(root, anchor, "BLOCKQUOTE") !== null,
  };
}

/** Places a collapsed caret inside `element` at the start or end. */
export function placeCaretIn(element: HTMLElement, position: "start" | "end" = "end") {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  if (element.childNodes.length === 0) {
    range.setStart(element, 0);
    range.collapse(true);
  } else {
    range.selectNodeContents(element);
    range.collapse(position === "start");
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Toggles an inline `<code>` span around the active selection inside `root`. */
export function toggleInlineCode(root: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return false;
  if (findAncestorTag(root, range.commonAncestorContainer, "PRE")) return false;

  const existingCode = findAncestorTag(root, range.commonAncestorContainer, "CODE");
  if (existingCode && existingCode.parentNode) {
    const parent = existingCode.parentNode;
    const textNode = document.createTextNode(existingCode.textContent ?? "");
    parent.replaceChild(textNode, existingCode);
    const nextRange = document.createRange();
    nextRange.selectNodeContents(textNode);
    selection.removeAllRanges();
    selection.addRange(nextRange);
    return true;
  }

  if (range.collapsed) return false;
  const text = range.toString();
  if (!text) return false;
  const codeEl = document.createElement("code");
  codeEl.textContent = text;
  range.deleteContents();
  range.insertNode(codeEl);

  const nextRange = document.createRange();
  nextRange.selectNodeContents(codeEl);
  selection.removeAllRanges();
  selection.addRange(nextRange);
  return true;
}

/** Toggles wrapping the active block in `<blockquote>` or unwrapping it back to paragraphs. */
export function toggleBlockquote(root: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return false;

  const existingQuote = findAncestorTag(root, range.startContainer, "BLOCKQUOTE");
  if (existingQuote && existingQuote.parentNode) {
    const parent = existingQuote.parentNode;
    const first = existingQuote.firstChild;
    while (existingQuote.firstChild) {
      parent.insertBefore(existingQuote.firstChild, existingQuote);
    }
    parent.removeChild(existingQuote);
    if (first instanceof HTMLElement) placeCaretIn(first, "end");
    return true;
  }

  const block = getTopLevelBlock(root, range.startContainer);
  if (!block || !block.parentNode) return false;
  const quote = document.createElement("blockquote");
  block.parentNode.insertBefore(quote, block);
  quote.appendChild(block);
  placeCaretIn(block, "end");
  return true;
}

/** Replaces a block element with a new tag (`p`, `h1`, `h2`, `h3`, etc.) preserving inner HTML. */
function replaceBlockTag(block: HTMLElement, newTag: string): HTMLElement {
  const replacement = document.createElement(newTag);
  while (block.firstChild) {
    replacement.appendChild(block.firstChild);
  }
  if (!replacement.firstChild) {
    replacement.appendChild(document.createElement("br"));
  }
  block.replaceWith(replacement);
  return replacement;
}

/** Cycles the current block through H2 -> H3 -> H1 -> P (or jumps directly to H2 from P). */
export function cycleHeading(root: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const block = getNearestBlock(root, selection.anchorNode);
  if (!block || block.tagName === "PRE" || block.tagName === "TABLE") return false;
  const nextTag =
    block.tagName === "H2"
      ? "h3"
      : block.tagName === "H3"
        ? "h1"
        : block.tagName === "H1"
          ? "p"
          : "h2";
  const next = replaceBlockTag(block, nextTag);
  placeCaretIn(next, "end");
  return true;
}

/** Transforms the active block (or appends at the end of `root`) into `kind`. */
export function applyBlockKind(
  root: HTMLElement,
  kind: BlockKind,
  targetBlock?: HTMLElement | null,
): boolean {
  const selection = window.getSelection();
  const activeBlock =
    (targetBlock && root.contains(targetBlock) ? targetBlock : null) ??
    (selection && selection.rangeCount > 0 ? getTopLevelBlock(root, selection.anchorNode) : null);

  if (kind === "paragraph" || kind === "h1" || kind === "h2" || kind === "h3") {
    const tag = kind === "paragraph" ? "p" : kind;
    if (activeBlock && /^(?:P|DIV|H[1-6])$/.test(activeBlock.tagName)) {
      const next = replaceBlockTag(activeBlock, tag);
      placeCaretIn(next, "end");
      return true;
    }
    const created = document.createElement(tag);
    created.appendChild(document.createElement("br"));
    if (activeBlock) activeBlock.after(created);
    else root.appendChild(created);
    placeCaretIn(created, "start");
    return true;
  }

  if (kind === "ul" || kind === "ol") {
    const list = document.createElement(kind);
    const li = document.createElement("li");
    if (activeBlock && /^(?:P|DIV|H[1-6])$/.test(activeBlock.tagName)) {
      while (activeBlock.firstChild) li.appendChild(activeBlock.firstChild);
      if (!li.firstChild) li.appendChild(document.createElement("br"));
      list.appendChild(li);
      activeBlock.replaceWith(list);
    } else {
      li.appendChild(document.createElement("br"));
      list.appendChild(li);
      if (activeBlock) activeBlock.after(list);
      else root.appendChild(list);
    }
    placeCaretIn(li, "end");
    return true;
  }

  if (kind === "task") {
    const ul = document.createElement("ul");
    ul.setAttribute("data-task-list", "true");
    const li = document.createElement("li");
    li.setAttribute("data-checked", "false");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.contentEditable = "false";
    const span = document.createElement("span");
    if (activeBlock && /^(?:P|DIV|H[1-6])$/.test(activeBlock.tagName)) {
      const text = (activeBlock.textContent ?? "").trim();
      if (text) span.textContent = text;
      else span.appendChild(document.createElement("br"));
      li.append(box, span);
      ul.appendChild(li);
      activeBlock.replaceWith(ul);
    } else {
      span.appendChild(document.createElement("br"));
      li.append(box, span);
      ul.appendChild(li);
      if (activeBlock) activeBlock.after(ul);
      else root.appendChild(ul);
    }
    placeCaretIn(span, "end");
    return true;
  }

  if (kind === "blockquote") {
    if (activeBlock && activeBlock.tagName === "BLOCKQUOTE") {
      placeCaretIn(activeBlock, "end");
      return toggleBlockquote(root);
    }
    const quote = document.createElement("blockquote");
    const p = document.createElement("p");
    if (activeBlock && /^(?:P|DIV|H[1-6])$/.test(activeBlock.tagName)) {
      while (activeBlock.firstChild) p.appendChild(activeBlock.firstChild);
      if (!p.firstChild) p.appendChild(document.createElement("br"));
      quote.appendChild(p);
      activeBlock.replaceWith(quote);
    } else {
      p.appendChild(document.createElement("br"));
      quote.appendChild(p);
      if (activeBlock) activeBlock.after(quote);
      else root.appendChild(quote);
    }
    placeCaretIn(p, "end");
    return true;
  }

  if (kind === "code") {
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    if (
      activeBlock &&
      /^(?:P|DIV)$/.test(activeBlock.tagName) &&
      !(activeBlock.textContent ?? "").trim()
    ) {
      code.appendChild(document.createElement("br"));
      pre.appendChild(code);
      activeBlock.replaceWith(pre);
    } else {
      code.appendChild(document.createElement("br"));
      pre.appendChild(code);
      if (activeBlock) activeBlock.after(pre);
      else root.appendChild(pre);
    }
    placeCaretIn(code, "start");
    return true;
  }

  if (kind === "hr") {
    const hr = document.createElement("hr");
    const afterP = document.createElement("p");
    afterP.appendChild(document.createElement("br"));
    if (
      activeBlock &&
      /^(?:P|DIV)$/.test(activeBlock.tagName) &&
      !(activeBlock.textContent ?? "").trim()
    ) {
      activeBlock.replaceWith(hr, afterP);
    } else if (activeBlock) {
      activeBlock.after(hr, afterP);
    } else {
      root.append(hr, afterP);
    }
    placeCaretIn(afterP, "start");
    return true;
  }

  if (kind === "table") {
    const table = document.createElement("table");
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const th1 = document.createElement("th");
    th1.textContent = "Column 1";
    const th2 = document.createElement("th");
    th2.textContent = "Column 2";
    headRow.append(th1, th2);
    thead.appendChild(headRow);

    const tbody = document.createElement("tbody");
    const bodyRow = document.createElement("tr");
    const td1 = document.createElement("td");
    td1.appendChild(document.createElement("br"));
    const td2 = document.createElement("td");
    td2.appendChild(document.createElement("br"));
    bodyRow.append(td1, td2);
    tbody.appendChild(bodyRow);

    table.append(thead, tbody);
    const afterP = document.createElement("p");
    afterP.appendChild(document.createElement("br"));
    if (
      activeBlock &&
      /^(?:P|DIV)$/.test(activeBlock.tagName) &&
      !(activeBlock.textContent ?? "").trim()
    ) {
      activeBlock.replaceWith(table, afterP);
    } else if (activeBlock) {
      activeBlock.after(table, afterP);
    } else {
      root.append(table, afterP);
    }
    placeCaretIn(th1, "end");
    return true;
  }

  return false;
}

/**
 * Handles Notion/Typora-style live Markdown input shortcuts when Space is pressed
 * right after a prefix at the start of a paragraph (`# `, `## `, `- `, `1. `, `> `, `[] `, `---`, ```` ``` ````).
 */
export function tryLiveMarkdownShortcut(root: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return false;
  if (findAncestorTag(root, range.startContainer, "PRE")) return false;

  const block = getTopLevelBlock(root, range.startContainer);
  if (!block || (block.tagName !== "P" && block.tagName !== "DIV")) return false;

  // Read text strictly before the caret inside this block.
  const prefixRange = document.createRange();
  prefixRange.setStart(block, 0);
  prefixRange.setEnd(range.startContainer, range.startOffset);
  const before = prefixRange.toString();

  // Compute remaining text after the caret so transforming `# Title` preserves `Title`.
  const suffixRange = document.createRange();
  suffixRange.setStart(range.startContainer, range.startOffset);
  suffixRange.selectNodeContents(block);
  suffixRange.setStart(range.startContainer, range.startOffset);

  const headingMatch = /^(#{1,6})$/.exec(before);
  if (headingMatch) {
    prefixRange.deleteContents();
    const next = replaceBlockTag(block, `h${headingMatch[1].length}`);
    placeCaretIn(next, "start");
    return true;
  }

  if (before === "-" || before === "*") {
    prefixRange.deleteContents();
    return applyBlockKind(root, "ul", block);
  }

  if (before === "1.") {
    prefixRange.deleteContents();
    return applyBlockKind(root, "ol", block);
  }

  if (before === "[]" || before === "[ ]" || before === "- [ ]") {
    prefixRange.deleteContents();
    return applyBlockKind(root, "task", block);
  }

  if (before === ">") {
    prefixRange.deleteContents();
    return applyBlockKind(root, "blockquote", block);
  }

  if (before === "---" || before === "***") {
    block.textContent = "";
    return applyBlockKind(root, "hr", block);
  }

  const fenceMatch = /^```([a-zA-Z0-9_+-]*)$/.exec(before);
  if (fenceMatch) {
    const lang = fenceMatch[1] ?? "";
    const pre = document.createElement("pre");
    if (lang) pre.setAttribute("data-lang", lang);
    const code = document.createElement("code");
    code.appendChild(document.createElement("br"));
    pre.appendChild(code);
    block.replaceWith(pre);
    placeCaretIn(code, "start");
    return true;
  }

  return false;
}

/** Moves focus to the next/previous cell on Tab inside a table, appending a row at the end. */
export function handleTableTab(root: HTMLElement, reverse: boolean): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const cell =
    findAncestorTag(root, selection.anchorNode, "TD") ??
    findAncestorTag(root, selection.anchorNode, "TH");
  if (!cell) return false;
  const table = findAncestorTag(root, cell, "TABLE");
  if (!table) return false;
  const cells = [...table.querySelectorAll<HTMLElement>("th, td")];
  const idx = cells.indexOf(cell);
  if (idx === -1) return false;

  if (reverse) {
    if (idx > 0) placeCaretIn(cells[idx - 1], "end");
    return true;
  }
  if (idx + 1 < cells.length) {
    placeCaretIn(cells[idx + 1], "start");
    return true;
  }
  // Tab on the very last cell adds a new empty row (just like Word).
  const tbody = table.querySelector("tbody") ?? table;
  const colCount = cell.parentElement?.children.length ?? 2;
  const tr = document.createElement("tr");
  for (let c = 0; c < colCount; c += 1) {
    const td = document.createElement("td");
    td.appendChild(document.createElement("br"));
    tr.appendChild(td);
  }
  tbody.appendChild(tr);
  const firstNewCell = tr.firstElementChild as HTMLElement | null;
  if (firstNewCell) placeCaretIn(firstNewCell, "start");
  return true;
}
