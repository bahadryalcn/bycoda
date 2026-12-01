// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginAttachmentRead } from "./attachmentReadCapacity";
import { attachmentDraftTokens } from "./attachmentTokens";
import { MAX_ATTACHMENTS, MAX_EMBED_BYTES, mergeAttachments } from "./attachments";
import {
  attachPastedImages,
  missingImagesNotice,
  pastedImageText,
  readLongPaste,
  releasePastedImages,
  settlePastedImages,
  type PastedImageText,
} from "./pastedImages";
import { pendingPasteCount, releaseMarkers } from "./pasteMarkers";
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
  const result = pastedImageText(clipboard(plain, html, files), draft, asFile);
  // Each call stands for its own draft, so none of them takes another one's names.
  if (result) releaseMarkers(result.hold);
  return result;
}

function names(result: PastedImageText | null) {
  return result?.images.map(({ file }) => file?.name);
}

/** Attach to `existing` and put the tokens in, the way a draft does. */
async function attach(result: PastedImageText, existing: Attachment[] = [], text = result.text) {
  const capacity = beginAttachmentRead(() => existing, new Set());
  const read = await attachPastedImages(result, () => text, capacity);
  const attachments = mergeAttachments(existing, read.files);
  const placed = read.place(text, 0, attachments);
  return {
    ...read,
    ...settlePastedImages(result, placed.text, placed.caret),
    attachments,
    tokens: attachmentDraftTokens(attachments),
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
  // The two HTML images are not in the Markdown, so they are marked and named as well.
  expect(result.images.map(({ name }) => name)).toEqual([
    "web",
    "drive",
    "file",
    "app",
    "ref",
    "a.png",
    "b.png",
  ]);
  expect(names(result)!.every((name) => name === undefined)).toBe(true);
  expect(result.text.split("\n").slice(-2)).toEqual([
    "[Image not attached: a.png]",
    "[Image not attached: b.png]",
  ]);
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
  const read = await attachPastedImages(result, () => text, capacity);
  expect(read.files.map(({ name }) => name)).toEqual(["b.png"]);
  const placed = read.place(text, text.length - 2, read.files);
  expect(placed.text.slice(placed.caret)).toBe("il");
  expect(settlePastedImages(result, placed.text, placed.caret).notice).toBeNull();
});

it("keeps text with images in the draft, however long, and attaches its images", async () => {
  const prose = "a".repeat(260_000);
  const plain = `![gone.png](app://1) ${prose} ![here.png](app://2)`;
  const result = paste(plain, "", [png("here.png")], { value: "See", start: 3, end: 3 })!;
  expect(result.text).toBe(" [Text not attached: Pasted text.txt]");
  const done = await attach(result, [], `See${result.text}`);
  expect(done.attachments.map(({ name }) => name)).toEqual(["here.png"]);
  expect(done.text).toBe(`See [Image not attached: gone.png] ${prose} ${done.tokens[0]}`);
  expect(done.failed).toBe(false);
  expect(done.notice).toContain("gone.png");
  expect(done.notice).not.toContain("here.png");
  expect(done.notice).not.toContain("Pasted text.txt");
});

it("puts long text back when its file cannot be saved, and keeps it when files are refused", async () => {
  const plain = `![gone.png](app://1) ${"a".repeat(260_000)}`;
  const marked = plain.replace("![gone.png](app://1)", "[Image not attached: gone.png]");
  const refused = paste(plain, "", [], EMPTY, false)!;
  expect(refused.text).toBe(plain);
  const kept = await attach(refused);
  expect(kept.attachments).toEqual([]);
  expect(kept.text).toBe(marked);
  expect(kept.notice).toContain("These images were not attached: gone.png.");
  expect(kept.notice).not.toContain("could not be saved");

  vi.mocked(invoke).mockRejectedValue(new Error("disk full"));
  // An image link in code is text, so this text becomes a file.
  const code = `\`![gone.png](app://1)\` ${"a".repeat(260_000)}`;
  const result = paste(code)!;
  const done = await attach(result);
  expect(done.text).toBe(code);
  expect(done.failed).toBe(true);
  expect(done.notice).toContain("so it stays in the message.");
  expect(done.notice).toContain("disk full");
  // A second call must not put the text in twice.
  expect(settlePastedImages(result, done.text, 0).text).toBe(done.text);
});

