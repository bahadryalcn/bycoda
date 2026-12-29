// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, Fragment, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { SocialMediaEditor } from "../../model/socialMediaEditor";
import { emptyDraft, type ContentDraft, type ContentMedia } from "./contentDraft";
import { probeVideo } from "./mediaProbe";
import { useComposerMedia, type ComposerMedia, type ComposerMediaInput } from "./useComposerMedia";

vi.mock("./mediaProbe", () => ({ probeVideo: vi.fn() }));

let element: HTMLDivElement;
let root: Root;
let draft: ContentDraft;
let setDraft: ComposerMediaInput["onDraft"];
let media: ComposerMedia;
let handlers: Record<string, (input: Record<string, unknown>) => unknown>;

const upload = vi.fn();
const uploadVideo = vi.fn();
const mediaClaim = vi.fn(async (..._args: unknown[]) => ({ revision: 2 }));
const mediaInspect = vi.fn(async (..._args: unknown[]) => ({ managed: true, revision: 2 }));
const request = vi.fn(async (action: string, input: Record<string, unknown> = {}) =>
  handlers[action]?.(input),
);
const client = {
  upload,
  uploadVideo,
  mediaClaim,
  mediaInspect,
  request,
} as unknown as SocialClient;

const account = (platform: SocialAccount["platform"], patch = {}) =>
  ({
    id: platform,
    platform,
    name: platform,
    connection: "oauth",
    scopes: [],
    ...patch,
  }) as unknown as SocialAccount;
const snapshotOf = (accounts: SocialAccount[], status = "available") =>
  ({
    accounts,
    capabilities: Object.fromEntries(
      accounts.map(({ id }) => [
        id,
        [
          {
            operation: "media",
            status,
            reasonCode: status === "available" ? "" : "unsupported.not_yet",
          },
        ],
      ]),
    ),
  }) as unknown as SocialSnapshot;

type Props = Partial<ComposerMediaInput> & { initial?: ContentMedia[] };

function Harness({ initial = [], ...patch }: Props) {
  const [value, setValue] = useState<ContentDraft>({ ...emptyDraft(), media: initial });
  const [editor] = useState(() => new SocialMediaEditor(client));
  const anchor = useRef(null);
  draft = value;
  setDraft = setValue;
  media = useComposerMedia({
    client,
    editor,
    projectId: "p1",
    accounts: [],
    draft: value,
    onDraft: setValue,
    anchor,
    ...patch,
  });
  return createElement(Fragment, null, media.attachments, media.layer);
}

function render(props: Props = {}) {
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(Harness, props),
      ),
    ),
  );
}

const text = () => document.body.textContent ?? "";
const fileInput = () => element.querySelector<HTMLInputElement>('input[type="file"]')!;
const button = (label: string) =>
  [...document.body.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  );
const command = (id: string) =>
  media.menu.find((item) => "id" in item && item.id === id) as {
    disabled?: boolean;
    disabledReason?: string;
  };

