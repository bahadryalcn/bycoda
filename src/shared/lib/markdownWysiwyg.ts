import DOMPurify from "dompurify";

/**
 * Bidirectional Markdown <-> editable rich-HTML codec for the continuous
 * WYSIWYG file preview editor. Preserves YAML frontmatter separately,
 * sanitizes rendered HTML via DOMPurify, and serializes live contentEditable
 * DOM edits back to clean GFM Markdown without touching unmodified files.
 */

export type SplitMarkdownDocument = {
  frontmatter: string | null;
  bodyOffset: number;
  body: string;
  lineEnding: "\r\n" | "\n";
  trailingNewline: boolean;
};

const FRONTMATTER_RE = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:(?:\r?\n)+|$)/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)[ \t]*$/;
const ATX_HEADING_RE = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/;
const SETEXT_RE = /^[ \t]{0,3}(=+|-+)[ \t]*$/;
const HR_RE = /^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const BLOCKQUOTE_RE = /^[ \t]{0,3}>[ \t]?(.*)$/;
const TASK_ITEM_RE = /^([ \t]*)[-*+][ \t]+\[([ xX])\][ \t]+(.*)$/;
const UL_ITEM_RE = /^([ \t]*)[-*+][ \t]+(.*)$/;
const OL_ITEM_RE = /^([ \t]*)\d+[.)][ \t]+(.*)$/;
const TABLE_SEP_RE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/;

export function splitMarkdownDocument(source: string): SplitMarkdownDocument {
  const lineEnding: "\r\n" | "\n" = source.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = source.endsWith("\n");
  const match = FRONTMATTER_RE.exec(source);
  if (match) {
    return {
      frontmatter: match[1],
      bodyOffset: match[0].length,
      body: source.slice(match[0].length),
      lineEnding,
      trailingNewline,
    };
  }
  return {
    frontmatter: null,
    bodyOffset: 0,
    body: source,
    lineEnding,
    trailingNewline,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/'/g, "&#39;");
}

function sanitizeHref(url: string): string {
  const trimmed = url.trim();
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) return "#";
  return trimmed;
}

