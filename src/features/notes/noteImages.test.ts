// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguagePreference } from "../../shared/i18n";
import {
  createRecoveredNote,
  insertNoteImagesMarkdown,
  isNoteImagePath,
  noteImageAttachments,
  noteImageMarkdown,
  type NoteImageAsset,
  saveNoteImagesFromPaths,
  saveNoteImagesFromFiles,
  noteImageApplicationErrors,
  noteImageFailures,
  formatNoteImageFailures,
} from "./noteImages";
import {
  resolveNoteImagePath,
  noteImageForDisplay,
  peekNoteImagePath,
  deleteNote,
  invalidateNotes,
  invalidateNoteImagePaths,
} from "./notes";
import { requireNoteWork } from "./notesInputOwners";
import { beginNotesInputClosure, captureNotesInputs } from "./notesInputClosure";
import { resetNoteInputWindowForTest } from "./testing/noteInputWindow.test-support";

// `invoke` only reads the picked files; every note read and write goes to the Host.
const invoke = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../connections/public/localHost", () => ({ localHostRequest: request }));
beforeEach(() => resetNoteInputWindowForTest());

type HostParams = { asset?: string; noteId?: string; note?: Record<string, unknown> };
/** What the Host serves for an image: its bytes, which the renderer shows as a data URL. */
const hostImage = (asset: string) => ({ mimeType: "image/png", dataBase64: btoa(asset) });
const shown = (asset: string) => `data:image/png;base64,${btoa(asset)}`;
const calls = (method: string) => request.mock.calls.filter(([name]) => name === method);

it("localizes the supported-image error for an empty image selection", async () => {
  await setLanguagePreference("tr");
  try {
    await expect(saveNoteImagesFromPaths("note-1", [])).rejects.toThrow(
      "PNG, JPG, GIF, WebP veya SVG görseli bırakın.",
    );
  } finally {
    await setLanguagePreference("en");
  }
});

it("attaches each image of a note once and names the ones it could not read", async () => {
  request.mockReset();
  request.mockImplementation(async (_method: string, params: HostParams) => {
    if (params.asset!.endsWith("lost.png")) throw new Error("Note image was not found");
    return hostImage(params.asset!);
  });
  invoke.mockReset();
  invoke.mockImplementation(
    async (_command: string, args: { name: string }) => `/saved/${args.name}`,
  );
  const { files, missing } = await noteImageAttachments(
    "![a](/note-assets/note-a/cart.png) ![a](/note-assets/note-a/cart.png) ![b](/note-assets/note-a/lost.png) ![web](https://example.com/note-assets/note-a/web.png)",
  );
  expect(files).toMatchObject([
    { name: "cart.png", mimeType: "image/png", kind: "image", path: "/saved/cart.png" },
  ]);
  expect(missing).toEqual(["lost.png"]);
  expect(await noteImageAttachments("No images")).toEqual({ files: [], missing: [] });
  expect(calls("notes.images.read")).toHaveLength(2);
});

it("copies recovery note assets once, rewrites references and leaves generated and remote links intact", async () => {
  request.mockReset();
  request.mockImplementation(async (method: string, params: HostParams) => {
    if (method === "notes.images.read") return hostImage(params.asset!);
    if (method === "notes.images.save")
      return { name: "image.png", markdownPath: `/note-assets/${params.noteId}/copy.png` };
    if (method === "notes.upsert") return { ...params.note, updatedAt: 1 };
    throw new Error(method);
  });
  const saved = await createRecoveredNote({
    title: "Recovered",
    tags: [],
    body: "![a](/note-assets/original/image.png) ![b](/note-assets/original/image.png) ![g](/generated-images/image.png) ![web](https://example.com/note-assets/original/image.png)",
  });
  expect(calls("notes.images.save")).toHaveLength(1);
  expect(calls("notes.images.save")[0][1]).toMatchObject({
    fileName: "image.png",
    dataBase64: btoa("/note-assets/original/image.png"),
  });
  expect(saved.body).toBe(
    `![a](/note-assets/${saved.id}/copy.png) ![b](/note-assets/${saved.id}/copy.png) ![g](/generated-images/image.png) ![web](https://example.com/note-assets/original/image.png)`,
  );
  expect(saved.id).not.toBe("original");
  expect(request.mock.calls.at(-1)?.[1].expectedUpdatedAt).toBe(0);
});