it("puts long text back when nothing was read, but not when the owner deleted its marker", () => {
  const plain = `![gone.png](app://1) ${"a".repeat(260_000)}`;
  const unread = paste(plain)!;
  expect(settlePastedImages(unread, `See ${unread.text}`, 0).text).toBe(`See ${plain}`);
  const deleted = paste(plain)!;
  expect(settlePastedImages(deleted, "See", 0)).toMatchObject({ text: "See", notice: null });
});

it("gives the last free attachment place to the image of a long text", async () => {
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
  expect(done.attachments.at(-1)?.name).toBe("a.png");
  expect(done.text).toContain(done.tokens[MAX_ATTACHMENTS - 1]);
  expect(done.notice).toBeNull();
});

it("still finds images, but not those in code, in text too large to read at once", async () => {
  const line = `${"Shop notes. ".repeat(100)}\n`;
  const draft = { value: "```md\n\n```\n\n", start: 12, end: 12 };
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
    "",
    [],
    draft,
  )!;
  await readLongPaste(result, () => draft.value);
  expect(result.images.map(({ name }) => name)).toEqual(["one.png", "ref.png"]);
  const { text } = result.longText!.result!;
  expect(text).toContain("[Image not attached: one.png] and `![inline](app://2)`");
  expect(text).toContain("![fenced](app://3)");
  expect(text).toContain("    - ![nested.png](app://4)");
});

it("returns at once for a long line of brackets and reads it without long pauses", async () => {
  const result = paste(`![a.png](app://1) ${"[1,2],".repeat(40_000)}`)!;
  expect(result.text.startsWith("[Image not attached: a.png] [1,2],")).toBe(true);
  const long = paste(`![a.png](app://1) ${"[1,2],".repeat(350_000)}`)!;
  expect(long.text).toBe("[Text not attached: Pasted text.txt]");
  await readLongPaste(long, () => long.text);
  expect(long.images.map(({ name }) => name)).toEqual(["a.png"]);
  expect(long.longText!.result!.text).toContain("[Image not attached: a.png] [1,2],");
});

describe("two pastes that are read at the same time", () => {
  const LONG_CODE = `\`![a](b)\` ${"Shop notes. ".repeat(22_000)}`;
  const image = () => clipboard("See ![image.png](app://1)", "", [png("image.png")]);

  /** One draft that several pastes change, with saves that finish when the test says so. */
  function sharedDraft() {
    const writes: ReturnType<typeof Promise.withResolvers<string>>[] = [];
    vi.mocked(invoke).mockImplementation(() => {
      const write = Promise.withResolvers<string>();
      writes.push(write);
      return write.promise;
    });
    const state = { text: "", files: [] as Attachment[] };
    const start = (source: ReturnType<typeof clipboard>, at = 0, end = state.text.length) => {
      const landing = { value: state.text, start: at, end };
      const result = pastedImageText(source, landing, true)!;
      state.text = state.text.slice(0, at) + result.text + state.text.slice(end);
      const capacity = beginAttachmentRead(() => state.files, new Set());
      const done = attachPastedImages(result, () => state.text, capacity).then((read) => {
        state.files = mergeAttachments(state.files, read.files);
        state.text = read.place(state.text, 0, state.files).text;
        state.text = settlePastedImages(result, state.text, 0).text;
        capacity.finish();
        releasePastedImages(result);
      });
      return { result, done };
    };
    const writing = (count: number) => vi.waitFor(() => expect(writes).toHaveLength(count));
    return { state, start, writes, writing };
  }

  it.each([
    ["long text", [0, 1]],
    ["long text", [1, 0]],
    ["image", [0, 1]],
    ["image", [1, 0]],
  ] as const)("keeps a deleted %s out of the next paste's place (%j)", async (kind, order) => {
    const { state, start, writes, writing } = sharedDraft();
    const source = () => (kind === "image" ? image() : clipboard(LONG_CODE));
    const pastes = [start(source())];
    await writing(1);
    // Replaces the first paste, as deleting it and pasting again does.
    pastes.push(start(source()));
    await writing(2);
    for (const index of order) {
      writes[index].resolve(`/saved/${index}`);
      await pastes[index].done;
    }
    expect(state.files.map(({ path }) => path)).toEqual(["/saved/1"]);
    expect(state.text).toContain(attachmentDraftTokens(state.files)[0]);
    expect(state.text).not.toContain("not attached");
    expect(pendingPasteCount()).toBe(0);
  });

  it("gives a paste its place back when the owner undoes its deletion", async () => {
    const { state, start, writes, writing } = sharedDraft();
    const first = start(image());
    await writing(1);
    const before = state.text;
    state.text = "";
    const second = start(image());
    state.text = `${before} ${state.text}`;
    await writing(2);
    writes[1].resolve("/saved/1");
    await second.done;
    writes[0].resolve("/saved/0");
    await first.done;
    expect(state.files.map(({ path }) => path)).toEqual(["/saved/1", "/saved/0"]);
    // The test's last token is the first paste's, which the draft shows first.
    expect(state.text).not.toContain("not attached");
    expect(state.text.startsWith(`See ${attachmentDraftTokens(state.files)[1]}`)).toBe(true);
  });

  it.each([[[0, 1]], [[1, 0]]])(
    "gives a long paste other markers than a short one after it (%j)",
    async (order) => {
      const { state, start, writes, writing } = sharedDraft();
      const prose = "Shop notes. ".repeat(22_000);
      const long = start(
        clipboard(`![image.png](app://2) ${prose}`, "", [png("image.png", "other")]),
      );
      const short = start(image(), state.text.length);
      await writing(2);
      const pastes = [long, short];
      const markers = pastes.flatMap(({ result }) => result.images.map((item) => item.marker));
      expect(new Set(markers).size).toBe(2);
      // The short one is read at once, so its save starts first.
      const writeOf = [1, 0];
      for (const index of order) {
        writes[writeOf[index]].resolve(`/saved/${index}`);
        await pastes[index].done;
      }
      const tokens = attachmentDraftTokens(state.files);
      const token = (index: number) =>
        tokens[state.files.findIndex(({ path }) => path === `/saved/${index}`)];
      expect(state.text.startsWith(`${token(0)} Shop notes.`)).toBe(true);
      expect(state.text.endsWith(`See ${token(1)}`)).toBe(true);
      expect(state.text).not.toContain("not attached");
      expect(pendingPasteCount()).toBe(0);
    },
  );
});

