// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { pickFiles } from "../../../platform/tauri/fs";
import { useQuickAttachments } from "./useQuickAttachments";

const native = vi.hoisted(() => ({ listen: vi.fn(), stop: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: native.listen }),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  pickFiles: vi.fn(),
  basename: (path: string) => path.split("/").pop(),
}));
let api: ReturnType<typeof useQuickAttachments>;
let root: Root;
let container: HTMLDivElement;
let supported = true;
let owner: Parameters<typeof useQuickAttachments>[3];
let nativeEvent: (event: {
  payload: { type: string; paths?: string[]; position?: { x: number; y: number } };
}) => void;
const dropBadge = () => document.querySelector(".pointer-drop-hint")?.textContent ?? null;
const frame = document.createElement("div");
const onError = vi.fn();
/** What a file manager would have put on the native clipboard. */
let clipboardPaths: string[];
function Harness() {
  api = useQuickAttachments(supported, onError, undefined, owner, { current: frame });
  return null;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  supported = true;
  owner = undefined;
  clipboardPaths = [];
  vi.mocked(pickFiles).mockResolvedValue(["/tmp/image.png"]);
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "clipboard_file_paths") return clipboardPaths;
    if (cmd === "inspect_paths")
      return (args as { paths: string[] }).paths.map((path) => ({
        path,
        name: path.split("/").pop(),
        size: 4,
        isDir: false,
      }));
    if (cmd === "read_file_base64") return "dGVzdA==";
    if (cmd === "write_attachment") return "/tmp/pasted.png";
    if (cmd === "quick_composer_capture") return "/tmp/Screenshot.png";
    throw new Error(`Unexpected command: ${cmd}`);
  });
  native.listen.mockImplementation(async (callback) => {
    nativeEvent = callback;
    return native.stop;
  });
  container = document.createElement("div");
  document.body.append(container, frame);
  root = createRoot(container);
  act(() => root.render(createElement(Harness)));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  frame.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("chooses files, deduplicates repeat selections, and removes attachments", async () => {
  await act(async () => {
    await api.chooseFiles();
  });
  expect(api.files).toHaveLength(1);
  await act(async () => {
    await api.chooseFiles();
  });
  expect(api.files).toHaveLength(1);
  act(() => api.remove(api.files[0].id));
  expect(api.files).toEqual([]);
});

it("pastes an image into a portable file while retaining its thumbnail", async () => {
  const preventDefault = vi.fn();
  await act(async () => {
    api.onPaste({
      clipboardData: {
        files: [new File(["test"], "pasted.png", { type: "image/png" })],
      },
      preventDefault,
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  expect(preventDefault).toHaveBeenCalled();
  expect(api.files[0]).toMatchObject({
    path: "/tmp/pasted.png",
    previewUrl: "blob:preview",
  });
  act(() => api.clear());
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
});

it("writes just the available slot when several files are pasted into an almost full draft", async () => {
  vi.mocked(pickFiles).mockResolvedValue(Array.from({ length: 19 }, (_, i) => `/tmp/${i}.txt`));
  await act(async () => {
    await api.chooseFiles();
  });
  expect(api.files).toHaveLength(19);
  await act(async () => {
    api.onPaste({
      clipboardData: { files: ["a.txt", "b.txt", "c.txt"].map((name) => new File(["a"], name)) },
      preventDefault: vi.fn(),
    } as never);
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ title: expect.stringContaining("20") }),
      ),
    );
  });
  expect(api.files).toHaveLength(20);
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "write_attachment")).toHaveLength(
    1,
  );
});