it("does not create a recovery note when copying an asset fails", async () => {
  request.mockReset();
  request.mockRejectedValue(new Error("Missing original image"));
  await expect(
    createRecoveredNote({
      title: "Draft",
      tags: [],
      body: "![a](/note-assets/original/image.png)",
    }),
  ).rejects.toThrow("Missing original image");
  expect(calls("notes.upsert")).toHaveLength(0);
});

it.each(["later lookup", "later copy", "upsert"])(
  "rolls back only the new attempt's images after a failed %s",
  async (failure) => {
    request.mockReset();
    let copiedId = "";
    let copies = 0;
    request.mockImplementation(async (method: string, params: HostParams) => {
      if (method === "notes.images.read") {
        if (failure === "later lookup" && params.asset === "/note-assets/original/b.png")
          throw new Error("Missing source");
        return hostImage(params.asset!);
      }
      if (method === "notes.images.save") {
        copies++;
        copiedId = params.noteId!;
        if (failure === "later copy" && copies === 2) throw new Error("Copy failed");
        return { name: "copy.png", markdownPath: `/note-assets/${copiedId}/${copies}.png` };
      }
      if (method === "notes.upsert") throw new Error("Save failed");
      if (method === "notes.images.discard") return true;
      throw new Error(method);
    });
    await expect(
      createRecoveredNote({
        title: "Recovered",
        tags: [],
        body: "![a](/note-assets/original/a.png) ![b](/note-assets/original/b.png)",
      }),
    ).rejects.toThrow(
      failure === "later lookup"
        ? "Missing source"
        : failure === "later copy"
          ? "Copy failed"
          : "Save failed",
    );
    expect(copiedId).not.toBe("original");
    expect(calls("notes.images.discard")).toEqual([
      ["notes.images.discard", { noteId: copiedId }, true],
    ]);
  },
);