function renderInlineMarkdown(text: string): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const id = `\u0000T${tokens.length}\u0000`;
    tokens.push(html);
    return id;
  };

  // 1. Preserve inline code spans first so formatting syntax inside code is literal.
  let out = text.replace(/(`+)([\s\S]*?)\1/g, (_m, _ticks: string, code: string) => {
    const cleaned =
      code.startsWith(" ") && code.endsWith(" ") && code.trim().length > 0
        ? code.slice(1, -1)
        : code;
    return stash(`<code>${escapeHtml(cleaned)}</code>`);
  });

  // 2. Preserve backslash-escaped punctuation.
  out = out.replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, (_m, ch: string) => stash(escapeHtml(ch)));

  // 3. Images: ![alt](src) (allows one level of balanced parentheses in URLs)
  out = out.replace(
    /!\[([^\]]*)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+"([^"]*)")?\)/g,
    (_m, alt: string, src: string) => {
      const safeSrc = sanitizeHref(src);
      return stash(
        `<img src="${escapeAttr(safeSrc)}" alt="${escapeAttr(alt)}" data-md-src="${escapeAttr(safeSrc)}" />`,
      );
    },
  );

  // 4. Links: [label](href) (allows one level of balanced parentheses in URLs)
  out = out.replace(
    /\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+"([^"]*)")?\)/g,
    (_m, label: string, href: string) => {
      const safeHref = sanitizeHref(href);
      return stash(
        // ui-drift-ignore: raw-anchor -- Markdown-to-HTML serializer emits document anchor markup inside contentEditable
        `<a href="${escapeAttr(safeHref)}" data-md-href="${escapeAttr(safeHref)}">${renderInlineFormattingOnly(escapeHtml(label))}</a>`,
      );
    },
  );

  // 5. Autolinks: <https://...>
  out = out.replace(/<(https?:\/\/[^\s>]+)>/g, (_m, url: string) => {
    const safeHref = sanitizeHref(url);
    return stash(
      // ui-drift-ignore: raw-anchor -- Markdown-to-HTML serializer emits autolink anchor markup inside contentEditable
      `<a href="${escapeAttr(safeHref)}" data-md-href="${escapeAttr(safeHref)}">${escapeHtml(url)}</a>`,
    );
  });

  out = escapeHtml(out);
  out = renderInlineFormattingOnly(out);

  // Restore stashed tokens (may be nested if a link label held inline code).
  for (let pass = 0; pass < 3 && out.includes("\u0000T"); pass += 1) {
    // oxlint-disable-next-line eslint/no-control-regex -- NUL delimits the internal placeholders.
    out = out.replace(/\u0000T(\d+)\u0000/g, (_m, idx: string) => tokens[Number(idx)] ?? "");
  }
  return out;
}

function renderInlineFormattingOnly(escaped: string): string {
  let out = escaped;
  // Bold + italic
  out = out.replace(/\*\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*\*/g, "<strong><em>$1</em></strong>");
  // Bold
  out = out.replace(/\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(
    /(^|[^\w])__([^\s_](?:[\s\S]*?[^\s_])?)__(?=[^\w]|$)/g,
    "$1<strong>$2</strong>",
  );
  // Strikethrough
  out = out.replace(/~~([^\s~](?:[\s\S]*?[^\s~])?)~~/g, "<del>$1</del>");
  // Italic (underscore respects word boundaries so snake_case stays intact)
  out = out.replace(/\*([^\s*](?:[\s\S]*?[^\s*])?)\*/g, "<em>$1</em>");
  out = out.replace(/(^|[^\w])_([^\s_](?:[\s\S]*?[^\s_])?)_(?=[^\w]|$)/g, "$1<em>$2</em>");
  return out;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(line: string): Array<"left" | "center" | "right" | ""> {
  return splitTableRow(line).map((cell) => {
    const trimmed = cell.trim();
    const left = trimmed.startsWith(":");
    const right = trimmed.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return "";
  });
}

type ListItemNode = {
  ordered: boolean;
  task: boolean;
  checked: boolean;
  indent: number;
  textLines: string[];
  children: ListItemNode[];
};

function renderListNodes(items: ListItemNode[]): string {
  if (items.length === 0) return "";
  const ordered = items[0].ordered;
  const isTaskList = !ordered && items.some((item) => item.task);
  const tag = ordered ? "ol" : "ul";
  const attrs = isTaskList ? ' data-task-list="true"' : "";
  const body = items
    .map((item) => {
      const textHtml = item.textLines.map((line) => renderInlineMarkdown(line)).join("<br />");
      const childHtml = item.children.length > 0 ? renderListNodes(item.children) : "";
      if (item.task) {
        const checkedAttr = item.checked ? " checked" : "";
        // ui-drift-ignore: raw-native-control -- Markdown task-list checkbox rendered inside contentEditable document HTML
        return `<li data-checked="${item.checked ? "true" : "false"}"><input type="checkbox" contenteditable="false"${checkedAttr} /><span>${textHtml}</span>${childHtml}</li>`;
      }
      return `<li>${textHtml}${childHtml}</li>`;
    })
    .join("");
  return `<${tag}${attrs}>${body}</${tag}>`;
}

function parseListBlock(lines: string[], start: number): { html: string; nextIndex: number } {
  const flat: Array<{
    indent: number;
    ordered: boolean;
    task: boolean;
    checked: boolean;
    textLines: string[];
  }> = [];

  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      // Allow single blank line in loose lists if followed by another list item.
      const next = lines[i + 1];
      if (
        next !== undefined &&
        (TASK_ITEM_RE.test(next) || UL_ITEM_RE.test(next) || OL_ITEM_RE.test(next))
      ) {
        i += 1;
        continue;
      }
      break;
    }

    const taskMatch = TASK_ITEM_RE.exec(line);
    if (taskMatch) {
      flat.push({
        indent: taskMatch[1].replace(/\t/g, "  ").length,
        ordered: false,
        task: true,
        checked: taskMatch[2].toLowerCase() === "x",
        textLines: [taskMatch[3]],
      });
      i += 1;
      continue;
    }

    const ulMatch = UL_ITEM_RE.exec(line);
    if (ulMatch) {
      flat.push({
        indent: ulMatch[1].replace(/\t/g, "  ").length,
        ordered: false,
        task: false,
        checked: false,
        textLines: [ulMatch[2]],
      });
      i += 1;
      continue;
    }

    const olMatch = OL_ITEM_RE.exec(line);
    if (olMatch) {
      flat.push({
        indent: olMatch[1].replace(/\t/g, "  ").length,
        ordered: true,
        task: false,
        checked: false,
        textLines: [olMatch[2]],
      });
      i += 1;
      continue;
    }

    // Continuation line indented under the previous item
    if (flat.length > 0 && /^[ \t]{2,}/.test(line)) {
      flat[flat.length - 1].textLines.push(line.trim());
      i += 1;
      continue;
    }
    break;
  }

  // Build nested tree by indentation level
  const roots: ListItemNode[] = [];
  const stack: ListItemNode[] = [];
  for (const item of flat) {
    const node: ListItemNode = { ...item, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].indent >= node.indent) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    stack.push(node);
  }

  // Group contiguous top-level items with same ordered flag so mixed ul/ol render cleanly
  const chunks: string[] = [];
  let group: ListItemNode[] = [];
  for (const root of roots) {
    if (group.length > 0 && group[0].ordered !== root.ordered) {
      chunks.push(renderListNodes(group));
      group = [];
    }
    group.push(root);
  }
  if (group.length > 0) chunks.push(renderListNodes(group));

  return { html: chunks.join(""), nextIndex: i };
}

function renderBlocksToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const lang = fenceMatch[2] ?? "";
      const ch = marker[0];
      const len = marker.length;
      const closeRe = new RegExp(`^[ \\t]{0,3}${ch}{${len},}[ \\t]*$`);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const langAttr = lang ? ` data-lang="${escapeAttr(lang)}"` : "";
      blocks.push(`<pre${langAttr}><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // ATX Heading
    const headingMatch = ATX_HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = (headingMatch[2] ?? "").trim();
      blocks.push(`<h${level}>${renderInlineMarkdown(content)}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push("<hr />");
      i += 1;
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i])) {
        const m = BLOCKQUOTE_RE.exec(lines[i]);
        quoteLines.push(m ? m[1] : "");
        i += 1;
      }
      const inner = renderBlocksToHtml(quoteLines.join("\n"));
      blocks.push(`<blockquote>${inner || "<p><br /></p>"}</blockquote>`);
      continue;
    }

    // GFM Table
    if (i + 1 < lines.length && line.includes("|") && TABLE_SEP_RE.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      const alignments = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const colCount = Math.max(headers.length, ...rows.map((r) => r.length));
      const headCells = Array.from({ length: colCount }, (_, c) => {
        const align = alignments[c] ? ` data-align="${alignments[c]}"` : "";
        return `<th${align}>${renderInlineMarkdown(headers[c] ?? "")}</th>`;
      }).join("");
      const bodyRows = rows
        .map((row) => {
          const cells = Array.from({ length: colCount }, (_, c) => {
            const align = alignments[c] ? ` data-align="${alignments[c]}"` : "";
            return `<td${align}>${renderInlineMarkdown(row[c] ?? "")}</td>`;
          }).join("");
          return `<tr>${cells}</tr>`;
        })
        .join("");
      // ui-drift-ignore: raw-table -- Markdown GFM table rendered inside contentEditable document HTML
      blocks.push(`<table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`);
      continue;
    }

    // List (unordered, ordered, task)
    if (TASK_ITEM_RE.test(line) || UL_ITEM_RE.test(line) || OL_ITEM_RE.test(line)) {
      const { html, nextIndex } = parseListBlock(lines, i);
      blocks.push(html);
      i = nextIndex;
      continue;
    }

    // Setext heading (paragraph line followed by === or ---)
    if (i + 1 < lines.length && SETEXT_RE.test(lines[i + 1])) {
      const level = lines[i + 1].trim().startsWith("=") ? 1 : 2;
      blocks.push(`<h${level}>${renderInlineMarkdown(line.trim())}</h${level}>`);
      i += 2;
      continue;
    }

    // Paragraph: consume contiguous non-blank lines until another block starter
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const current = lines[i];
      if (
        current.trim() === "" ||
        FENCE_OPEN_RE.test(current) ||
        ATX_HEADING_RE.test(current) ||
        HR_RE.test(current) ||
        BLOCKQUOTE_RE.test(current) ||
        TASK_ITEM_RE.test(current) ||
        UL_ITEM_RE.test(current) ||
        OL_ITEM_RE.test(current) ||
        (i + 1 < lines.length && current.includes("|") && TABLE_SEP_RE.test(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(current);
      i += 1;
    }
    blocks.push(`<p>${paraLines.map((l) => renderInlineMarkdown(l)).join("<br />")}</p>`);
  }

  return blocks.join("");
}

/** Converts Markdown body text to sanitized, Word-like editable HTML. */
export function markdownToEditableHtml(markdown: string): string {
  const rawHtml = renderBlocksToHtml(markdown);
  if (!rawHtml) return "<p><br /></p>";
  // Leading sentinel prevents DOMPurify's mXSS prefix from dropping the first block tag under happy-dom.
  const sanitized = DOMPurify.sanitize(`<span></span>${rawHtml}`, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "button",
      "textarea",
      "select",
    ],
    FORBID_ATTR: ["style", "class", "id", "name"],
    ADD_ATTR: [
      "contenteditable",
      "data-lang",
      "data-md-href",
      "data-md-src",
      "data-task-list",
      "data-checked",
      "data-align",
    ],
  });
  return sanitized.replace(/^<span><\/span>/, "");
}

function wrapInlineCode(text: string): string {
  const matches = text.match(/`+/g);
  const longest = matches ? Math.max(...matches.map((m) => m.length)) : 0;
  const fence = "`".repeat(longest + 1);
  const needsPad =
    text.startsWith("`") || text.endsWith("`") || (text.startsWith(" ") && text.endsWith(" "));
  return needsPad ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function serializeInlineNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    // Strip zero-width spaces browsers sometimes leave in contentEditable nodes.
    return (node.textContent ?? "").replace(/\u200B/g, "");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (tag === "br") return "\n";
  if (tag === "input") return "";
  if (tag === "img") {
    const src = el.getAttribute("data-md-src") ?? el.getAttribute("src") ?? "";
    const alt = el.getAttribute("alt") ?? "";
    return `![${alt}](${src})`;
  }

  const inner = [...el.childNodes].map(serializeInlineNode).join("");

  if (tag === "code") {
    const plain = (el.textContent ?? "").replace(/\u200B/g, "");
    return plain ? wrapInlineCode(plain) : "";
  }
  if (tag === "strong" || tag === "b") {
    return inner.trim() ? `**${inner}**` : inner;
  }
  if (tag === "em" || tag === "i") {
    return inner.trim() ? `*${inner}*` : inner;
  }
  if (tag === "del" || tag === "s" || tag === "strike") {
    return inner.trim() ? `~~${inner}~~` : inner;
  }
  if (tag === "a") {
    const href = el.getAttribute("data-md-href") ?? el.getAttribute("href") ?? "";
    if (!href) return inner;
    return `[${inner || href}](${href})`;
  }
  return inner;
}

function cleanInlineText(raw: string): string {
  // Browsers append a sentinel trailing <br> in contentEditable blocks.
  return raw.replace(/\u00A0/g, " ").replace(/\n+$/, "");
}

function serializeList(listEl: HTMLElement, depth: number): string {
  const ordered = listEl.tagName.toLowerCase() === "ol";
  const indent = "  ".repeat(depth);
  const lines: string[] = [];
  let index = 1;

  for (const child of listEl.children) {
    if (child.tagName.toLowerCase() !== "li") continue;
    const li = child as HTMLElement;
    const checkbox = li.querySelector<HTMLInputElement>(":scope > input[type='checkbox']");
    const isTask = li.hasAttribute("data-checked") || checkbox !== null;
    const checked = checkbox ? checkbox.checked : li.getAttribute("data-checked") === "true";

    const nestedLists: HTMLElement[] = [];
    let inlineRaw = "";
    for (const part of li.childNodes) {
      if (part.nodeType === Node.ELEMENT_NODE) {
        const partTag = (part as HTMLElement).tagName.toLowerCase();
        if (partTag === "ul" || partTag === "ol") {
          nestedLists.push(part as HTMLElement);
          continue;
        }
        if (partTag === "input") continue;
      }
      inlineRaw += serializeInlineNode(part);
    }

    const prefix = isTask
      ? `${indent}- [${checked ? "x" : " "}] `
      : ordered
        ? `${indent}${index}. `
        : `${indent}- `;
    index += 1;

    const textLines = cleanInlineText(inlineRaw).split("\n");
    const first = textLines[0] ?? "";
    lines.push(`${prefix}${first}`);
    const contIndent = " ".repeat(prefix.length);
    for (let k = 1; k < textLines.length; k += 1) {
      lines.push(`${contIndent}${textLines[k]}`);
    }
    for (const nested of nestedLists) {
      const nestedMd = serializeList(nested, depth + 1);
      if (nestedMd) lines.push(nestedMd);
    }
  }

  return lines.join("\n");
}

function serializeTable(tableEl: HTMLElement): string {
  const rows = [...tableEl.querySelectorAll("tr")];
  if (rows.length === 0) return "";
  const matrix = rows.map((row) =>
    [...row.children]
      .filter((c) => c.tagName === "TH" || c.tagName === "TD")
      .map((cell) => ({
        text: cleanInlineText([...cell.childNodes].map(serializeInlineNode).join(""))
          .replace(/\n+/g, " ")
          .replace(/\|/g, "\\|")
          .trim(),
        align: cell.getAttribute("data-align") ?? "",
      })),
  );
  const colCount = Math.max(1, ...matrix.map((r) => r.length));
  const formatRow = (cells: Array<{ text: string }>) =>
    `| ${Array.from({ length: colCount }, (_, c) => cells[c]?.text ?? "").join(" | ")} |`;
  const sepRow = `| ${Array.from({ length: colCount }, (_, c) => {
    const align = matrix[0]?.[c]?.align ?? "";
    if (align === "center") return ":---:";
    if (align === "right") return "---:";
    if (align === "left") return ":---";
    return "---";
  }).join(" | ")} |`;

  const out = [formatRow(matrix[0] ?? []), sepRow];
  for (let r = 1; r < matrix.length; r += 1) {
    out.push(formatRow(matrix[r]));
  }
  return out.join("\n");
}

function serializeCodeBlock(preEl: HTMLElement): string {
  const lang = (preEl.getAttribute("data-lang") ?? "").trim();
  const code = (preEl.textContent ?? "")
    .replace(/\u200B/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n$/, "");
  const backtickRuns = code.match(/`{3,}/g);
  const maxRun = backtickRuns ? Math.max(...backtickRuns.map((r) => r.length)) : 2;
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  return `${fence}${lang}\n${code}\n${fence}`;
}

function serializeBlockNodes(nodes: Iterable<Node>): string[] {
  const blocks: string[] = [];
  let strayInline = "";

  const flushInline = () => {
    const cleaned = cleanInlineText(strayInline);
    if (cleaned.trim()) blocks.push(cleaned);
    strayInline = "";
  };

  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      strayInline += (node.textContent ?? "").replace(/\u200B/g, "");
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (/^h[1-6]$/.test(tag)) {
      flushInline();
      const level = Number(tag.slice(1));
      const text = cleanInlineText([...el.childNodes].map(serializeInlineNode).join("")).replace(
        /\n+/g,
        " ",
      );
      blocks.push(`${"#".repeat(level)} ${text}`.trimEnd());
      continue;
    }

    if (tag === "p" || tag === "div") {
      flushInline();
      // A <div> may wrap nested block elements after complex edits.
      const hasBlockChild = [...el.children].some((child) =>
        /^(?:p|div|h[1-6]|ul|ol|pre|blockquote|hr|table)$/i.test(child.tagName),
      );
      if (hasBlockChild) {
        blocks.push(...serializeBlockNodes(el.childNodes));
      } else {
        const text = cleanInlineText([...el.childNodes].map(serializeInlineNode).join(""));
        if (text.trim().length > 0) {
          blocks.push(text);
        }
      }
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      flushInline();
      const md = serializeList(el, 0);
      if (md) blocks.push(md);
      continue;
    }

    if (tag === "blockquote") {
      flushInline();
      const innerBlocks = serializeBlockNodes(el.childNodes);
      const innerText = innerBlocks.join("\n\n");
      const quoted = innerText
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
      if (quoted) blocks.push(quoted);
      continue;
    }

    if (tag === "pre") {
      flushInline();
      blocks.push(serializeCodeBlock(el));
      continue;
    }

    if (tag === "hr") {
      flushInline();
      blocks.push("---");
      continue;
    }

    if (tag === "table") {
      flushInline();
      const md = serializeTable(el);
      if (md) blocks.push(md);
      continue;
    }

    if (tag === "img") {
      flushInline();
      blocks.push(serializeInlineNode(el));
      continue;
    }

    strayInline += serializeInlineNode(el);
  }

  flushInline();
  return blocks;
}

/** Serializes the contentEditable WYSIWYG DOM root back into canonical GFM Markdown. */
export function editableDomToMarkdown(
  root: HTMLElement,
  options?: { lineEnding?: "\r\n" | "\n"; trailingNewline?: boolean },
): string {
  const blocks = serializeBlockNodes(root.childNodes);
  const lf = blocks.join("\n\n");
  const withTrailing = lf.length > 0 && (options?.trailingNewline ?? true) ? `${lf}\n` : lf;
  return options?.lineEnding === "\r\n" ? withTrailing.replace(/\n/g, "\r\n") : withTrailing;
}

/**
 * Computes the minimal character range replacement transforming `previous` into `next`,
 * so CodeMirror undo history stays surgical and untouched lines never churn.
 */
export function computeMinimalTextChange(
  previous: string,
  next: string,
): { from: number; to: number; insert: string } | null {
  if (previous === next) return null;
  let prefix = 0;
  const maxPrefix = Math.min(previous.length, next.length);
  while (prefix < maxPrefix && previous.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = Math.min(previous.length - prefix, next.length - prefix);
  while (
    suffix < maxSuffix &&
    previous.charCodeAt(previous.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  return {
    from: prefix,
    to: previous.length - suffix,
    insert: next.slice(prefix, next.length - suffix),
  };
}
