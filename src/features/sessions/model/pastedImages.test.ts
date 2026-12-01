// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginAttachmentRead } from "./attachmentReadCapacity";
import { attachmentDraftTokens } from "./attachmentTokens";
import { MAX_ATTACHMENTS, MAX_EMBED_BYTES, mergeAttachments } from "./attachments";
import {
  attachPastedImages,
  missingImagesNotice,
  pastedImageText,
  type PastedImageText,
} from "./pastedImages";
import type { Attachment } from "./session";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const GIF = "data:image/gif;base64,R0lGODlh";
const EMPTY = { value: "", start: 0, end: 0 };

function png(name: string, content = "png") {
  return new File([content], name, { type: "image/png" });
}

function clipboard(plain: string, html = "", files: File[] = []) {
  return {
    getData: (type: string) => (type === "text/plain" ? plain : type === "text/html" ? html : ""),
    files,
    items: [],
  };
}

function paste(plain: string, html = "", files: File[] = [], draft = EMPTY, asFile = true) {
  return pastedImageText(clipboard(plain, html, files), draft, asFile);
}

function names(result: PastedImageText | null) {
  return result?.images.map(({ file }) => file?.name);
}

/** Attach to `existing` and put the tokens in, the way a draft does. */
async function attach(result: PastedImageText, existing: Attachment[] = [], text = result.text) {
  const capacity = beginAttachmentRead(() => existing, new Set());
  const read = await attachPastedImages(result.images, () => text, capacity);
  const attachments = mergeAttachments(existing, read.files);
  return {
    ...read,
    attachments,
    tokens: attachmentDraftTokens(attachments),
    text: read.place(text, 0, attachments).text,
    limit: capacity.notice(),
  };
}

