// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENTS, MAX_EMBED_BYTES } from "../model/attachments";
import { withChatCitations } from "../model/chatCitation";
import { Composer } from "./Composer";
import { openErrorDetails } from "./errorDetails.fixture";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async () => () => undefined,
  }),
}));

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let container: HTMLDivElement;
let root: Root;
let submit: ReturnType<typeof vi.fn>;
/** What a file manager would have put on the native clipboard. */
let clipboardPaths: string[];
/** Directories are reported by inspect_paths but cannot be attached. */
let clipboardPathsAreDirs: boolean;

type Props = Record<string, unknown>;

function draw(props: Props) {
  act(() => {
    root.render(
      createElement(Composer, {
        focused: false,
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        hideTopBar: true,
        onFocus: vi.fn(),
        onCwdChange: vi.fn(),
        onModelChange: vi.fn(),
        onRuntimeModeChange: vi.fn(),
        onSubmit: submit,
        ...props,
      }),
    );
  });
}

function render(text = "") {
  draw({ initialDraft: text });
  return container.querySelector("textarea")!;
}

/** Re-render the same composer, so prop-driven drafts can change under it. */
function rerender(props: Props) {
  draw(props);
}

/** A paste the webview reports as text only, the way it does for copies. */
function paste(target: HTMLTextAreaElement, text = "") {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => (type === "text/plain" ? text : ""),
      files: [],
      items: [],
    },
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** Wait for the async clipboard read and the attachments it adds. */
function chipCount() {
  return container.querySelectorAll("[data-attachment-chip]").length;
}

function detail() {
  return openErrorDetails(container);
}

function alert() {
  return container.querySelector('[role="alert"]')?.textContent ?? null;
}

/**
 * Wait for an outcome rather than a fixed delay: reading a clipboard image
 * crosses an IPC hop and a FileReader, so the chain needs real macrotasks to
 * finish. `vi.waitFor` cannot be used here because polling inside `act` starves
 * the FileReader timer.
 */