it("does not parse deeply nested HTML, and still marks and names its image", async () => {
  const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
  const html = `${"<b><i>".repeat(6_000)}<img alt="deep > one" src="https://shop.example/a.png">`;
  const result = paste("Shop", html)!;
  // The text is in the draft from the start. Its marker is added after the read.
  expect(result.text).toBe("Shop");
  expect(parse).not.toHaveBeenCalled();
  const done = await attach(result);
  for (const [source] of parse.mock.calls) expect(String(source)).not.toContain("<b>");
  expect(done.text).toBe("Shop\n[Image not attached: deep one]");
  expect(done.notice).toContain("deep one");
});

it("marks a large paste where it landed, or only names its images if the owner changed it", async () => {
  const html = `${"<b><i>".repeat(6_000)}<img alt="deep" src="a.png">`;
  const draft = { value: "Shop and ", start: 9, end: 9 };
  const placed = await attach(paste("Shop", html, [], draft)!, [], "Shop and Shop");
  expect(placed.text).toBe("Shop and Shop\n[Image not attached: deep]");
  const changed = await attach(paste("Shop", html, [], draft)!, [], "Shop and the Sh");
  expect(changed.text).toBe("Shop and the Sh");
  expect(changed.notice).toContain("deep");
});

it("still saves long text as a file when its large HTML has no visible image", async () => {
  const plain = "Shop notes. ".repeat(1_000);
  const html = `${"<b><i>".repeat(6_000)}<img width="1" src="https://shop.example/p.gif">`;
  const done = await attach(paste(plain, html)!);
  expect(done.attachments.map(({ name }) => name)).toEqual(["Pasted text.txt"]);
  expect(done.text).toBe(done.tokens[0]);
  expect(done.notice).toBeNull();
});