it.each([false, true])(
  "shows a long plain paste only as an attachment (draft edited: %s)",
  async (editDraft) => {
    const write = Promise.withResolvers<string>();
    const invokeOriginal = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command, args) =>
      command === "write_attachment" ? write.promise : invokeOriginal(command, args),
    );
    const field = document.createElement("textarea");
    container.append(field);
    field.value = "before replace after";
    field.setSelectionRange(7, 14);
    const text = "pasted source ".repeat(800);
    const preventDefault = vi.fn();
    const expected = editDraft ? /^revised \[.+\] draft$/ : /^before \[.+\] after$/;
    await act(async () => {
      api.onPaste({
        target: field,
        clipboardData: {
          files: [],
          getData: (type: string) => (type === "text/plain" ? text : ""),
        },
        preventDefault,
      } as never);
      expect(field.value).toBe("before replace after");
      if (editDraft) {
        field.value = "revised draft";
        field.setSelectionRange(0, 7);
      }
      write.resolve("/tmp/Pasted text.txt");
      await vi.waitFor(() => expect(field.value).toMatch(expected));
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(api.files).toMatchObject([{ name: "Pasted text.txt", size: text.length }]);
  },
);

it("keeps long text with images in the prompt and puts each attached image in its place", async () => {
  const field = document.createElement("textarea");
  container.append(field);
  field.value = "before replace after";
  field.setSelectionRange(7, 14);
  const prose = "Shop notes. ".repeat(900);
  const text = `![one.png](app://clipboard/image/a) ${prose}![two.png](app://clipboard/image/b)`;
  await act(async () => {
    api.onPaste({
      target: field,
      clipboardData: {
        files: [new File(["test"], "two.png", { type: "image/png" })],
        items: [],
        getData: (type: string) => (type === "text/plain" ? text : ""),
      },
      preventDefault: vi.fn(),
    } as never);
    // The text is there before the image is read.
    expect(field.value).toBe(
      `before [Image not attached: one.png] ${prose}[Image not attached: two.png] after`,
    );
    await vi.waitFor(() =>
      expect(field.value).toMatch(/\[Image\u00a01[^\]]*two\.png[^\]]*\] after$/),
    );
  });
  expect(field.value).toContain(`before [Image not attached: one.png] ${prose}`);
  expect(api.files).toMatchObject([{ kind: "image", path: "/tmp/pasted.png" }]);
  expect(onError).toHaveBeenLastCalledWith({ title: expect.stringContaining("one.png") });
});

it("keeps a deleted paste's image out of the next paste's place", async () => {
  const writes: ReturnType<typeof Promise.withResolvers<string>>[] = [];
  vi.mocked(invoke).mockImplementation(() => {
    const write = Promise.withResolvers<string>();
    writes.push(write);
    return write.promise;
  });
  const field = document.createElement("textarea");
  container.append(field);
  const paste = () =>
    api.onPaste({
      target: field,
      clipboardData: {
        files: [new File(["test"], "image.png", { type: "image/png" })],
        items: [],
        getData: (type: string) => (type === "text/plain" ? "See ![image.png](app://1) now" : ""),
      },
      preventDefault: vi.fn(),
    } as never);
  await act(async () => {
    paste();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    field.value = "";
    paste();
    expect(field.value).toBe("See [Image not attached: image.png (2)] now");
    // Reads run one after the other here, so there is only one finishing order.
    writes[0].resolve("/tmp/first.png");
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    writes[1].resolve("/tmp/second.png");
  });
  // React applies the files when `act` ends.
  await vi.waitFor(() => expect(api.files).toHaveLength(1));
  expect(api.files).toMatchObject([{ path: "/tmp/second.png" }]);
  expect(field.value).not.toContain("not attached");
});

it("saves text too long for a message as a file when its only image link is code", async () => {
  const field = document.createElement("textarea");
  container.append(field);
  await act(async () => {
    api.onPaste({
      target: field,
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) =>
          type === "text/plain" ? `\`![one.png](app://1)\` ${"Shop notes. ".repeat(22_000)}` : "",
      },
      preventDefault: vi.fn(),
    } as never);
    expect(field.value).toBe("[Text not attached: Pasted text.txt]");
  });
  await vi.waitFor(() => expect(api.files).toHaveLength(1));
  expect(api.files).toMatchObject([{ name: "Pasted text.txt" }]);
  expect(field.value).not.toContain("not attached");
});