async function settleUntil(check: () => boolean, what: string) {
  for (let waited = 0; waited < 2000; waited += 10) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    if (check()) return;
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

/** A paste that is expected to attach nothing still needs its chain flushed. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

async function waitForAttachments(count: number) {
  await settleUntil(() => chipCount() === count, `${count} attachment chip(s)`);
}

async function waitForAlert() {
  await settleUntil(() => alert() !== null, "an attachment error");
}

async function send() {
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Send"], button[aria-label="Queue message"]',
      )!
      .click(),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  submit = vi.fn();
  clipboardPaths = [];
  clipboardPathsAreDirs = false;
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: { paths?: string[] }) => {
    if (command === "clipboard_file_paths") return clipboardPaths;
    if (command === "write_attachment") return "/attachments/image.png";
    if (command === "clipboard_image") return PNG_BYTES.buffer;
    if (command === "inspect_paths")
      return (args?.paths ?? []).map((path) => ({
        path,
        name: path.split("/").pop() ?? path,
        size: 4096,
        isDir: clipboardPathsAreDirs,
      }));
    return [];
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows failed audio paste writes, cancels a waiting Send, and retains text for retry", async () => {
  const field = render("keep this draft");
  let fail!: (error: Error) => void;
  invoke.mockImplementation((command: string) => {
    if (command === "write_attachment")
      return new Promise((_resolve, reject) => {
        fail = reject;
      });
    return Promise.resolve([]);
  });
  const pasteFile = () => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: () => "",
        files: [new File(["audio"], "recording.wav", { type: "audio/wav" })],
        items: [],
      },
    });
    act(() => field.dispatchEvent(event));
  };
  pasteFile();
  await settleUntil(() => Boolean(fail), "audio write");
  await send();
  await act(async () => fail(new Error("disk full")));
  await waitForAlert();
  expect(detail()).toContain("recording.wav");
  expect(detail()).toContain("disk full");
  expect(field.value).toBe("keep this draft");
  expect(submit).not.toHaveBeenCalled();
  invoke.mockResolvedValue("/tmp/recording.wav");
  pasteFile();
  await waitForAttachments(1);
  await send();
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0][1]).toMatchObject([
    { name: "recording.wav", path: "/tmp/recording.wav" },
  ]);
});

it("attaches an image the paste event reports as neither file nor text", async () => {
  const event = paste(render());
  await waitForAttachments(1);
  await send();

  expect(event.defaultPrevented).toBe(true);
  expect(invoke).toHaveBeenCalledWith("clipboard_image");
  expect(submit.mock.calls[0][1]).toEqual([
    expect.objectContaining({
      name: "clipboard-image.png",
      mimeType: "image/png",
      kind: "image",
    }),
  ]);
});

it("attaches a file copied in a file manager instead of inserting its URI", async () => {
  clipboardPaths = ["/home/dev/report.pdf"];
  const event = paste(render(), "file:///home/dev/report.pdf");
  await waitForAttachments(1);
  await send();

  // A file copy is not a screenshot, so the image read is never reached.
  expect(invoke).not.toHaveBeenCalledWith("clipboard_image");
  // The chip replaces the URI, so the draft must not also carry it.
  expect(event.defaultPrevented).toBe(true);
  expect(submit.mock.calls[0][1]).toEqual([
    expect.objectContaining({
      name: "report.pdf",
      path: "/home/dev/report.pdf",
      mimeType: "application/pdf",
    }),
  ]);
});

it("takes a file URI back out when the webview inserted it and the file attached", async () => {
  let release: (() => void) | undefined;
  invoke.mockImplementation(async (command: string, args?: { paths?: string[] }) => {
    if (command === "clipboard_file_paths") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return ["/home/dev/report.pdf"];
    }
    if (command === "inspect_paths")
      return (args?.paths ?? []).map((path) => ({
        path,
        name: path.split("/").pop() ?? path,
        size: 4096,
        isDir: false,
      }));
    return [];
  });
  const field = render("keep");
  field.setSelectionRange(4, 4);
  const event = paste(field, "file:///home/dev/report.pdf");
  // WebKit inserts the URI after the handler has already called preventDefault.
  act(() => {
    field.setRangeText("file:///home/dev/report.pdf", 4, 4, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(field.value).toBe("keepfile:///home/dev/report.pdf");

  release?.();
  await waitForAttachments(1);

  expect(event.defaultPrevented).toBe(true);
  // The URI is gone; the file is referenced by its token instead.
  expect(field.value).toBe("keep [File 1 · report.pdf · 4 KB] ");
});

it("sends a screenshot that is still being read when the turn is sent", async () => {
  let release: (() => void) | undefined;
  invoke.mockImplementation(async (command: string) => {
    if (command === "clipboard_file_paths") return [];
    if (command === "write_attachment") return "/attachments/image.png";
    if (command === "clipboard_image") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return PNG_BYTES.buffer;
    }
    return [];
  });
  paste(render("look"));
  await send();
  // The read is still out, so the turn has not gone without the image.
  expect(submit).not.toHaveBeenCalled();
  const pendingSend = container.querySelector<HTMLButtonElement>(
    '.composer-send-controls button[data-button-loading="true"]',
  )!;
  expect(pendingSend).not.toBeNull();
  expect(pendingSend.getAttribute("aria-busy")).toBe("true");
  act(() => pendingSend.click());
  expect(submit).not.toHaveBeenCalled();

  release?.();
  await settleUntil(() => submit.mock.calls.length === 1, "the turn to include the screenshot");

  expect(submit.mock.calls[0][0]).toBe("look [Image 1 · 8 B]");
  expect(submit.mock.calls[0][1]).toEqual([
    expect.objectContaining({ name: "clipboard-image.png", kind: "image" }),
  ]);
  // The chip went with the turn, not onto the cleared composer.
  expect(chipCount()).toBe(0);
  expect(container.querySelector('.composer-send-controls [aria-busy="true"]')).toBeNull();
});

it("shows attachment waiting on Queue without blocking Stop or sending twice", async () => {
  let release!: () => void;
  invoke.mockImplementation(async (command: string) => {
    if (command === "clipboard_file_paths") return [];
    if (command === "write_attachment") return "/attachments/image.png";
    if (command === "clipboard_image") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return PNG_BYTES.buffer;
    }
    return [];
  });
  draw({ initialDraft: "queue with image", busy: true, onStop: vi.fn() });
  paste(container.querySelector("textarea")!);
  await settleUntil(() => Boolean(release), "clipboard read");
  const queue = container.querySelector<HTMLButtonElement>('[data-usage-guide="queue-button"]')!;
  const stop = container.querySelector<HTMLButtonElement>('[data-usage-guide="stop-button"]')!;
  await act(async () => queue.click());
  expect(queue.getAttribute("data-button-loading")).toBe("true");
  expect(stop.getAttribute("aria-disabled")).not.toBe("true");
  act(() => queue.click());
  expect(submit).not.toHaveBeenCalled();
  release();
  await settleUntil(() => submit.mock.calls.length === 1, "queued image delivery");
  expect(submit.mock.calls[0][2]).toEqual(expect.objectContaining({ followUpBehavior: "queue" }));
  expect(container.querySelector('.composer-send-controls [aria-busy="true"]')).toBeNull();
});

it.each(["button", "keyboard", "parent"])(
  "retires a pending Send on %s Stop while keeping the draft and late image",
  async (route) => {
    let release!: () => void;
    invoke.mockImplementation(async (command: string) => {
      if (command === "clipboard_file_paths") return [];
      if (command === "write_attachment") return "/attachments/image.png";
      if (command === "clipboard_image") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return PNG_BYTES.buffer;
      }
      return [];
    });
    const onStop = vi.fn(() => draw({ busy: false, onStop }));
    draw({ initialDraft: "keep for review", busy: true, onStop });
    const field = container.querySelector("textarea")!;
    paste(field);
    await settleUntil(() => Boolean(release), "clipboard read");
    await send();
    expect(submit).not.toHaveBeenCalled();
    act(() => {
      if (route === "button")
        container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click();
      else if (route === "keyboard")
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      else draw({ busy: false, onStop });
    });
    expect(container.querySelector('.composer-send-controls [aria-busy="true"]')).toBeNull();
    release();
    await waitForAttachments(1);
    expect(submit).not.toHaveBeenCalled();
    expect(field.value).toBe("keep for review [Image 1 · clipboard-image.png · 8 B] ");
    await send();
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][1]).toHaveLength(1);
  },
);

it("allows an explicit retry after Stop while the original attachment read is still pending", async () => {
  let release!: () => void;
  invoke.mockImplementation(async (command: string) => {
    if (command === "clipboard_file_paths") return [];
    if (command === "write_attachment") return "/attachments/image.png";
    if (command === "clipboard_image") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return PNG_BYTES.buffer;
    }
    return [];
  });
  const onStop = vi.fn(() => draw({ busy: false, onStop }));
  draw({ initialDraft: "retry explicitly", busy: true, onStop });
  paste(container.querySelector("textarea")!);
  await settleUntil(() => Boolean(release), "clipboard read");
  await send();
  act(() =>
    container.querySelector<HTMLButtonElement>('[data-usage-guide="stop-button"]')!.click(),
  );
  await send();
  const pending = container.querySelector<HTMLButtonElement>(
    '.composer-send-controls [aria-busy="true"]',
  )!;
  expect(pending).not.toBeNull();
  act(() => pending.click());
  release();
  await settleUntil(() => submit.mock.calls.length === 1, "explicit retry with its image");
  expect(submit.mock.calls[0][0]).toBe("retry explicitly [Image 1 · 8 B]");
  expect(submit.mock.calls[0][1]).toHaveLength(1);
  expect(container.querySelector('.composer-send-controls [aria-busy="true"]')).toBeNull();
});

it("does not attach a file that finishes reading after the draft was reset", async () => {
  let release: (() => void) | undefined;
  invoke.mockImplementation(async (command: string, args?: { paths?: string[] }) => {
    if (command === "clipboard_file_paths") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return ["/home/dev/report.pdf"];
    }
    if (command === "inspect_paths")
      return (args?.paths ?? []).map((path) => ({
        path,
        name: path.split("/").pop() ?? path,
        size: 4096,
        isDir: false,
      }));
    return [];
  });
  paste(render("keep"), "file:///home/dev/report.pdf");
  rerender({ initialDraft: "", draftResetToken: 1 });
  release?.();
  await settle();

  expect(chipCount()).toBe(0);
  expect(container.querySelector("textarea")!.value).toBe("");
});

it("stays quiet when an empty paste has nothing to attach", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "clipboard_file_paths") return [];
    if (command === "write_attachment") return "/attachments/image.png";
    if (command === "clipboard_image") throw "The clipboard does not contain an image.";
    return [];
  });
  const event = paste(render());
  await settle();

  expect(event.defaultPrevented).toBe(true);
  expect(alert()).toBeNull();
  expect(chipCount()).toBe(0);
  expect(invoke).toHaveBeenCalledWith("clipboard_image");
});

it("keeps a file URI as draft text when the native read finds no copied path", async () => {
  clipboardPaths = [];
  const field = render("");
  const event = paste(field, "file:///home/dev/report.pdf");
  await settleUntil(
    () => field.value === "file:///home/dev/report.pdf",
    "the URI back in the draft",
  );

  // Nothing attachable, so the text the webview was denied is restored.
  expect(event.defaultPrevented).toBe(true);
  expect(chipCount()).toBe(0);
  expect(alert()).toBeNull();
});

it("does not put a withheld URI into a draft that was reset while the read ran", async () => {
  clipboardPaths = [];
  let release: (() => void) | undefined;
  invoke.mockImplementation(async (command: string) => {
    if (command === "clipboard_file_paths")
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return [];
  });

  const field = render("");
  const event = paste(field, "file:///home/dev/report.pdf");
  // The draft is reset while the clipboard read is still out.
  rerender({ initialDraft: "", draftResetToken: 1 });
  expect(field.value).toBe("");

  release?.();
  await settleUntil(() => invoke.mock.calls.length > 0, "the clipboard read to come back");
  await settle();

  // The URI belonged to a draft that no longer exists, so it is not put back.
  expect(event.defaultPrevented).toBe(true);
  expect(field.value).toBe("");
  expect(alert()).toBeNull();
});

it("leaves a whitespace-only paste to the webview", async () => {
  const event = paste(render(), "   ");
  await settle();

  // A space or a newline is text a person meant to paste, not a lost paste.
  expect(event.defaultPrevented).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
});

it("attaches a copied file even when the webview sees no text at all", async () => {
  clipboardPaths = ["/home/dev/notes.md"];
  paste(render());
  await waitForAttachments(1);
  await send();

  expect(submit.mock.calls[0][1]).toEqual([
    expect.objectContaining({ name: "notes.md", path: "/home/dev/notes.md" }),
  ]);
});

it("attaches a copied folder so its path reaches the agent", async () => {
  clipboardPaths = ["/home/dev/reports"];
  clipboardPathsAreDirs = true;
  paste(render(), "file:///home/dev/reports");
  await waitForAttachments(1);
  await send();

  expect(submit.mock.calls[0][1]).toEqual([
    expect.objectContaining({
      name: "reports",
      path: "/home/dev/reports",
      mimeType: "inode/directory",
    }),
  ]);
});

it("reports a copy that holds nothing attachable", async () => {
  clipboardPaths = ["/home/dev/.DS_Store"];
  paste(render(), "file:///home/dev/.DS_Store");
  await waitForAlert();

  expect(detail()).toBe("Nothing to attach. The file may have been moved, renamed, or deleted.");
});

it("attaches what fits and says how many copies it left out", async () => {
  clipboardPaths = Array.from(
    { length: MAX_ATTACHMENTS + 3 },
    (_, index) => `/home/dev/file-${index}.txt`,
  );
  paste(render(), "file:///home/dev/file-0.txt");
  await waitForAlert();

  expect(alert()).toBe(
    `Attached ${MAX_ATTACHMENTS} of ${MAX_ATTACHMENTS + 3} copied files. A turn carries up to ${MAX_ATTACHMENTS}.`,
  );
  await send();
  expect(submit.mock.calls[0][1]).toHaveLength(MAX_ATTACHMENTS);
});

it("fills the turn from later paths when an early one cannot be attached", async () => {
  clipboardPaths = [
    "/home/dev/.DS_Store",
    ...Array.from({ length: MAX_ATTACHMENTS }, (_, index) => `/home/dev/file-${index}.txt`),
  ];
  paste(render(), "file:///home/dev/.DS_Store");
  await waitForAttachments(MAX_ATTACHMENTS);
  await send();

  // The .DS_Store is skipped, so the quota is filled from the paths behind it
  // rather than leaving a slot empty.
  expect(alert()).toBeNull();
  const attached = submit.mock.calls[0][1] as { name: string }[];
  expect(attached).toHaveLength(MAX_ATTACHMENTS);
  expect(attached.map((file) => file.name)).not.toContain(".DS_Store");
  expect(attached.at(-1)!.name).toBe(`file-${MAX_ATTACHMENTS - 1}.txt`);
});

it("leaves a text paste to the webview without reading the native clipboard", async () => {
  const event = paste(render(), "pasted words");
  await settle();

  expect(event.defaultPrevented).toBe(false);
  // A real text paste must not cost a clipboard read at all.
  expect(invoke).not.toHaveBeenCalled();
  expect(alert()).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it("reports a clipboard it could not read instead of trying the image", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "clipboard_file_paths") throw "The clipboard could not be read on this system.";
    return [];
  });
  const field = render("keep draft");
  vi.useFakeTimers();
  try {
    const event = paste(field, "file:///home/dev/report.pdf");
    await act(async () => vi.advanceTimersByTimeAsync(100));
    const warning = () => container.querySelector('[data-notice-kind="warning"]');
    expect(warning()?.textContent).toContain("The clipboard could not be read on this system.");
    expect(event.defaultPrevented).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(warning()).toBeNull();
    expect(field.value).toBe("keep draft");
  } finally {
    vi.useRealTimers();
  }
  // A failed read must not be mistaken for an empty clipboard.
  expect(invoke).not.toHaveBeenCalledWith("clipboard_image");
});

it("pastes valid files beside an oversized one and names the file left out", async () => {
  const field = render("keep this draft");
  const huge = new File(["x"], "backup.zip", { type: "application/zip" });
  Object.defineProperty(huge, "size", { value: MAX_EMBED_BYTES + 1 });
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: () => "",
      files: [huge, new File(["notes"], "notes.txt", { type: "text/plain" })],
      items: [],
    },
  });
  act(() => {
    field.dispatchEvent(event);
  });
  await waitForAttachments(1);

  expect(alert()).toBe("backup.zip is larger than 20 MB and was not attached.");
  expect(field.value).toContain("keep this draft");
  expect(invoke).not.toHaveBeenCalledWith(
    "write_attachment",
    expect.objectContaining({ name: "backup.zip" }),
  );
  // The valid sibling and the draft still send.
  await send();
  expect(submit.mock.calls[0][1]).toMatchObject([{ name: "notes.txt" }]);
});

it("explains an all-oversized paste instead of attaching nothing silently", async () => {
  const field = render();
  const huge = new File(["x"], "backup.zip", { type: "application/zip" });
  Object.defineProperty(huge, "size", { value: MAX_EMBED_BYTES + 1 });
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { getData: () => "", files: [huge], items: [] },
  });
  act(() => {
    field.dispatchEvent(event);
  });
  await waitForAlert();

  expect(alert()).toBe("backup.zip is larger than 20 MB and was not attached.");
  expect(chipCount()).toBe(0);
});

it("reserves the final slot across overlapping pastes before reading or writing more blobs", async () => {
  const field = render("keep draft");
  clipboardPaths = Array.from({ length: MAX_ATTACHMENTS - 1 }, (_, i) => `/repo/seed-${i}.txt`);
  paste(field);
  await waitForAttachments(MAX_ATTACHMENTS - 1);
  const pasteBlobs = (prefix: string) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: () => "",
        items: [],
        files: [1, 2].map((i) => new File(["ok"], prefix + i + ".txt")),
      },
    });
    field.dispatchEvent(event);
  };
  act(() => {
    pasteBlobs("first");
    pasteBlobs("second");
  });
  await waitForAttachments(MAX_ATTACHMENTS);
  await settle();
  act(() => pasteBlobs("full"));
  await waitForAlert();
  await settle();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "write_attachment")).toHaveLength(1);
  expect(alert()).toContain("0 of 2");
});

describe("pasted text with images", () => {
  const png = (name: string) => new File([PNG_BYTES], name, { type: "image/png" });
  const links = (gap: string) =>
    `1. ![one.png](app://clipboard/image/a)${gap}2. ![two.png](app://clipboard/image/b)`;

  function pasteRich(
    target: HTMLTextAreaElement,
    plain: string,
    { html = "", files = [] as File[] } = {},
  ) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: (type: string) =>
          type === "text/plain" ? plain : type === "text/html" ? html : "",
        files,
        items: [],
      },
    });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  }

  async function undo(field: HTMLTextAreaElement, shiftKey = false) {
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          ctrlKey: true,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }

  beforeEach(() => {
    const original = invoke.getMockImplementation()!;
    let saved = 0;
    invoke.mockImplementation(async (command: string, args?: never) =>
      command === "write_attachment" ? `/attachments/${++saved}` : original(command, args),
    );
  });

  // One line over 16,000 characters is the length that moves a draft to the native field.
  it.each([
    ["many lines", "\nShop notes.\n".repeat(900)],
    ["one very long line", " Shop notes.".repeat(1_500)],
  ])("stays in the box and names every missing image: %s", async (_name, gap) => {
    const field = render("Before  after");
    field.setSelectionRange(7, 7);
    const event = pasteRich(field, links(gap));
    await settle();
    expect(event.defaultPrevented).toBe(true);
    const marked = `Before 1. [Image not attached: one.png]${gap}2. [Image not attached: two.png] after`;
    expect(field.value).toBe(marked);
    expect(chipCount()).toBe(0);
    expect(alert()).toBe(
      "These images were not attached: one.png, two.png. Their places are marked in the text.",
    );
    await undo(field);
    expect(field.value).toBe("Before  after");
    await undo(field, true);
    expect(field.value).toBe(marked);
    await send();
    expect(submit.mock.calls[0][0]).toBe(marked.trim());
  });

  it("puts images in their places, sends them in order, and undoes text and files together", async () => {
    const field = render();
    const html =
      '<p>First <img alt="one" src="data:image/png;base64,iVBORw0KGgo="> then ' +
      '<img alt="two" src="data:image/gif;base64,R0lGODlh"> end</p>';
    pasteRich(field, "First then end", { html });
    const marked = field.value;
    expect(marked).toContain("[Image not attached: one]");
    await waitForAttachments(2);
    const placed = field.value;
    expect(placed).toMatch(/^First \[Image.1[^\]]*\] then \[Image.2[^\]]*\] end$/);
    expect(alert()).toBeNull();
    await undo(field);
    expect(field.value).toBe(marked);
    expect(chipCount()).toBe(0);
    await undo(field);
    expect(field.value).toBe("");
    await undo(field, true);
    await undo(field, true);
    expect(field.value).toBe(placed);
    expect(chipCount()).toBe(2);
    await send();
    expect(submit.mock.calls[0][1]).toMatchObject([
      { name: "one.png", path: "/attachments/1", data: expect.any(String) },
      { name: "two.gif", path: "/attachments/2", data: expect.any(String) },
    ]);
  });

  it("stops a waiting Send when an image fails, and keeps its marker", async () => {
    const original = invoke.getMockImplementation()!;
    let fail!: (error: Error) => void;
    invoke.mockImplementation((command: string, args?: never) =>
      command === "write_attachment"
        ? new Promise((_resolve, reject) => {
            fail = reject;
          })
        : original(command, args),
    );
    const field = render();
    pasteRich(field, "See ![one.png](app://1) now", { files: [png("one.png")] });
    await settleUntil(() => Boolean(fail), "image write");
    await send();
    await act(async () => fail(new Error("disk full")));
    await waitForAlert();
    expect(submit).not.toHaveBeenCalled();
    expect(field.value).toBe("See [Image not attached: one.png] now");
    expect(alert()).toContain("one.png");
    expect(alert()).toContain("disk full");
    // The failure belongs to the same draft, so the paste can still be undone.
    await undo(field);
    expect(field.value).toBe("");
  });

  it("removes a file whose token was pasted over and brings it back on undo", async () => {
    clipboardPaths = ["/shop/first.txt", "/shop/second.txt"];
    const field = render();
    paste(field);
    await waitForAttachments(2);
    const before = field.value;
    field.setSelectionRange(0, before.indexOf("]") + 1);
    pasteRich(field, "![gone.png](app://1)");
    await settle();
    expect(chipCount()).toBe(1);
    expect(field.value).toContain("[Image not attached: gone.png]");
    expect(field.value).toContain("second.txt");
    expect(field.value).not.toContain("first.txt");
    await undo(field);
    expect(field.value).toBe(before);
    expect(chipCount()).toBe(2);
  });

  it("drops a comment whose chip was pasted over and brings it back on undo", async () => {
    const field = render(
      withChatCitations("See [quote1] now", [
        {
          version: 1,
          id: "f1",
          text: "checkout()",
          comment: "Cover the timeout",
          file: { path: "src/shop.ts", line: 4, kind: "add" },
        },
      ]),
    );
    expect(container.textContent).toContain("Cover the timeout");
    field.setSelectionRange(4, "See [quote1]".length);
    pasteRich(field, "![gone.png](app://1)");
    await settle();
    expect(container.textContent).not.toContain("Cover the timeout");
    await undo(field);
    expect(field.value).toBe("See [quote1] now");
    expect(container.textContent).toContain("Cover the timeout");
  });

  it("keeps text with images in the message, however long, and attaches its image", async () => {
    const field = render();
    const prose = " Shop notes.".repeat(22_000);
    pasteRich(field, links(prose), { files: [png("two.png")] });
    await waitForAttachments(1);
    expect(alert()).toBe(
      "These images were not attached: one.png. Their places are marked in the text.",
    );
    expect(field.value).toContain(`[Image not attached: one.png]${prose}`);
    expect(field.value).not.toContain("[Text not attached");
    await send();
    expect(submit.mock.calls[0][1]).toMatchObject([{ name: "two.png" }]);
  });

  it("leaves a shell composer's paste alone and still saves long plain text as a file", async () => {
    draw({ shell: true });
    const shell = container.querySelector("textarea")!;
    expect(pasteRich(shell, links(" ")).defaultPrevented).toBe(false);
    act(() => root.unmount());
    root = createRoot(container);
    pasteRich(render(), "Shop notes. ".repeat(900));
    await waitForAttachments(1);
    await send();
    expect(submit.mock.calls[0][1]).toMatchObject([{ name: "Pasted text.txt" }]);
  });

  it("keeps a long paste that is still saved when another paste fails while Send waits", async () => {
    const original = invoke.getMockImplementation()!;
    const text = Promise.withResolvers<string>();
    const image = Promise.withResolvers<string>();
    const started = new Set<string>();
    invoke.mockImplementation((command: string, args?: never) => {
      if (command !== "write_attachment") return original(command, args);
      const { name } = args as unknown as { name: string };
      started.add(name);
      return name === "two.png" ? image.promise : text.promise;
    });
    const field = render();
    pasteRich(field, "Shop notes. ".repeat(900));
    pasteRich(field, "See ![two.png](app://2)", { files: [png("two.png")] });
    await settleUntil(() => started.size === 2, "both writes");
    await send();
    await act(async () => image.reject(new Error("disk full")));
    await act(async () => text.resolve("/attachments/text"));
    await waitForAttachments(1);
    await settle();
    expect(submit).not.toHaveBeenCalled();
    expect(field.value).toContain("[Image not attached: two.png]");
    // The other paste's success must not clear this notice.
    expect(alert()).toContain("These images were not attached: two.png.");
    expect(alert()).toContain("disk full");
  });

  it.each([
    ["with an image link in code", `\`![one.png](app://1)\` ${"Shop notes. ".repeat(22_000)}`],
    ["without images", "Shop notes. ".repeat(900)],
  ])("keeps long text %s and stops Send when its file cannot be saved", async (_case, text) => {
    const original = invoke.getMockImplementation()!;
    const write = Promise.withResolvers<string>();
    let started = false;
    invoke.mockImplementation((command: string, args?: never) => {
      if (command !== "write_attachment") return original(command, args);
      started = true;
      return write.promise;
    });
    const field = render("See ");
    field.setSelectionRange(4, 4);
    pasteRich(field, text);
    await settleUntil(() => started, "the text's write");
    await send();
    await act(async () => write.reject(new Error("disk full")));
    await settleUntil(() => field.value.includes("Shop notes."), "the text");
    await settle();
    expect(submit).not.toHaveBeenCalled();
    expect(field.value).toBe(`See ${text}`);
    expect(chipCount()).toBe(0);
    expect(alert()).toContain("so it stays in the message.");
    expect(alert()).toContain("disk full");
  });

  it.each([
    ["with an image link in code", `\`![one.png](app://1)\` ${"Shop notes. ".repeat(22_000)}`],
    ["without images", "Shop notes. ".repeat(900)],
  ])("does not bring back long text %s after Cancel edit", async (_case, text) => {
    const original = invoke.getMockImplementation()!;
    const write = Promise.withResolvers<string>();
    let started = false;
    invoke.mockImplementation((command: string, args?: never) => {
      if (command !== "write_attachment") return original(command, args);
      started = true;
      return write.promise;
    });
    draw({ editLastTurnSupported: true, editingLastTurn: true, onEditingLastTurnChange: vi.fn() });
    const field = container.querySelector("textarea")!;
    pasteRich(field, text);
    await settleUntil(() => started, "the text's write");
    const cancel = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Cancel edit"),
    )!;
    await act(async () => cancel.click());
    expect(field.value).toBe("");
    await act(async () => write.resolve("/attachments/text"));
    await settle();
    await settle();
    expect(field.value).toBe("");
    expect(chipCount()).toBe(0);
    expect(alert()).toBeNull();
  });

  it.each([
    ["text", "", {}],
    ["text with images", "![one.png](app://1) ", {}],
    ["text in a shell composer", "", { harness: "codex", shell: true }],
  ])("stops %s that is too long before anything changes", async (_case, start, props) => {
    draw({ initialDraft: "See end", harness: "fx", ...props });
    const field = container.querySelector("textarea")!;
    field.setSelectionRange(4, 7);
    const event = pasteRich(field, start + "x".repeat(1_000_001));
    await settle();
    expect(event.defaultPrevented).toBe(true);
    expect(field.value).toBe("See end");
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 7]);
    expect(alert()).toContain("files can't be attached here");
    expect(invoke).not.toHaveBeenCalledWith("write_attachment", expect.anything());
  });

  it.each([true, false])(
    "gives each paste its own place when the first was deleted (first saved first: %s)",
    async (firstFirst) => {
      const original = invoke.getMockImplementation()!;
      const writes: ReturnType<typeof Promise.withResolvers<string>>[] = [];
      invoke.mockImplementation((command: string, args?: never) => {
        if (command !== "write_attachment") return original(command, args);
        const write = Promise.withResolvers<string>();
        writes.push(write);
        return write.promise;
      });
      const field = render();
      pasteRich(field, "A ![image.png](app://1)", { files: [png("image.png")] });
      await settleUntil(() => writes.length === 1, "the first write");
      field.setSelectionRange(0, field.value.length);
      pasteRich(field, "B ![image.png](app://2)", { files: [png("image.png")] });
      expect(field.value).toBe("B [Image not attached: image.png (2)]");
      await settleUntil(() => writes.length === 2, "the second write");
      const order = firstFirst ? [0, 1] : [1, 0];
      for (const index of order) {
        await act(async () => writes[index].resolve(`/attachments/${index}.png`));
        await settle();
      }
      await waitForAttachments(1);
      await settle();
      expect(field.value).toMatch(/^B \[Image.1/);
      await send();
      expect(submit.mock.calls[0][1]).toMatchObject([{ path: "/attachments/1.png" }]);
    },
  );

  it("stops text that is too long when it is dropped, but not text moved within the field", () => {
    const field = render("See end");
    const drop = (text: string) => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        value: { types: ["text/plain"], files: [], getData: () => text },
      });
      act(() => void field.dispatchEvent(event));
      return event.defaultPrevented;
    };
    expect(drop("x".repeat(1_000_001))).toBe(true);
    expect(alert()).toContain("Save it as a file");
    expect(field.value).toBe("See end");
    expect(drop("short")).toBe(false);
  });
});

it("keeps a pending paste, but stops its Send, when a message comes back", async () => {
  let release: (() => void) | undefined;
  invoke.mockImplementation(async (command: string) => {
    if (command === "clipboard_file_paths") return [];
    if (command === "write_attachment") return "/attachments/image.png";
    if (command === "clipboard_image") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return PNG_BYTES.buffer;
    }
    return [];
  });
  const field = render("look");
  paste(field);
  await settleUntil(() => Boolean(release), "clipboard read");
  await send();
  draw({
    initialDraft: "look",
    recalledMessage: { id: "back", value: { text: "Check the shop", attachments: [] } },
  });
  release?.();
  await waitForAttachments(1);
  await settle();
  expect(submit).not.toHaveBeenCalled();
  // The image goes where the caret is: after the returned text, before the draft.
  expect(field.value).toMatch(/^Check the shop \[Image.1[^\]]*\]\s*\n\nlook$/);
});

it("reports why a clipboard image could not be attached", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "write_attachment") return "/attachments/image.png";
    if (command === "clipboard_image")
      throw "Clipboard image is too large to attach (maximum 20 MB).";
    return [];
  });
  paste(render());
  await waitForAlert();

  expect(detail()).toBe("Clipboard image is too large to attach (maximum 20 MB).");
  expect(container.querySelector('[aria-label^="Open clipboard-image"]')).toBeNull();
});