async function flush() {
  await act(async () => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function click(label: string) {
  act(() => button(label)!.click());
  await flush();
}
function choose(...files: File[]) {
  const input = fileInput();
  Object.defineProperty(input, "files", { configurable: true, value: files });
  act(() => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const file = (name: string, kind: string) => new File(["xxxxxxxxxxxxxx"], name, { type: kind });
const png = (name = "a.png") => file(name, "image/png");
const mp4 = () => file("clip.mp4", "video/mp4");
const saved = (localId: string, mediaId?: string): ContentMedia => ({
  localId,
  name: `${localId}.png`,
  media: { kind: "image", uploadId: localId },
  mediaId,
});
const ids = () => draft.media.map((item) => item.localId);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  handlers = {};
  request.mockClear();
  upload.mockReset().mockImplementation(async () => ({ uploadId: "u1" }));
  uploadVideo.mockReset().mockImplementation(async () => ({ uploadId: "v1" }));
  mediaClaim.mockClear();
  vi.mocked(probeVideo)
    .mockReset()
    .mockResolvedValue({ durationSeconds: 12, width: 1080, height: 1920 });
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

describe("what the chosen accounts accept", () => {
  it("keeps every way open until an account limits it", () => {
    render();
    expect(command("files").disabled).toBe(false);
    expect(command("library").disabled).toBe(false);
  });

  it("closes all of them with the account's reason when no account can upload media", () => {
    const accounts = [account("x")];
    render({ accounts, snapshot: snapshotOf(accounts, "unsupported") });
    expect(command("files")).toMatchObject({ disabled: true, disabledReason: "Not available yet" });
    expect(command("library").disabled).toBe(true);
  });

  it("takes a web address, and uploads only when the Host has a public address", () => {
    const accounts = [account("threads")];
    const snapshot = snapshotOf(accounts);
    render({ accounts, snapshot });
    expect([command("files").disabled, command("url").disabled]).toEqual([true, false]);
    render({ accounts, snapshot: { ...snapshot, publicMediaUploads: true } });
    expect([command("files").disabled, command("url").disabled]).toEqual([false, false]);
  });

  it("closes everything while the post is locked", () => {
    render({ locked: "Already scheduled.", initial: [saved("a")] });
    expect(command("files").disabledReason).toBe("Already scheduled.");
    expect(fileInput().disabled).toBe(true);
    expect(
      button("a.png")!.getAttribute("aria-disabled") ?? button("a.png")!.hasAttribute("disabled"),
    ).toBeTruthy();
  });
});

describe("a web address", () => {
  const open = () => {
    const accounts = [account("threads")];
    render({ accounts, snapshot: snapshotOf(accounts) });
    act(() => media.pick("url"));
    return document.querySelector<HTMLInputElement>('input[type="url"]')!;
  };

  it("attaches a public HTTPS file without uploading it", async () => {
    type(open(), "https://cdn.example.com/cover.jpg");
    await click("Attach");
    expect(draft.media).toEqual([
      expect.objectContaining({
        name: "cover.jpg",
        media: { kind: "image", url: "https://cdn.example.com/cover.jpg" },
      }),
    ]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("refuses an address with credentials and keeps what was typed", async () => {
    const field = open();
    type(field, "https://user:pass@cdn.example.com/cover.jpg");
    await click("Attach");
    expect(text()).toContain("Enter a public HTTPS media URL without credentials.");
    expect(field.value).toContain("cdn.example.com/cover.jpg");
    expect(draft.media).toEqual([]);
  });
});

describe("uploading files", () => {
  it("adds several files in their order, after what is attached by then", async () => {
    let finish!: (value: { uploadId: string }) => void;
    upload
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockImplementationOnce(async () => ({ uploadId: "u2" }));
    const onBusyChange = vi.fn();
    render({ initial: [saved("old")], onBusyChange });
    choose(png("a.png"), png("b.png"));
    await flush();
    expect(text()).toContain("Uploading…");
    expect(fileInput().disabled).toBe(true);
    act(() =>
      setDraft((current) => ({ ...current, text: "Typed meanwhile", media: [saved("new")] })),
    );
    finish({ uploadId: "u1" });
    await flush();
    expect(ids()).toEqual(["new", "u1", "u2"]);
    expect(draft.text).toBe("Typed meanwhile");
    expect(onBusyChange.mock.calls.map(([value]) => value)).toEqual([true, false]);
  });

  it("keeps the Host's managed media and adopts the upload for this editor", async () => {
    upload.mockImplementation(async () => ({
      uploadId: "u1",
      managed: { mediaId: "m1", uploadClaimId: "claim", revision: 1 },
    }));
    render();
    choose(png());
    await flush();
    expect(mediaClaim).toHaveBeenCalledWith(
      "transfer",
      expect.objectContaining({ mediaId: "m1", expectedRevision: 1 }),
    );
    expect(draft.media[0]!.mediaId).toBe("m1");
  });

  it("records a video's length and size, and attaches one that cannot be read", async () => {
    render();
    choose(mp4());
    await flush();
    expect(draft.media[0]).toMatchObject({
      media: { kind: "video", uploadId: "v1" },
      probe: { durationSeconds: 12, width: 1080, height: 1920 },
    });
    vi.mocked(probeVideo).mockRejectedValue(new Error("The video could not be read."));
    choose(mp4());
    await flush();
    expect(draft.media[1]!.media.kind).toBe("video");
    expect(draft.media[1]!.probe).toBeUndefined();
  });

  it("sends a large WebM for one YouTube account through its own upload path", async () => {
    const accounts = [account("youtube")];
    const video = file("clip.webm", "video/webm");
    Object.defineProperty(video, "size", { value: 70 * 1024 ** 2 });
    render({ accounts, snapshot: snapshotOf(accounts) });
    choose(video);
    await flush();
    expect(uploadVideo).toHaveBeenCalledWith(video, undefined, "youtube");
    expect(draft.media[0]).toMatchObject({ youtubeApiOnly: true });
  });

  it.each([
    ["a GIF", [file("a.gif", "image/gif")]],
    ["a PDF", [file("a.pdf", "application/pdf")]],
    ["a WebM video", [file("a.webm", "video/webm")]],
    ["a pick with one good file", [png(), file("a.gif", "image/gif")]],
  ])("refuses %s before uploading anything", async (_name, files) => {
    render();
    choose(...files);
    await flush();
    expect(upload).not.toHaveBeenCalled();
    expect(uploadVideo).not.toHaveBeenCalled();
    expect(draft.media).toEqual([]);
    expect(text()).toContain("Use JPEG or PNG images, or one MP4 video.");
  });

  it("refuses a pick with an oversized file before uploading any of it", async () => {
    const big = png("big.png");
    Object.defineProperty(big, "size", { value: 6 * 1024 * 1024 });
    render();
    choose(mp4(), big);
    await flush();
    expect(text()).toContain("Images can be at most 5 MiB.");
    expect(uploadVideo).not.toHaveBeenCalled();
  });

  it("shows a failed upload and clears it on the next try", async () => {
    upload.mockImplementationOnce(async () => {
      throw new Error("Upload failed.");
    });
    render();
    choose(png());
    await flush();
    expect(text()).toContain("Upload failed.");
    expect(draft.media).toEqual([]);
    choose(png());
    await flush();
    expect(ids()).toEqual(["u1"]);
    expect(text()).not.toContain("Upload failed.");
  });
});

describe("an attached file", () => {
  it("is removed even when its claim cannot be released right now", async () => {
    const releaseCurrent = vi.fn(async () => {
      throw new Error("Host offline");
    });
    render({
      editor: { releaseCurrent } as unknown as SocialMediaEditor,
      initial: [saved("a", "m1"), saved("b")],
    });
    await click("a.png");
    await click("Remove");
    expect(ids()).toEqual(["b"]);
    expect(releaseCurrent).toHaveBeenCalledWith("m1");
    await click("b.png");
    await click("Remove");
    expect(ids()).toEqual([]);
    expect(releaseCurrent).toHaveBeenCalledOnce();
  });

  it("moves only within the attachment list, keeping descriptions and media claims", async () => {
    const releaseCurrent = vi.fn();
    const a = saved("a", "m1");
    const b = { ...saved("b", "m2"), alt: "Blue balloon" };
    render({ editor: { releaseCurrent } as unknown as SocialMediaEditor, initial: [a, b] });
    await click("b.png");
    expect(button("Move right")).toBeUndefined();
    await click("Move left");
    expect(draft.media).toEqual([b, a]);
    await click("b.png");
    expect(button("Move left")).toBeUndefined();
    await click("Move right");
    expect(draft.media).toEqual([a, b]);
    expect(releaseCurrent).not.toHaveBeenCalled();
  });

  it("takes one description for every account that publishes one", async () => {
    render({ accounts: [account("instagram")], initial: [saved("a")] });
    await click("a.png");
    type(document.querySelector("textarea")!, "A yellow kite.");
    expect(draft.media[0]!.alt).toBe("A yellow kite.");
  });

  it("offers no description when no chosen account publishes one", async () => {
    render({ accounts: [account("facebook")], initial: [saved("a")] });
    await click("a.png");
    expect(document.querySelector("textarea")).toBeNull();
  });
});

describe("the library", () => {
  const item = (id: string, kind = "image") => ({
    id,
    name: id,
    media: { kind, uploadId: id },
    source: "upload",
    tags: [],
    createdAt: 1,
    ...(kind === "video" ? { durationSeconds: 12 } : {}),
  });
  const claimExisting = vi.fn(async (_id: string) => {});
  const open = async (props: Props = {}) => {
    claimExisting.mockClear();
    render({ editor: { claimExisting } as unknown as SocialMediaEditor, ...props });
    act(() => media.pick("library"));
    await flush();
  };

  it("attaches files under their own claim, one at a time, and marks them", async () => {
    let finish!: () => void;
    claimExisting.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    handlers["library.list"] = () => ({ items: [item("u1", "video"), item("u2")] });
    await open();
    await click("Attach u1");
    await click("Attach u2");
    expect(claimExisting.mock.calls).toEqual([["u1"]]);
    finish();
    await flush();
    expect(draft.media).toEqual([
      expect.objectContaining({
        localId: "u1",
        probe: expect.objectContaining({ durationSeconds: 12 }),
      }),
    ]);
    expect(button("Attach u1")!.getAttribute("aria-pressed")).toBe("true");
    expect(button("Attach u1")!.textContent).toContain("Attached");
    expect(button("Attach u2")!.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("shows why a file cannot join, without hovering over it", async () => {
    handlers["library.list"] = () => ({ items: [item("guide", "document")] });
    await open();
    expect(button("Attach guide")!.textContent).toContain(
      "PDF documents require a LinkedIn account.",
    );
  });

  it("saves an attached file to the library once", async () => {
    handlers["library.add"] = () => ({});
    render({ initial: [saved("a")] });
    await click("a.png");
    await click("Add to library");
    expect(request).toHaveBeenCalledWith("library.add", {
      name: "a.png",
      media: { kind: "image", uploadId: "a" },
      source: "upload",
      projectId: "p1",
    });
    await click("a.png");
    expect(button("In library")).toBeDefined();
  });
});