/** A window owner that keeps a job's finished steps, so the job can be run again. */
function fakeOwner() {
  let draft = { attachments: [], prompt: "", choice: { harness: "codex" } };
  const stages = new Map<string, unknown>();
  const accepted = {
    apply: (operation: () => unknown) => operation(),
    async stage(key: string, operation: () => Promise<unknown>) {
      if (!stages.has(key)) stages.set(key, await operation());
      return stages.get(key);
    },
  };
  const fake = {
    launching: false,
    attachmentPending: 0,
    queue: { tail: Promise.resolve(), pending: 0, screenshot: false },
    draft: () => draft,
    update: (change: (current: typeof draft) => typeof draft) => (draft = change(draft)),
    canMutate: () => true,
    touch: () => {},
    retry: async () => {},
    prepare: (operation: (value: typeof accepted) => Promise<void>) => {
      fake.retry = () => operation(accepted);
      return operation(accepted);
    },
  };
  return fake;
}

it("names the image and keeps the error when the provider changes after the read", async () => {
  const fake = fakeOwner();
  owner = fake as never;
  act(() => root.unmount());
  root = createRoot(container);
  act(() => root.render(createElement(Harness)));
  const field = document.createElement("textarea");
  container.append(field);
  const write = Promise.withResolvers<string>();
  vi.mocked(invoke).mockImplementation(() => write.promise);
  await act(async () => {
    api.onPaste({
      target: field,
      clipboardData: {
        files: [new File(["test"], "two.png", { type: "image/png" })],
        items: [],
        getData: (type: string) => (type === "text/plain" ? "See ![two.png](app://2)" : ""),
      },
      preventDefault: vi.fn(),
    } as never);
    fake.launching = true;
    write.resolve("/tmp/two.png");
    await vi.waitFor(() =>
      expect(onError).toHaveBeenLastCalledWith({
        title: expect.stringMatching(/The provider changed.*not attached: two\.png\./),
      }),
    );
  });
  expect(field.value).toBe("See [Image not attached: two.png]");
  expect(fake.draft().attachments).toEqual([]);
});

it.each([
  ["with an image link in code", `\`![one.png](app://1)\` ${"Shop notes. ".repeat(22_000)}`],
  ["without images", "Shop notes. ".repeat(900)],
])("keeps long text %s once when its file fails, even after a retry", async (_case, text) => {
  const fake = fakeOwner();
  owner = fake as never;
  act(() => root.unmount());
  root = createRoot(container);
  act(() => root.render(createElement(Harness)));
  const field = document.createElement("textarea");
  container.append(field);
  const write = Promise.withResolvers<string>();
  vi.mocked(invoke).mockImplementation(() => write.promise);
  await act(async () => {
    api.onPaste({
      target: field,
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) => (type === "text/plain" ? text : ""),
      },
      preventDefault: vi.fn(),
    } as never);
    fake.launching = true;
    write.resolve("/tmp/Pasted text.txt");
    await vi.waitFor(() =>
      expect(onError).toHaveBeenLastCalledWith({
        title: expect.stringMatching(/The provider changed.*stays in the message\./),
      }),
    );
  });
  const kept = field.value;
  expect(kept).toBe(text);
  fake.launching = false;
  await act(() => fake.retry());
  expect(field.value).toBe(kept);
  expect(fake.draft().attachments).toEqual([]);
});

it("keeps long text in the prompt when saving its file fails", async () => {
  vi.mocked(invoke).mockRejectedValue(new Error("Disk full"));
  const field = document.createElement("textarea");
  container.append(field);
  field.value = "See ";
  field.setSelectionRange(4, 4);
  const text = "Shop notes. ".repeat(900);
  await act(async () => {
    api.onPaste({
      target: field,
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) => (type === "text/plain" ? text : ""),
      },
      preventDefault: vi.fn(),
    } as never);
    await vi.waitFor(() => expect(field.value).toBe(`See ${text}`));
  });
  expect(onError).toHaveBeenLastCalledWith({
    title: expect.stringContaining("so it stays in the message."),
    message: expect.stringContaining("Disk full"),
  });
});

