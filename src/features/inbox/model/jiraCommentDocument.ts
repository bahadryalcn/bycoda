import { parser } from "@lezer/markdown";

export type JiraCommentImage = {
  id: string;
  name: string;
  type: string;
  dataUrl: string;
  uploaded?: { key: string; id: string; url: string };
};
export const JIRA_IMAGE_LIMIT = 10 * 1024 * 1024;
export const JIRA_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
type Node = ReturnType<typeof parser.parse>["topNode"];
type Adf = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Adf[];
  content?: Adf[];
};

/** Parse with the same CommonMark grammar as the Notes editor; never interpret HTML. */
export function jiraCommentDocument(markdown: string, images: JiraCommentImage[] = []) {
  markdown = markdown.replace(/\r\n?/g, "\n");
  const text = (value: string, marks: Adf[] = [], code = false): Adf[] => {
    if (!value) return [];
    if (code) return [{ type: "text", text: value }];
    return value
      .split("\n")
      .flatMap((line, index): Adf[] => [
        ...(index ? [{ type: "hardBreak" }] : []),
        ...(line ? [{ type: "text", text: line, ...(marks.length ? { marks } : {}) }] : []),
      ]);
  };
  const source = (node: Node) => markdown.slice(node.from, node.to);
  /** Inline content of `node` between `from` and `to`, keeping the text between syntax nodes. */
  const children = (
    node: Node,
    marks: Adf[] = [],
    from = node.from,
    to = node.to,
    keepLinkMarks = false,
  ): Adf[] => {
    const result: Adf[] = [];
    let offset = from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.from < from || child.to > to) continue;
      const converted =
        keepLinkMarks && child.name === "LinkMark"
          ? text(source(child), marks)
          : convert(child, marks);
      result.push(...text(markdown.slice(offset, child.from), marks), ...converted);
      offset = child.to;
    }
    result.push(...text(markdown.slice(offset, to), marks));
    return result;
  };
  /** ADF containers hold only block nodes: wrap each run of stray inline nodes in a paragraph. */
  const blocks = (nodes: Adf[]): Adf[] => {
    const result: Adf[] = [];
    let run: Adf[] | undefined;
    for (const node of nodes) {
      if (node.type !== "text" && node.type !== "hardBreak") {
        result.push(node);
        run = undefined;
      } else if (run) run.push(node);
      else result.push({ type: "paragraph", content: (run = [node]) });
    }
    return result;
  };
  const heading = (node: Node, marks: Adf[]): Adf[] => {
    const end = node.name.startsWith("Setext")
      ? (node.getChild("HeaderMark")?.from ?? node.to)
      : node.to;
    const content = children(node, marks, node.from, end);
    while (content[content.length - 1]?.type === "hardBreak") content.pop();
    return [{ type: "paragraph", content }];
  };
  const convert = (node: Node, marks: Adf[] = []): Adf[] => {
    if (
      ["EmphasisMark", "CodeMark", "LinkMark", "ListMark", "QuoteMark", "HeaderMark"].includes(
        node.name,
      )
    )
      return [];
    if (node.name === "StrongEmphasis" || node.name === "Emphasis")
      return children(node, [...marks, { type: node.name === "StrongEmphasis" ? "strong" : "em" }]);
    if (node.name === "InlineCode")
      return text(
        source(node)
          .replace(/^`+|`+$/g, "")
          .replace(/\n/g, " "),
        [{ type: "code" }],
      );
    if (node.name === "Link") {
      const url = node.getChild("URL");
      // `[x]` without a URL (an index, a tag, a reference) is literal text, brackets included.
      if (!url) return children(node, marks, node.from, node.to, true);
      const href = source(url);
      const [open, close] = node.getChildren("LinkMark");
      return children(
        node,
        /^(https?:|mailto:)/i.test(href) ? [...marks, { type: "link", attrs: { href } }] : marks,
        open.to,
        close.from,
      );
    }
    // ADF allows `rule` only directly under `doc`; inside a quote or list item it stays text.
    if (node.name === "HorizontalRule")
      return node.parent?.name === "Document"
        ? [{ type: "rule" }]
        : [{ type: "paragraph", content: text(source(node), marks) }];
    if (node.name.startsWith("ATXHeading") || node.name.startsWith("SetextHeading"))
      return heading(node, marks);
    if (node.name === "HardBreak") return [{ type: "hardBreak" }];
    if (node.name === "FencedCode" || node.name === "CodeBlock") {
      const code = node.getChildren("CodeText").map(source).join("\n");
      return [{ type: "codeBlock", content: text(code, [], true) }];
    }
    const block: Record<string, string> = {
      Document: "doc",
      Paragraph: "paragraph",
      BulletList: "bulletList",
      OrderedList: "orderedList",
      ListItem: "listItem",
      Blockquote: "blockquote",
    };
    if (block[node.name]) {
      const content: Adf[] = [];
      for (let child = node.firstChild; child; child = child.nextSibling)
        content.push(...blocks(convert(child, marks)));
      // Paragraph text between inline syntax nodes must remain intact.
      if (node.name === "Paragraph") return [{ type: "paragraph", content: children(node, marks) }];
      // A list item needs a block child; `- ` alone has none.
      if (node.name === "ListItem" && !content.length)
        content.push({ type: "paragraph", content: [] });
      return [{ type: block[node.name], content }];
    }
    return text(source(node), marks);
  };
  const doc = convert(parser.parse(markdown).topNode)[0];
  for (const image of images) {
    if (!image.uploaded) throw new Error("Image upload has not completed");
    doc.content!.push({
      type: "paragraph",
      content: text(image.name, [{ type: "link", attrs: { href: image.uploaded.url } }]),
    });
  }
  return { ...doc, version: 1 };
}
