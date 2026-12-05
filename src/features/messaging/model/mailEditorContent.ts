import { type MailEditorValue } from "./mailDrafts";

const FORMATTING = new Set([
  "A",
  "B",
  "BLOCKQUOTE",
  "BR",
  "DIV",
  "EM",
  "H2",
  "I",
  "LI",
  "OL",
  "P",
  "S",
  "STRONG",
  "U",
  "UL",
]);
const OMIT_CONTENT = new Set(["IFRAME", "OBJECT", "SCRIPT", "STYLE"]);

export function mailEditorLink(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** Snapshot the supported editor formatting, generated local images and plain-text alternative. */
export function snapshotMailEditor(
  editor: HTMLElement,
  imageIds: ReadonlySet<string>,
): MailEditorValue {
  const document = editor.ownerDocument;
  const output = document.createElement("div");
  const inlineIds = new Set<string>();
  const append = (source: Node, destination: HTMLElement) => {
    if (source.nodeType === Node.TEXT_NODE) {
      destination.append(document.createTextNode(source.textContent ?? ""));
      return;
    }
    if (!(source instanceof HTMLElement) || OMIT_CONTENT.has(source.tagName)) return;
    if (source instanceof HTMLImageElement) {
      const id = source.dataset.mailImage;
      if (id && imageIds.has(id)) {
        const image = document.createElement("img");
        image.src = `cid:${id}`;
        image.alt = source.alt;
        destination.append(image);
        inlineIds.add(id);
      }
      return;
    }
    const tag = source.tagName === "STRIKE" ? "S" : source.tagName;
    const child = FORMATTING.has(tag) ? document.createElement(tag) : null;
    if (child instanceof HTMLAnchorElement) {
      const target = mailEditorLink(source.getAttribute("href") ?? "");
      if (target) child.href = target;
    }
    if (child) destination.append(child);
    source.childNodes.forEach((node) => append(node, child ?? destination));
  };
  editor.childNodes.forEach((node) => append(node, output));
  const body = editor.innerText ?? editor.textContent ?? "";
  return {
    body,
    html: body.trim() || inlineIds.size ? output.innerHTML : "",
    inlineIds: [...inlineIds],
  };
}

/** Restore our own snapshot with fresh local object URLs after a conversation switch. */
export function restoreMailEditor(
  editor: HTMLElement,
  value: MailEditorValue,
  images: ReadonlyMap<string, string>,
): void {
  if (!value.html) {
    editor.textContent = value.body;
    return;
  }
  const template = editor.ownerDocument.createElement("template");
  template.innerHTML = value.html;
  for (const image of template.content.querySelectorAll("img")) {
    const id = image.getAttribute("src")?.slice(4);
    const url = id ? images.get(id) : undefined;
    if (!url || !id) image.remove();
    else {
      image.src = url;
      image.dataset.mailImage = id;
    }
  }
  editor.replaceChildren(template.content);
}