it("does not move later images when one image has no match in the plain text", () => {
  const prose = "The shop opens at nine, closes at six and sends every order on the same day.";
  const result = paste(
    `1. Open the shop\n2. Pick a size\n3. Pay now\n4. Wait for it\n\n${prose}`,
    `<ol><li>Open the shop</li><li>Pick a size <img alt="size" src="${PNG}"></li><li>Pay now</li><li>Wait for it</li></ol><p>${prose} <img alt="map" src="${GIF}"></p>`,
  )!;
  expect(result.text).toBe(
    `1. Open the shop\n2. Pick a size [Image not attached: size]\n3. Pay now\n4. Wait for it\n\n${prose}\n[Image not attached: map]`,
  );
  // Nothing around the first image is in the text, so it goes where the next one is.
  const unmatched = paste(
    "7 8 9 Alpha Beta Gamma Delta Epsilon end",
    '<p>x</p><img alt="a" src="a.png"><p>Alpha Beta Gamma Delta Epsilon</p><img alt="b" src="b.png"><p>end</p>',
  )!;
  expect(unmatched.text.indexOf("not attached: a]")).toBeLessThan(
    unmatched.text.indexOf("not attached: b]"),
  );
  expect(unmatched.text.endsWith("[Image not attached: b] end")).toBe(true);
});

it("skips emoji images, but not pictures or images without a description", () => {
  const image = (alt: string, more = "") =>
    `<p>Hello <img alt="${alt}" ${more} src="https://shop.example/e.png"></p>`;
  for (const emoji of ["🎉", "👩‍💻", "👍🏽", "🇹🇷", "1️⃣", "❤️", "🎉 🎉"]) {
    expect(paste(`Hello ${emoji}`, image(emoji))).toBeNull();
    // Long text with only emoji images still becomes a file.
    expect(paste(`Hello ${emoji} ${"Shop notes. ".repeat(1_000)}`, image(emoji))).toBeNull();
  }
  for (const real of ["", "12", "©", "🎉 party"])
    expect(paste("Hello", image(real))?.images).toHaveLength(1);
  expect(paste("Hello", image("🎉", 'width="640"'))?.images).toHaveLength(1);
  // The emoji is part of the text, so the next image keeps its place.
  expect(
    paste(
      "Hi 🎉 all done",
      '<p>Hi <img alt="🎉" src="e.png"> all <img alt="a" src="a.png">done</p>',
    )?.text,
  ).toBe("Hi 🎉 all [Image not attached: a] done");
});

it("treats only lines of file addresses as copied files", () => {
  expect(paste("File: report.md ![a](app://a)")?.text).toBe(
    "File: report.md [Image not attached: a]",
  );
  expect(paste("File: report.md", "", [png("image.png")])?.text).toBe(
    "File: report.md\n[Image not attached: image.png]",
  );
  expect(paste("file:///shop/a.png\nfile:///shop/b.png", "", [png("a.png")])).toBeNull();
  expect(paste("file:///shop/a.png\n![a](app://a)")?.images).toHaveLength(1);
});

it("names HTML images that the Markdown does not show and never swaps two images", () => {
  const web = (name: string) => `<img alt="${name}" src="https://shop.example/${name}.png">`;
  // Different counts, and no bytes.
  expect(
    paste("![one](app://1) ![two](app://2)", web("one") + web("two") + web("three"))?.images.map(
      ({ name }) => name,
    ),
  ).toEqual(["one", "two", "three"]);
  expect(
    paste(
      "![one](https://shop.example/one.png) ![x](app://x) ![y](app://y)",
      web("one"),
    )?.images.map(({ name }) => name),
  ).toEqual(["one", "x", "y"]);
  // Equal counts, but another image.
  const other = paste("![one](app://1)", `<img alt="two" src="${PNG}">`)!;
  expect(other.text).toBe("[Image not attached: one]\n[Image not attached: two]");
  expect(names(other)).toEqual([undefined, "two.png"]);
  expect(names(paste("![one](app://1)", `<img alt="one" src="${PNG}">`))).toEqual(["one.png"]);
});

it("keeps long text in the draft when its image is next to text that looks like a tag", () => {
  for (const start of [
    "Open <Settings and look at ![image.png](app://1)\nthen press > to go on",
    "if (a <b && ![image.png](app://1)) return c => d",
  ]) {
    const result = paste(`${start}\n${"Shop notes. ".repeat(900)}`);
    expect(result?.text).toContain("[Image not attached: image.png]");
    expect(result?.longText).toBeUndefined();
  }
});

it("adds many images quickly and shortens only the notice", () => {
  const count = 5_000;
  const plain = Array.from({ length: count }, (_, index) => `![](${index})`).join("");
  const started = performance.now();
  const result = paste(plain)!;
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(result.images).toHaveLength(count);
  expect(result.text).toContain("[Image not attached: 4999](4999)");
  const notice = missingImagesNotice(result.images.map(({ name }) => name))!;
  expect(notice).toContain("4000");
  expect(notice.length).toBeLessThan(10_000);
});