describe("original image display continuation", () => {
  function hostImages() {
    invoke.mockReset().mockImplementation(async (command, args) => {
      if (command === "inspect_paths")
        return args.paths.map((path: string) => ({
          path,
          name: "image.png",
          size: 7,
          isDir: false,
        }));
      if (command === "read_file_base64") return "aW1hZ2U=";
      throw new Error(command);
    });
    request.mockReset().mockImplementation(async (method: string, params: HostParams) => {
      if (method === "notes.images.save")
        return {
          name: "exact image.png",
          markdownPath: `/note-assets/${params.noteId}/image.png`,
        };
      if (method === "notes.images.read") return hostImage(params.asset!);
      if (method === "notes.delete") return undefined;
      throw new Error(method);
    });
  }
  it("prefetches under the original work before publishing assets and serves only fulfilled data while closed", async () => {
    hostImages();
    const original = requireNoteWork("accepted-picker");
    const gate = beginNotesInputClosure("other-session", { owner: {}, timeoutMs: 10000 });
    try {
      const images = await saveNoteImagesFromPaths("original", ["C:/incoming/image.png"], original);
      const asset = images[0].markdownPath;
      const hostCalls = request.mock.calls.length;
      expect(await resolveNoteImagePath(asset)).toBe(shown(asset));
      expect(request.mock.calls).toHaveLength(hostCalls);
      await expect(resolveNoteImagePath("/note-assets/other/missing.png")).rejects.toThrow(
        "Preparing checkpoint",
      );
      expect(request.mock.calls).toHaveLength(hostCalls);
      // An explicit original operation still reads the actual current Host bytes.
      await resolveNoteImagePath(asset, original);
      expect(calls("notes.images.read")).toHaveLength(2);
      original();
      const cut = await gate.capture();
      expect(cut.current()).toBe(true);
      expect(cut.snapshots.every((row) => row.snapshot.qualified === false)).toBe(true);
      cut.release();
      gate.release();
      expect(await resolveNoteImagePath(asset)).toBe(shown(asset));
      expect(calls("notes.images.read")).toHaveLength(2);
    } finally {
      original();
      gate.release();
    }
  });
  it("retains a successful asset separately when its actual image read fails, without retrying the save", async () => {
    hostImages();
    const actual = request.getMockImplementation()!;
    const denied = new Error("Actual image read denied");
    request.mockImplementation((method: string, params: HostParams) =>
      method === "notes.images.read" ? Promise.reject(denied) : actual(method, params),
    );
    const outcome = await saveNoteImagesFromPaths("original", ["C:/incoming/image.png"]).catch(
      (error) => error,
    );
    expect(outcome.message).toContain("Image saved; display preparation failed");
    expect(noteImageApplicationErrors(outcome).map((error) => error.asset)).toEqual([
      { name: "exact image.png", markdownPath: "/note-assets/original/image.png" },
    ]);
    expect(peekNoteImagePath("/note-assets/original/image.png")).toBeNull();
    const data = await captureNotesInputs("target");
    try {
      const rows = data.snapshots.find((row) => row.snapshot.surface === "service-intents")!
        .snapshot.records;
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            command: "notes_save_image",
            args: { noteId: "original", fileName: "image.png" },
            phase: "result-application-unverified",
          }),
        ]),
      );
      expect(calls("notes.images.save")).toHaveLength(1);
      expect(calls("notes.upsert")).toHaveLength(0);
    } finally {
      data.release();
    }
  });
  it("bounds fulfilled display data, preserves it through note refresh, and clears only data at note deletion/profile reset", async () => {
    hostImages();
    for (let index = 0; index < 257; index++)
      await resolveNoteImagePath(`/note-assets/owner/${index}.png`);
    expect(peekNoteImagePath("/note-assets/owner/0.png")).toBeNull();
    expect(peekNoteImagePath("/note-assets/owner/1.png")).toBeTruthy();
    invalidateNotes();
    expect(peekNoteImagePath("/note-assets/owner/1.png")).toBeTruthy();
    await resolveNoteImagePath("/note-assets/other/kept.png");
    await deleteNote("owner", 1);
    expect(peekNoteImagePath("/note-assets/owner/1.png")).toBeNull();
    expect(peekNoteImagePath("/note-assets/other/kept.png")).toBeTruthy();
    invalidateNoteImagePaths();
    expect(peekNoteImagePath("/note-assets/other/kept.png")).toBeNull();
    const gate = beginNotesInputClosure("target", { owner: {}, timeoutMs: 10000 });
    const count = request.mock.calls.length;
    try {
      await expect(resolveNoteImagePath("/note-assets/other/kept.png")).rejects.toThrow(
        "Preparing checkpoint",
      );
      expect(request.mock.calls).toHaveLength(count);
    } finally {
      gate.release();
    }
  });
  it("keeps each saved-but-unapplied asset alongside partial successes", async () => {
    hostImages();
    const actual = request.getMockImplementation()!;
    let writes = 0;
    request.mockImplementation((method: string, params: HostParams) => {
      if (method === "notes.images.save")
        return Promise.resolve({
          name: `exact-${++writes}.png`,
          markdownPath: `/note-assets/original/${writes}.png`,
        });
      if (method === "notes.images.read" && params.asset!.endsWith("/1.png"))
        return Promise.reject(new Error("Image unavailable"));
      return actual(method, params);
    });
    const images = await saveNoteImagesFromPaths("original", [
      "C:/incoming/one.png",
      "C:/incoming/two.png",
    ]);
    expect(images).toEqual([{ name: "exact-2.png", markdownPath: "/note-assets/original/2.png" }]);
    expect(noteImageApplicationErrors(images).map((error) => error.asset)).toEqual([
      { name: "exact-1.png", markdownPath: "/note-assets/original/1.png" },
    ]);
    expect(noteImageFailures(images)).toEqual([
      { name: "image.png", reason: "Image saved; display preparation failed: Image unavailable" },
    ]);
    expect(peekNoteImagePath("/note-assets/original/1.png")).toBeNull();
    expect(peekNoteImagePath("/note-assets/original/2.png")).toBeTruthy();
    const data = await captureNotesInputs("target");
    expect(
      data.snapshots.find((row) => row.snapshot.surface === "service-intents")!.snapshot.records,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          command: "notes_save_image",
          phase: "result-application-unverified",
        }),
      ]),
    );
    data.release();
    expect(writes).toBe(2);
  });
  it("shares pending display reads only within the same profile and retries failures", async () => {
    hostImages();
    const asset = "/note-assets/owner/shared.png";
    request.mockRejectedValueOnce(new Error("not ready"));
    const results = await Promise.allSettled([
      resolveNoteImagePath(asset),
      resolveNoteImagePath(asset),
    ]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(calls("notes.images.read")).toHaveLength(1);
    const pending = resolveNoteImagePath(asset);
    invalidateNoteImagePaths();
    await Promise.all([pending, resolveNoteImagePath(asset), resolveNoteImagePath(asset)]);
    expect(calls("notes.images.read")).toHaveLength(3);
    expect(peekNoteImagePath(asset)).toBe(shown(asset));
  });

  it("bounds retained data URLs by size and releases their weight on reset", async () => {
    hostImages();
    request.mockResolvedValue({ mimeType: "image/png", dataBase64: "a".repeat(12 * 1024 * 1024) });
    const assets = ["one", "two", "three"].map((id) => `/note-assets/owner/${id}.png`);
    for (const asset of assets) await resolveNoteImagePath(asset);
    expect(peekNoteImagePath(assets[0]!) === null).toBe(true);
    expect(peekNoteImagePath(assets[1]!) !== null).toBe(true);
    invalidateNoteImagePaths();
    for (const asset of assets.slice(0, 2)) await resolveNoteImagePath(asset);
    expect(peekNoteImagePath(assets[0]!) !== null).toBe(true);
  });

  it("does not republish a path from an old pending profile generation after cache reset", async () => {
    hostImages();
    let resolve!: (image: ReturnType<typeof hostImage>) => void;
    request.mockReset().mockReturnValue(
      new Promise<ReturnType<typeof hostImage>>((yes) => {
        resolve = yes;
      }),
    );
    const pending = resolveNoteImagePath("/note-assets/original/old.png");
    const display = noteImageForDisplay("/note-assets/original/old.png");
    invalidateNoteImagePaths();
    resolve(hostImage("old-profile"));
    // Preserve the actual Host outcome while retaining unverified application.
    expect(await pending).toBe(shown("old-profile"));
    expect(await display).toBeUndefined();
    expect(peekNoteImagePath("/note-assets/original/old.png")).toBeNull();
    const data = await captureNotesInputs("target");
    expect(
      data.snapshots.find((row) => row.snapshot.surface === "service-intents")!.snapshot.records,
    ).toEqual([
      expect.objectContaining({
        command: "notes_image_path",
        phase: "result-application-unverified",
      }),
    ]);
    data.release();
    expect(request).toHaveBeenCalledOnce();
  });
  it("preserves the first saved image when the next save is refused, without retrying either input", async () => {
    const failed = new Error("Second image save refused");
    let saves = 0;
    request.mockReset().mockImplementation(async (method: string, params: HostParams) => {
      if (method === "notes.images.save") {
        if (++saves === 2) throw failed;
        return { name: "one.png", markdownPath: "/note-assets/original/one.png" };
      }
      if (method === "notes.images.read") return hostImage(params.asset!);
      throw new Error(method);
    });
    const files = [
      new File([new Uint8Array([1, 2, 3])], "one.png", { type: "image/png" }),
      new File([new Uint8Array([4, 5, 6])], "two.png", { type: "image/png" }),
    ];
    const assets = await saveNoteImagesFromFiles("original", files);
    expect(assets).toEqual([{ name: "one.png", markdownPath: "/note-assets/original/one.png" }]);
    expect(noteImageApplicationErrors(assets)).toEqual([]);
    expect(noteImageFailures(assets)).toEqual([
      { name: "two.png", reason: "Second image save refused" },
    ]);
    expect(formatNoteImageFailures(noteImageFailures(assets), assets.length)).toBe(
      "Added 1 image, but could not add 1: two.png: Second image save refused",
    );
    expect(insertNoteImagesMarkdown("exact original", 5, 5, assets).value).toContain(
      "![one.png](/note-assets/original/one.png)",
    );
    expect(calls("notes.images.save").map(([, params]) => params)).toEqual([
      { noteId: "original", fileName: "one.png", dataBase64: "AQID" },
      { noteId: "original", fileName: "two.png", dataBase64: "BAUG" },
    ]);
    expect(calls("notes.images.read")).toHaveLength(1);
    expect(calls("notes.upsert")).toHaveLength(0);
  });
  it("reports oversized skipped blobs and path read refusals alongside successful images without replaying saves", async () => {
    hostImages();
    const valid = new File([new Uint8Array([1, 2, 3])], "good.png", { type: "image/png" });
    const huge = new File([new Uint8Array(1)], "huge.png", { type: "image/png" });
    Object.defineProperty(huge, "size", { value: 25 * 1024 * 1024 });
    const blobAssets = await saveNoteImagesFromFiles("original", [valid, huge]);
    expect(blobAssets).toEqual([
      { name: "exact image.png", markdownPath: "/note-assets/original/image.png" },
    ]);
    expect(noteImageApplicationErrors(blobAssets)).toEqual([]);
    expect(noteImageFailures(blobAssets)).toEqual([
      { name: "huge.png", reason: "Image is too large to add." },
    ]);
    expect(calls("notes.images.save")).toHaveLength(1);

    request.mockClear();
    invoke.mockImplementation(
      async (command: string, args: { paths?: string[]; path?: string }) => {
        if (command === "inspect_paths")
          return (args.paths ?? []).map((path) => ({
            path,
            name: path.split("/").pop() ?? "image.png",
            size: 7,
            isDir: false,
          }));
        if (command === "read_file_base64") {
          if (args.path === "C:/incoming/denied.png") throw new Error("Permission denied");
          return "aW1hZ2U=";
        }
        throw new Error(command);
      },
    );
    const pathAssets = await saveNoteImagesFromPaths("original", [
      "C:/incoming/ok.png",
      "C:/incoming/denied.png",
    ]);
    expect(pathAssets).toEqual([
      { name: "exact image.png", markdownPath: "/note-assets/original/image.png" },
    ]);
    expect(noteImageApplicationErrors(pathAssets)).toEqual([]);
    expect(noteImageFailures(pathAssets)).toEqual([
      { name: "denied.png", reason: "Permission denied" },
    ]);
    expect(calls("notes.images.save")).toHaveLength(1);
  });
  it("preserves the original save rejection when no image was saved", async () => {
    const failed = new Error("Actual image save refused");
    request.mockReset().mockRejectedValue(failed);
    await expect(
      saveNoteImagesFromFiles("original", [
        new File([new Uint8Array([1, 2, 3])], "one.png", { type: "image/png" }),
      ]),
    ).rejects.toBe(failed);
    expect(request.mock.calls.map(([method]) => method)).toEqual(["notes.images.save"]);
  });
  it("preserves both application and failure outcomes when the first image rejects with a string and a later one fails display", async () => {
    hostImages();
    const actual = request.getMockImplementation()!;
    request.mockImplementation((method: string, params: HostParams) => {
      if (method === "notes.images.save")
        return Promise.resolve({
          name: "saved-unshown.png",
          markdownPath: "/note-assets/original/saved-unshown.png",
        });
      if (method === "notes.images.read") return Promise.reject(new Error("Display failed"));
      return actual(method, params);
    });
    invoke.mockImplementation(
      async (command: string, args: { paths?: string[]; path?: string }) => {
        if (command === "inspect_paths")
          return (args.paths ?? []).map((path) => ({
            path,
            name: path.split("/").pop() ?? "image.png",
            size: 7,
            isDir: false,
          }));
        if (command === "read_file_base64") {
          if (args.path === "C:/incoming/denied.png") return Promise.reject("Permission denied");
          return "aW1hZ2U=";
        }
        throw new Error(command);
      },
    );
    let thrown: unknown;
    try {
      await saveNoteImagesFromPaths("original", [
        "C:/incoming/denied.png",
        "C:/incoming/saved-unshown.png",
      ]);
    } catch (err: unknown) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("Permission denied");
    expect(noteImageApplicationErrors(thrown).map((error) => error.asset)).toEqual([
      { name: "saved-unshown.png", markdownPath: "/note-assets/original/saved-unshown.png" },
    ]);
    expect(noteImageFailures(thrown)).toEqual([
      { name: "denied.png", reason: "Permission denied" },
      {
        name: "saved-unshown.png",
        reason: "Image saved; display preparation failed: Display failed",
      },
    ]);
  });
});