beforeEach(() => {
  let saved = 0;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "write_attachment") return `/saved/${++saved}`;
    throw new Error(`Unexpected command: ${command}`);
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("keeps a long another coding tool message in the box and marks and names every missing image", () => {
  const prose = "A long line about the shop. ".repeat(400);
  const plain = `1. First ![image.png](t3-context://v1/image/a)\n${prose}\n2. Second ![image.png](t3-context://v1/image/b) end`;
  // The copy button writes the same text in a <pre> with image ids, and never any bytes.
  const result = paste(plain, `<pre data-t3-context-fragment="%7B%7D">${plain}</pre>`)!;
  expect(result.text).toBe(
    `1. First [Image not attached: image.png]\n${prose}\n2. Second [Image not attached: image.png (2)] end`,
  );
  expect(names(result)).toEqual([undefined, undefined]);
  expect(missingImagesNotice(result.images.map(({ name }) => name))).toContain(
    "image.png, image.png (2)",
  );
});

it("gives a copied another coding tool snapshot the bitmap that is next to its reference", async () => {
  const result = paste("See ![Checkout](t3-context://v1/image/a) here", "<pre>See</pre>", [
    png("image.png"),
  ])!;
  const done = await attach(result);
  expect(done.text).toBe(`See ${done.tokens[0]} here`);
  expect(done.notice).toBeNull();
});

it("leaves ordinary text and text that only looks like an image alone", () => {
  expect(paste("plain words ".repeat(1_000))).toBeNull();
  expect(paste("```md\n![a](t3-context://v1/image/a)\n```")).toBeNull();
  expect(paste("Write `![a](b.png)` for an image")).toBeNull();
  expect(paste("    ![a](b.png)")).toBeNull();
  expect(paste("\\![a](b.png) and ![a] and ![a]( and [a](b.png)")).toBeNull();
  expect(paste("<img src='b.png'>")).toBeNull();
  expect(paste("!echo ![a](b.png)")).toBeNull();
  expect(paste("![a](b.png)", "", [], { value: "!echo ", start: 6, end: 6 })).toBeNull();
});

it("treats an image link that lands in the draft's own code as text", () => {
  const value = "```md\n\n```";
  expect(paste("![a](b.png)", "", [], { value, start: 6, end: 6 })).toBeNull();
  expect(
    paste("![a](b.png)", "", [], { value, start: value.length, end: value.length }),
  ).toBeNull();
  const after = `${value}\n`;
  expect(
    paste("![a](b.png)", "", [], { value: after, start: after.length, end: after.length })?.text,
  ).toBe("[Image not attached: a](b.png)");
});

it("never opens an address, and keeps one that still means something", () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  const result = paste(
    [
      "![web](https://shop.example/web.png)",
      "![drive](C:/shop/drive.png)",
      "![file](file:///shop/file.png)",
      "![app](other-app://image/1)",
      "![ref][one]",
      "",
      "[one]: https://shop.example/ref.png",
    ].join("\n"),
    '<img src="https://shop.example/a.png"><img src="file:///shop/b.png">',
  )!;
  expect(result.text.split("\n").slice(0, 4)).toEqual([
    "[Image not attached: web](https://shop.example/web.png)",
    "[Image not attached: drive](C:/shop/drive.png)",
    "[Image not attached: file](file:///shop/file.png)",
    "[Image not attached: app]",
  ]);
  expect(names(result)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  expect(fetch).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it("puts HTML images where they are in the text and attaches them in order", async () => {
  const result = paste(
    "Before\n\nBetween the two.\n\nAfter",
    `<p>Before</p><img alt="one" src="${PNG}"><p>Between <img alt="two" src="${GIF}">the two.</p><p>After</p>`,
  )!;
  expect(names(result)).toEqual(["one.png", "two.gif"]);
  const done = await attach(result);
  expect(done.text).toBe(`Before\n${done.tokens[0]}\nBetween ${done.tokens[1]} the two.\n\nAfter`);
  expect(done.attachments).toMatchObject([
    { kind: "image", mimeType: "image/png", path: "/saved/1", data: expect.any(String) },
    { kind: "image", mimeType: "image/gif", path: "/saved/2", data: expect.any(String) },
  ]);
});

it("finds an image's place when the plain text adds list numbers", () => {
  const result = paste(
    "1. Open the cart\n2. Pay now",
    `<ol><li>Open the cart <img alt="cart" src="${PNG}"></li><li>Pay now</li></ol>`,
  )!;
  expect(result.text).toBe("1. Open the cart [Image not attached: cart]\n2. Pay now");
});

it("marks remote HTML images and ignores tracking pixels and hidden images", () => {
  const result = paste(
    "Hello shop",
    '<p>Hello <img alt="logo" src="https://shop.example/l.png">shop<img width="1" height="1" src="https://shop.example/p.gif"><img style="display: none" src="x.png"></p>',
  )!;
  expect(result.text).toBe("Hello [Image not attached: logo] shop");
  expect(result.images).toHaveLength(1);
});

it("uses one attachment for an image the text names twice", async () => {
  const result = paste(`![a](${PNG}) and again ![a](${PNG})`)!;
  const done = await attach(result);
  expect(done.attachments).toHaveLength(1);
  expect(done.text).toBe(`${done.tokens[0]} and again ${done.tokens[0]}`);
});

it("matches files by a unique name and keeps the others after the text", () => {
  const result = paste("![b.png](app://b) ![c.png](app://c)", "", [
    png("other.png"),
    png("b.png"),
    png("more.png"),
  ])!;
  expect(names(result)).toEqual(["b.png", undefined, "other.png", "more.png"]);
  expect(result.text).toBe(
    "[Image not attached: b.png] [Image not attached: c.png]\n[Image not attached: other.png]\n[Image not attached: more.png]",
  );
});

it("keeps copied text that comes with a bitmap, but not a file's own name or address", () => {
  expect(paste("Price\t10", "", [png("image.png")])?.text).toBe(
    "Price\t10\n[Image not attached: image.png]",
  );
  expect(paste("shot.png", "", [png("shot.png")])).toBeNull();
  expect(paste("https://shop.example/shot.png", "", [png("image.png")])).toBeNull();
  expect(paste("", '<img src="https://shop.example/a.png">', [png("image.png")])).toBeNull();
  expect(paste("Notes", "", [new File(["a"], "a.pdf", { type: "application/pdf" })])).toBeNull();
});

it("rejects data that is not a supported base64 image", () => {
  const result = paste(
    "a b c",
    '<p>a <img alt="text" src="data:text/html;base64,PGI+"> b <img alt="svg" src="data:image/svg+xml;base64,PHN2Zz4="> c <img alt="bad" src="data:image/png;base64,***"></p>',
  )!;
  expect(names(result)).toEqual([undefined, undefined, undefined]);
});

it("makes image names literal and markers unique in the draft", () => {
  const taken = "[Image not attached: a b]";
  const result = paste("![$a/@`b`](app://x)", "", [], {
    value: taken,
    start: taken.length,
    end: taken.length,
  })!;
  expect(result.text).toBe("[Image not attached: a b (2)]");
});

it("keeps markers, names the reason once and still attaches the others after a failure", async () => {
  const tooLarge = png("big.png");
  Object.defineProperty(tooLarge, "size", { value: MAX_EMBED_BYTES + 1 });
  const result = paste("![big.png](app://1) ![bad.png](app://2) ![ok.png](app://3)", "", [
    tooLarge,
    png("bad.png"),
    png("ok.png"),
  ])!;
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    if ((args as { name: string }).name === "bad.png") throw new Error("disk full");
    return "/saved/ok";
  });
  const done = await attach(result);
  expect(done.text).toBe(
    `[Image not attached: big.png] [Image not attached: bad.png] ${done.tokens[0]}`,
  );
  expect(done.failed).toBe(true);
  expect(done.notice).toContain("big.png, bad.png");
  expect(done.notice).toContain("20 MB");
  expect(done.notice).toContain("disk full");
});

it("keeps markers for images above the attachment limit", async () => {
  const existing = Array.from({ length: MAX_ATTACHMENTS - 1 }, (_, index): Attachment => ({
    id: `file-${index}`,
    name: `${index}.txt`,
    mimeType: "text/plain",
    kind: "file",
    size: 1,
    path: `/shop/${index}.txt`,
  }));
  const result = paste("![a.png](app://1) ![b.png](app://2)", "", [png("a.png"), png("b.png")])!;
  const done = await attach(result, existing);
  expect(done.attachments).toHaveLength(MAX_ATTACHMENTS);
  expect(done.text).toBe(`${done.tokens[MAX_ATTACHMENTS - 1]} [Image not attached: b.png]`);
  expect(done.notice).toContain("b.png");
  expect(done.limit).toContain(String(MAX_ATTACHMENTS));
});

it("does not attach an image whose marker was deleted, and keeps the caret in place", async () => {
  const result = paste("![a.png](app://1) ![b.png](app://2) tail", "", [
    png("a.png"),
    png("b.png"),
  ])!;
  const text = `${result.images[1].marker} tail`;
  const capacity = beginAttachmentRead(() => [], new Set());
  const read = await attachPastedImages(result.images, () => text, capacity);
  expect(read.files.map(({ name }) => name)).toEqual(["b.png"]);
  expect(read.notice).toBeNull();
  const placed = read.place(text, text.length - 2, read.files);
  expect(placed.text.slice(placed.caret)).toBe("il");
});

it("saves text too long for a message as a file, attaches its images and lists the missing ones", async () => {
  const prose = "a".repeat(260_000);
  const plain = `![gone.png](app://1) ${prose} ![here.png](app://2)`;
  const result = paste(plain, "", [png("here.png")], { value: "See", start: 3, end: 3 })!;
  expect(result.text).toBe(" [Text not attached: Pasted text.txt]\n[Image not attached: here.png]");
  const text = result.images[0];
  expect(text.file?.name).toBe("Pasted text.txt");
  expect(await text.file!.text()).toBe(`[Image not attached: gone.png] ${prose} [Image: here.png]`);
  const done = await attach(result);
  expect(done.attachments.map(({ name }) => name)).toEqual(["Pasted text.txt", "here.png"]);
  expect(done.text).toBe(` ${done.tokens[0]}\n${done.tokens[1]}`);
  expect(done.failed).toBe(false);
  expect(done.notice).toContain("gone.png");
  expect(done.notice).not.toContain("here.png");
  expect(done.notice).not.toContain("Pasted text.txt");
});

it("keeps long text in the draft when files cannot be attached, and marks a failed save", async () => {
  const plain = `![gone.png](app://1) ${"a".repeat(260_000)}`;
  expect(paste(plain, "", [], EMPTY, false)?.text).toBe(
    plain.replace("![gone.png](app://1)", "[Image not attached: gone.png]"),
  );
  vi.mocked(invoke).mockRejectedValue(new Error("disk full"));
  const done = await attach(paste(plain)!);
  expect(done.text).toBe("[Text not attached: Pasted text.txt]");
  expect(done.failed).toBe(true);
  expect(done.notice).toContain("Could not save attachment Pasted text.txt.");
  expect(done.notice).toContain("These images were not attached: gone.png.");
  expect(done.notice).toContain("disk full");
});

it("gives the last free attachment place to the long text", async () => {
  const existing = Array.from({ length: MAX_ATTACHMENTS - 1 }, (_, index): Attachment => ({
    id: `file-${index}`,
    name: `${index}.txt`,
    mimeType: "text/plain",
    kind: "file",
    size: 1,
    path: `/shop/${index}.txt`,
  }));
  const result = paste(`![a.png](app://1) ${"a".repeat(260_000)}`, "", [png("a.png")])!;
  const done = await attach(result, existing);
  expect(done.attachments.at(-1)?.name).toBe("Pasted text.txt");
  expect(done.text).toContain("[Image not attached: a.png]");
  expect(done.notice).toContain("a.png");
});

it("still finds images, but not those in code, in text too large to parse at once", async () => {
  const line = `${"Shop notes. ".repeat(100)}\n`;
  const result = paste(
    [
      line.repeat(1_800),
      "![one.png](app://1) and `![inline](app://2)`",
      "```md",
      "![fenced](app://3)",
      "```",
      "    - ![nested.png](app://4)",
      "![ref.png][shop]",
      "",
      "[shop]: https://shop.example/ref.png",
    ].join("\n"),
  )!;
  expect(result.images.map(({ name }) => name)).toEqual([
    "Pasted text.txt",
    "one.png",
    "nested.png",
    "ref.png",
  ]);
  const content = await result.images[0].file!.text();
  expect(content).toContain("[Image not attached: one.png] and `![inline](app://2)`");
  expect(content).toContain("![fenced](app://3)");
});