it("stops a paste that is too long and keeps the prompt", async () => {
  supported = false;
  act(() => root.render(createElement(Harness)));
  const field = document.createElement("textarea");
  container.append(field);
  field.value = "See end";
  field.setSelectionRange(4, 7);
  for (const start of ["", "![one.png](app://1) "]) {
    const preventDefault = vi.fn();
    await act(async () => {
      api.onPaste({
        target: field,
        clipboardData: {
          files: [],
          items: [],
          getData: (type: string) => (type === "text/plain" ? start + "x".repeat(1_000_001) : ""),
        },
        preventDefault,
      } as never);
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(field.value).toBe("See end");
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 7]);
    expect(onError).toHaveBeenLastCalledWith({
      title: expect.stringContaining("files can't be attached here"),
    });
  }
});

it("attaches a copied file instead of leaving its URI in the prompt", async () => {
  clipboardPaths = ["/tmp/image.png"];
  const preventDefault = vi.fn();
  await act(async () => {
    api.onPaste({
      clipboardData: {
        files: [],
        getData: () => "file:///tmp/image.png",
      },
      preventDefault,
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  // The chip stands in for the URI, so the prompt is not given both.
  expect(preventDefault).toHaveBeenCalled();
  expect(api.files[0]).toMatchObject({ path: "/tmp/image.png" });
});

it("takes a file URI back out when the webview inserted it and the file attached", async () => {
  let release: (() => void) | undefined;
  const impl = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "clipboard_file_paths") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return ["/tmp/image.png"];
    }
    return impl(cmd, args);
  });
  const field = document.createElement("textarea");
  document.body.append(field);
  field.value = "keep";
  field.setSelectionRange(4, 4);
  const preventDefault = vi.fn();
  await act(async () => {
    api.onPaste({
      target: field,
      clipboardData: {
        files: [],
        getData: () => "file:///tmp/image.png",
      },
      preventDefault,
    } as never);
    field.setRangeText("file:///tmp/image.png", 4, 4, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(field.value).toBe("keepfile:///tmp/image.png");

  await act(async () => {
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

  expect(preventDefault).toHaveBeenCalled();
  expect(api.files[0]).toMatchObject({ path: "/tmp/image.png" });
  expect(field.value).toBe("keep");
  field.remove();
});

it("captures a screenshot pasted while a collection is still running", async () => {
  let release: (() => void) | undefined;
  let clipboardImage = new Uint8Array([137, 80, 78, 71]).buffer;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "inspect_paths") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return (args as { paths: string[] }).paths.map((path) => ({
        path,
        name: path.split("/").pop(),
        size: 4,
        isDir: false,
      }));
    }
    if (cmd === "clipboard_file_paths") return [];
    if (cmd === "clipboard_image") return clipboardImage;
    if (cmd === "write_attachment") return "/tmp/pasted.png";
    if (cmd === "read_file_base64") return "dGVzdA==";
    return [];
  });

  let pending: Promise<void>;
  act(() => {
    pending = api.chooseFiles();
  });
  const preventDefault = vi.fn();
  await act(async () => {
    api.onPaste({
      clipboardData: { files: [], getData: () => "" },
      preventDefault,
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  // Nothing was inserted, and the clipboard was captured before it changed.
  expect(preventDefault).toHaveBeenCalled();
  expect(api.files).toHaveLength(0);
  expect(invoke).toHaveBeenCalledWith("clipboard_image");

  clipboardImage = new Uint8Array([1, 2, 3, 4]).buffer;

  await act(async () => {
    release?.();
    await pending!;
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

  expect(api.files.map((file) => file.name)).toContain("clipboard-image.png");
  expect(invoke).toHaveBeenCalledWith("write_attachment", {
    name: "clipboard-image.png",
    data: "iVBORw==",
  });
});
it("leaves a file URI to the webview while a collection is running", async () => {
  let release: (() => void) | undefined;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "inspect_paths") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return (args as { paths: string[] }).paths.map((path) => ({
        path,
        name: path.split("/").pop(),
        size: 4,
        isDir: false,
      }));
    }
    if (cmd === "write_attachment") return "/tmp/image.png";
    return [];
  });

  let pending: Promise<void>;
  act(() => {
    pending = api.chooseFiles();
  });
  const preventDefault = vi.fn();
  await act(async () => {
    api.onPaste({
      clipboardData: { files: [], getData: () => "file:///tmp/image.png" },
      preventDefault,
    } as never);
  });

  // A withheld paste would have nowhere to go while the collection runs, so
  // the webview is left to insert it rather than dropping it.
  expect(preventDefault).not.toHaveBeenCalled();

  await act(async () => {
    release?.();
    await pending;
  });
});

it("leaves a whitespace-only paste to the webview", async () => {
  const preventDefault = vi.fn();
  await act(async () => {
    api.onPaste({
      clipboardData: { files: [], getData: () => "   " },
      preventDefault,
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  // A space is text a person meant to paste, so it costs no clipboard read.
  expect(preventDefault).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it("accepts a native drop and suppresses its duplicate DOM drop", async () => {
  await act(async () => {
    nativeEvent({ payload: { type: "enter", paths: ["/tmp/image.png"] } });
  });
  expect(dropBadge()).toBe("Attach 1 file");
  expect(frame.dataset.dropIndicator).toBe("inside");
  await act(async () => {
    nativeEvent({ payload: { type: "drop", paths: ["/tmp/image.png"] } });
  });
  expect(dropBadge()).toBeNull();
  expect(frame.dataset.dropIndicator).toBeUndefined();
  expect(api.files).toHaveLength(1);
  await act(async () => {
    api.onDrop({
      preventDefault: vi.fn(),
      dataTransfer: {
        files: [new File(["test"], "image.png", { type: "image/png" })],
      },
    } as never);
  });
  expect(api.files).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalledWith("write_attachment", expect.anything());
});

it("attaches a screenshot and preserves the draft on cancellation or failure", async () => {
  await act(async () => {
    await api.takeScreenshot();
  });
  expect(api.files[0].path).toBe("/tmp/Screenshot.png");
  vi.mocked(invoke).mockResolvedValueOnce(null);
  await act(async () => {
    await api.takeScreenshot();
  });
  expect(api.files).toHaveLength(1);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("Capture failed"));
  await act(async () => {
    await api.takeScreenshot();
  });
  expect(api.files).toHaveLength(1);
  expect(onError).toHaveBeenLastCalledWith({
    title: "Could not read attachments.",
    message: "Capture failed",
  });
  expect(api.loading).toBe(false);
});

it("reports a screen-recording block as a recoverable notice and keeps the draft", async () => {
  await act(async () => {
    await api.takeScreenshot();
  });
  const kept = api.files;
  vi.mocked(invoke).mockRejectedValueOnce("screen-recording-permission-required");
  await act(async () => {
    await api.takeScreenshot();
  });
  expect(api.files).toEqual(kept);
  expect(onError).toHaveBeenLastCalledWith({
    title: "Screenshots need Screen Recording access. Review access to set it up, then try again.",
    recovery: "screen-recording",
  });
});

it("retains attachments when switching to an unsupported provider", async () => {
  await act(async () => {
    await api.chooseFiles();
  });
  supported = false;
  act(() => root.render(createElement(Harness)));
  await act(async () => {
    await api.chooseFiles();
  });
  expect(pickFiles).toHaveBeenCalledTimes(1);
  expect(api.files).toHaveLength(1);
});

it("discards a pending file selection if attachments become unsupported", async () => {
  let release!: (paths: string[]) => void;
  vi.mocked(pickFiles).mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  let pending!: Promise<void>;
  act(() => {
    pending = api.chooseFiles();
  });
  supported = false;
  act(() => root.render(createElement(Harness)));
  await act(async () => {
    release(["/tmp/image.png"]);
    await pending;
  });
  expect(api.files).toEqual([]);
  expect(api.loading).toBe(false);
});

it("shows a recoverable error when persisting a pasted image fails", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("Disk full"));
  await act(async () => {
    api.onPaste({
      clipboardData: {
        files: [new File(["test"], "pasted.png", { type: "image/png" })],
      },
      preventDefault: vi.fn(),
    } as never);
    await vi.waitFor(() => {
      expect(onError).toHaveBeenLastCalledWith({
        title: "Could not read attachments.",
        message: "Could not attach pasted.png: Disk full. Paste or attach the file again.",
      });
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
    });
  });
  expect(api.files).toEqual([]);
  expect(onError).toHaveBeenLastCalledWith({
    title: "Could not read attachments.",
    message: "Could not attach pasted.png: Disk full. Paste or attach the file again.",
  });
  expect(api.loading).toBe(false);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
});

it("releases discarded screenshots without releasing the remaining draft", async () => {
  await act(async () => {
    await api.takeScreenshot();
  });
  const id = api.files[0].id;
  act(() => api.remove(id));
  expect(invoke).toHaveBeenCalledWith("quick_composer_release_capture", {
    paths: ["/tmp/Screenshot.png"],
  });
  expect(api.files).toHaveLength(0);
});

it("releases a capture when image inspection fails", async () => {
  const impl = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "inspect_paths") throw new Error("Cannot decode capture");
    if (command === "quick_composer_release_capture") return undefined;
    return impl(command, args);
  });
  await act(async () => {
    await api.takeScreenshot();
  });
  expect(api.files).toHaveLength(0);
  expect(invoke).toHaveBeenCalledWith("quick_composer_release_capture", {
    paths: ["/tmp/Screenshot.png"],
  });
});

const fileItems = (count: number) =>
  Array.from({ length: count }, () => ({ kind: "file", type: "image/png" }));
const dragOver = (count: number) =>
  api.onDragOver({
    preventDefault: vi.fn(),
    clientX: 10,
    clientY: 10,
    dataTransfer: { types: ["Files"], items: fileItems(count), files: [], dropEffect: "none" },
  } as never);

it("counts DOM files in the badge and clears it on leave, Escape, blur and unmount", () => {
  act(() => dragOver(2));
  expect(dropBadge()).toBe("Attach 2 files");
  expect(frame.dataset.dropIndicator).toBe("inside");
  expect(document.querySelectorAll(".pointer-drop-hint")).toHaveLength(1);
  act(() => api.onDragLeave({ relatedTarget: null, currentTarget: frame } as never));
  expect(dropBadge()).toBeNull();

  act(() => dragOver(1));
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(dropBadge()).toBeNull();

  act(() => dragOver(1));
  act(() => window.dispatchEvent(new Event("blur")));
  expect(dropBadge()).toBeNull();
  expect(frame.dataset.dropIndicator).toBeUndefined();

  act(() => dragOver(1));
  act(() => root.unmount());
  expect(dropBadge()).toBeNull();
  root = createRoot(container);
});

it("names the provider limit and refuses the drop effect", () => {
  supported = false;
  act(() => root.render(createElement(Harness)));
  const event = {
    preventDefault: vi.fn(),
    clientX: 10,
    clientY: 10,
    dataTransfer: { types: ["Files"], items: fileItems(1), files: [], dropEffect: "copy" },
  };
  act(() => api.onDragOver(event as never));
  expect(dropBadge()).toBe("This provider does not support attachments");
  expect(frame.dataset.dropIndicator).toBe("blocked");
  expect(event.dataTransfer.dropEffect).toBe("none");
});