it("reports failed rollback without hiding the original recovery failure", async () => {
  request.mockReset();
  request.mockImplementation(async (method: string, params: HostParams) => {
    if (method === "notes.images.read") return hostImage(params.asset!);
    if (method === "notes.images.save")
      return { name: "copy.png", markdownPath: `/note-assets/${params.noteId}/copy.png` };
    if (method === "notes.upsert") throw new Error("Save failed");
    throw new Error("Cleanup failed");
  });
  await expect(
    createRecoveredNote({
      title: "Recovered",
      tags: [],
      body: "![a](/note-assets/original/a.png)",
    }),
  ).rejects.toThrow(/Save failed[\s\S]*Cleanup failed/);
});

const image: NoteImageAsset = {
  name: "Architecture [draft].png",
  markdownPath: "/note-assets/note-1/123-architecture-draft.png",
};

describe("note image markdown", () => {
  it("escapes image names used as alt text", () => {
    expect(noteImageMarkdown(image)).toBe(
      "![Architecture \\[draft\\].png](/note-assets/note-1/123-architecture-draft.png)",
    );
  });

  it("inserts images as blocks at the cursor", () => {
    expect(insertNoteImagesMarkdown("BeforeAfter", 6, 6, [image])).toEqual({
      value:
        "Before\n\n![Architecture \\[draft\\].png](/note-assets/note-1/123-architecture-draft.png)\n\nAfter",
      cursor: 85,
    });
  });

  it("replaces the selection and separates multiple images", () => {
    const second = {
      name: "flow.png",
      markdownPath: "/note-assets/note-1/456-flow.png",
    };
    expect(insertNoteImagesMarkdown("Top\nreplace\nBottom", 4, 12, [image, second])).toEqual({
      value: [
        "Top",
        "",
        noteImageMarkdown(image),
        "",
        noteImageMarkdown(second),
        "",
        "Bottom",
      ].join("\n"),
      cursor: 129,
    });
  });

  it("recognizes only note asset references", () => {
    expect(isNoteImagePath(image.markdownPath)).toBe(true);
    expect(isNoteImagePath("https://example.com/image.png")).toBe(false);
  });
});
