// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DragDropEvent } from "@tauri-apps/api/webview";
import {
  EXPLORER_FILE_POINTER_DRAG_EVENT,
  type ExplorerFilePointerDragDetail,
} from "../../../shared/lib/drag";
import { Composer } from "./Composer";
import { openErrorDetails } from "./errorDetails.fixture";

const { invoke, listen, platform } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  platform: { isWin: false },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: listen,
  }),
}));
vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/platform")>()),
  get IS_WIN() {
    return platform.isWin;
  },
}));
vi.mock("./useComposerSkills", () => ({
  useComposerSkills: () => ({
    contextKey: "codex:~",
    contextToken: { key: "codex:~", generation: 0 },
    isCurrent: () => true,
    refresh: async () => [],
    skills: [],
  }),
}));

let container: HTMLDivElement;
let root: Root;
let submit: ReturnType<typeof vi.fn>;
let handlers: Set<(event: { payload: DragDropEvent }) => void>;

function composer(props: Record<string, unknown>) {
  return createElement(Composer, {
    focused: false,
    harness: "codex",
    model: "",
    runtimeMode: "supervised",
    executionCwd: "~",
    hideTopBar: true,
    onFocus: vi.fn(),
    onCwdChange: vi.fn(),
    onModelChange: vi.fn(),
    onRuntimeModeChange: vi.fn(),
    onSubmit: submit,
    ...props,
  });
}

async function render(props: Record<string, unknown> = {}) {
  await act(async () => {
    root.render(createElement("div", { "data-session-drop": "session-1" }, composer(props)));
  });
  setDropRect(0, 0, 500, 500);
  return container.querySelector<HTMLElement>("[data-composer-box]")!;
}

function setDropRect(
  left: number,
  top: number,
  right: number,
  bottom: number,
  session = container.querySelector<HTMLElement>("[data-composer-box]")!,
) {
  session.getBoundingClientRect = () =>
    ({
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
      x: left,
      y: top,
      toJSON: () => undefined,
    }) as DOMRect;
}

async function nativeDrop(paths: string[], x = 100, y = 100) {
  await act(async () => {
    for (const handler of handlers) {
      handler({
        payload: { type: "drop", paths, position: { x, y } } as DragDropEvent,
      });
    }
  });
}

function domDrag(
  target: HTMLElement,
  type: string,
  files: File[] = [],
  data: Record<string, unknown> = {},
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { types: ["Files"], files, dropEffect: "none", ...data },
  });
  target.dispatchEvent(event);
  return event;
}

function dropBadge() {
  return document.querySelector(".pointer-drop-hint")?.textContent ?? null;
}

function attachmentCount() {
  return container.querySelectorAll("[data-attachment-chip]").length;
}

function explorerDrag(detail: ExplorerFilePointerDragDetail) {
  return new CustomEvent<ExplorerFilePointerDragDetail>(EXPLORER_FILE_POINTER_DRAG_EVENT, {
    detail,
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  platform.isWin = false;
  submit = vi.fn();
  handlers = new Set();
  listen.mockReset();
  listen.mockImplementation(async (handler) => {
    handlers.add(handler);
    return () => handlers.delete(handler);
  });
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args: { paths?: string[] }) => {
    if (command === "inspect_paths") {
      return (args.paths ?? []).map((path) => ({
        path,
        name: path.split("/").pop() ?? path,
        size: 12,
        isDir: false,
      }));
    }
    if (command === "read_file_base64") return "aW1hZ2U=";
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

describe("Composer Explorer file drops", () => {
  it("attaches a file from an Explorer drag over the transcript", async () => {
    await render({ paneDrop: true });
    setDropRect(0, 350, 500, 500);
    setDropRect(0, 0, 500, 500, container.querySelector<HTMLElement>("[data-session-drop]")!);

    act(() =>
      window.dispatchEvent(
        explorerDrag({
          type: "move",
          path: "/project/src/main.ts",
          x: 100,
          y: 100,
        }),
      ),
    );
    expect(dropBadge()).toBe("Attach 1 file");

    await act(async () => {
      window.dispatchEvent(
        explorerDrag({
          type: "drop",
          path: "/project/src/main.ts",
          x: 100,
          y: 100,
        }),
      );
    });

    expect(invoke).toHaveBeenCalledWith("inspect_paths", {
      paths: ["/project/src/main.ts"],
    });
    const chip = container.querySelector<HTMLElement>('[data-attachment-chip="file"]');
    expect(chip?.textContent).toContain("main.ts");
    // The full path is the app tooltip on the chip body, not a native title.
    const anchor = chip!.querySelector<HTMLElement>("[class*='thumbnail']")!;
    await act(async () => {
      anchor.dispatchEvent(new Event("pointerover", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 520));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      "/project/src/main.ts",
    );
  });
});

describe("Composer image drops", () => {
  it("attaches once across the chat pane and releases ownership when disabled", async () => {
    await render({ paneDrop: true });
    setDropRect(0, 350, 500, 500);
    const session = container.querySelector<HTMLElement>("[data-session-drop]")!;
    setDropRect(0, 0, 500, 500, session);
    act(() => domDrag(session, "dragover"));
    expect(session.dataset.dropIndicator).toBe("inside");
    expect(session.hasAttribute("data-external-drop-owner")).toBe(true);
    await nativeDrop(["/Downloads/report.pdf"], 100, 100);
    expect(attachmentCount()).toBe(1);
    expect(dropBadge()).toBeNull();
    await render({ paneDrop: true, disabled: true });
    expect(session.hasAttribute("data-external-drop-owner")).toBe(false);
  });

  it("leaves nested drop targets and standalone question forms to their owners", async () => {
    await render({ paneDrop: true });
    const session = container.querySelector<HTMLElement>("[data-session-drop]")!;
    for (const attribute of [
      "data-question-form",
      "data-external-drop-owner",
      "data-composer-box",
      "data-session-drop",
    ]) {
      const other = document.createElement("div");
      other.setAttribute(attribute, "");
      session.append(other);
      expect(domDrag(other, "dragover").defaultPrevented).toBe(false);
      expect(dropBadge()).toBeNull();
      other.remove();
    }
  });
  it("accepts drops after a disabled composer becomes ready", async () => {
    await render({ disabled: true });
    const session = await render({ disabled: false });

    act(() => domDrag(session, "dragover"));
    expect(dropBadge()).toBe("Attach files");
    await nativeDrop(["/project/image.png"]);

    expect(dropBadge()).toBeNull();
    expect(attachmentCount()).toBe(1);
  });

  it("stops accepting drops while the composer is disabled", async () => {
    const session = await render();
    await render({ disabled: true });

    act(() => domDrag(session, "dragover"));
    await nativeDrop(["/project/image.png"]);

    expect(dropBadge()).toBeNull();
    expect(attachmentCount()).toBe(0);
  });

  it("keeps the native listener while switching between supported harnesses", async () => {
    await render({ harness: "codex" });
    await render({ harness: "claude" });
    await nativeDrop(["/project/image.png"]);

    expect(listen).toHaveBeenCalledTimes(1);
    expect(attachmentCount()).toBe(1);
  });

  it("shares one native listener across split panels and their warm replacements", async () => {
    const setPair = async (active: number) => {
      await act(async () => {
        root.render(
          createElement(
            "div",
            {},
            [0, 1, 2, 3].map((index) =>
              createElement(
                "div",
                { key: index, "data-session-drop": String(index) },
                composer({
                  paneDrop: true,
                  enabled: Math.floor(index / 2) === active,
                  focused: index === 2,
                }),
              ),
            ),
          ),
        );
      });
      const panes = Array.from(container.querySelectorAll<HTMLElement>("[data-session-drop]"));
      panes.forEach((box, index) =>
        setDropRect((index % 2) * 400, 0, (index % 2) * 400 + 399, 500, box),
      );
      return panes;
    };
    await setPair(0);
    const panes = await setPair(1);
    expect(listen).toHaveBeenCalledTimes(1);
    expect(handlers.size).toBe(1);
    for (const receive of handlers) {
      receive({
        payload: {
          type: "enter",
          paths: ["/project/report.pdf"],
          position: { x: 550, y: 100 },
        } as DragDropEvent,
      });
      receive({ payload: { type: "over", position: { x: 100, y: 100 } } as DragDropEvent });
    }
    expect(panes[2].dataset.dropIndicator).toBe("inside");
    expect(dropBadge()).toBe("Attach 1 file");
    await nativeDrop(["/project/report.pdf"], 550, 100);
    expect(attachmentCount()).toBe(1);
    expect(panes[3].querySelector("[data-attachment-chip]")).not.toBeNull();
    expect(invoke.mock.calls.filter(([command]) => command === "inspect_paths")).toHaveLength(1);
    await setPair(0);
    await nativeDrop(["/project/other.pdf"], 120, 100);
    expect(panes[0].querySelector("[data-attachment-chip]")).not.toBeNull();
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it("uses current attachment capabilities without replacing the listener", async () => {
    const session = await render();
    await render({ harness: "fx" });
    act(() => domDrag(session, "dragover"));
    expect(dropBadge()).toBe("This provider does not support attachments");
    await nativeDrop(["/project/image.png"]);

    expect(listen).toHaveBeenCalledTimes(1);
    expect(dropBadge()).toBeNull();
    expect(attachmentCount()).toBe(0);

    await render({ harness: "codex" });
    await nativeDrop(["/project/image.png"]);
    expect(attachmentCount()).toBe(1);
  });

  it("ignores a late native registration while disabled and after a new registration", async () => {
    let finishRegistration: (() => void) | undefined;
    listen.mockImplementationOnce((handler) => {
      handlers.add(handler);
      return new Promise<() => void>((resolve) => {
        finishRegistration = () =>
          resolve(() => {
            handlers.delete(handler);
          });
      });
    });
    await render();
    await render({ disabled: true });
    await nativeDrop(["/project/image.png"]);
    expect(attachmentCount()).toBe(0);
    expect(invoke).not.toHaveBeenCalledWith("inspect_paths", expect.anything());

    await render({ disabled: false });
    await nativeDrop(["/project/report.pdf"]);
    expect(attachmentCount()).toBe(1);
    expect(invoke.mock.calls.filter(([command]) => command === "inspect_paths")).toHaveLength(1);
    await act(async () => {
      finishRegistration?.();
    });
    expect(handlers.size).toBe(1);
    await render({ disabled: true });
    expect(handlers.size).toBe(0);
  });

  it("scales Windows native positions even inside the CSS viewport", async () => {
    platform.isWin = true;
    vi.stubGlobal("devicePixelRatio", 2);
    vi.stubGlobal("innerWidth", 1200);
    vi.stubGlobal("innerHeight", 1000);
    await render();
    setDropRect(100, 200, 600, 450);

    await nativeDrop(["C:/project/image.png"], 600, 600);

    expect(attachmentCount()).toBe(1);
  });

  it("keeps macOS logical coordinates on a Retina display", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    await render();
    setDropRect(100, 200, 600, 450);

    await nativeDrop(["/project/image.png"], 300, 300);

    expect(attachmentCount()).toBe(1);
  });

  it("does not attach native drops outside the session pane", async () => {
    await render();
    await nativeDrop(["/project/image.png"], 600, 600);
    expect(invoke).not.toHaveBeenCalledWith("inspect_paths", expect.anything());
    expect(attachmentCount()).toBe(0);
  });

  it("waits for a dropped image to finish reading before Send", async () => {
    let release: (() => void) | undefined;
    invoke.mockImplementation(async (command: string, args: { paths?: string[] }) => {
      if (command === "inspect_paths") {
        return (args.paths ?? []).map((path) => ({
          path,
          name: "image.png",
          size: 12,
          isDir: false,
        }));
      }
      if (command === "read_file_base64") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return "aW1hZ2U=";
      }
      return [];
    });
    await render({ initialDraft: "look" });
    await nativeDrop(["/project/image.png"]);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click();
    });
    expect(submit).not.toHaveBeenCalled();

    await act(async () => {
      release?.();
    });

    expect(submit).toHaveBeenCalledWith(
      "look [Image 1 · 12 B]",
      [expect.objectContaining({ name: "image.png", data: "aW1hZ2U=" })],
      expect.anything(),
    );
    expect(attachmentCount()).toBe(0);
  });

  it("discards a drop that finishes reading after a draft reset", async () => {
    let release: (() => void) | undefined;
    invoke.mockImplementation(async (command: string) => {
      if (command === "inspect_paths") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return [
          {
            path: "/project/image.png",
            name: "image.png",
            size: 12,
            isDir: false,
          },
        ];
      }
      return "aW1hZ2U=";
    });
    await render();
    await nativeDrop(["/project/image.png"]);
    await render({ draftResetToken: 1 });
    await act(async () => {
      release?.();
    });

    expect(attachmentCount()).toBe(0);
  });

  it("reports a failed file inspection", async () => {
    await render();
    invoke.mockRejectedValue(new Error("Cannot read the dropped file."));
    await nativeDrop(["/project/image.png"]);

    expect(openErrorDetails(container)).toBe("Cannot read the dropped file.");
  });

  it("discards an earlier read even when attachment support returns before it resolves", async () => {
    let release: (() => void) | undefined;
    invoke.mockImplementation(async (command: string) => {
      if (command === "inspect_paths") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return [{ path: "/project/image.png", name: "image.png", size: 12, isDir: false }];
      }
      return "aW1hZ2U=";
    });
    await render();
    await nativeDrop(["/project/image.png"]);
    await render({ harness: "fx" });
    await render({ harness: "codex" });
    await act(async () => {
      release?.();
    });
    expect(attachmentCount()).toBe(0);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("reports when the dropped path no longer exists", async () => {
    await render();
    invoke.mockResolvedValue([]);
    await nativeDrop(["/project/image.png"]);

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Nothing to attach");
  });

  describe("dropped blobs over the embed limit", () => {
    function oversizedBlob(name: string) {
      const file = new File(["x"], name, { type: "application/zip" });
      Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 + 1 });
      return file;
    }
    const alertText = () => container.querySelector('[role="alert"]')?.textContent;

    it("names the oversized file and keeps its valid sibling and the draft", async () => {
      invoke.mockImplementation(async (command: string) =>
        command === "write_attachment" ? "/owned/notes.txt" : [],
      );
      const session = await render();
      await act(async () => {
        domDrag(session, "drop", [
          oversizedBlob("backup.zip"),
          new File(["notes"], "notes.txt", { type: "text/plain" }),
        ]);
      });
      // The valid sibling is read through a FileReader, which needs real macrotasks to finish.
      for (let waited = 0; waited < 2000 && attachmentCount() !== 1; waited += 10) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }

      expect(attachmentCount()).toBe(1);
      expect(alertText()).toBe("backup.zip is larger than 20 MB and was not attached.");
      expect(invoke).not.toHaveBeenCalledWith(
        "write_attachment",
        expect.objectContaining({ name: "backup.zip" }),
      );
    });

    it("explains an all-oversized drop instead of saying the file was moved or deleted", async () => {
      const session = await render();
      await act(async () => {
        domDrag(session, "drop", [oversizedBlob("backup.zip")]);
      });

      expect(attachmentCount()).toBe(0);
      expect(alertText()).toBe("backup.zip is larger than 20 MB and was not attached.");
      expect(alertText()).not.toContain("Nothing to attach");
    });

    it("keeps a large dropped file with a disk path as a path reference", async () => {
      invoke.mockImplementation(async (command: string, args: { paths?: string[] }) =>
        command === "inspect_paths"
          ? (args.paths ?? []).map((path) => ({
              path,
              name: "backup.zip",
              size: 500 * 1024 * 1024,
              isDir: false,
            }))
          : [],
      );
      await render();
      await nativeDrop(["/project/backup.zip"]);

      expect(attachmentCount()).toBe(1);
      expect(alertText()).toBeUndefined();
    });
  });

  it("allows a DOM image drop after an empty native drop", async () => {
    const session = await render();
    await nativeDrop([]);
    await act(async () => {
      domDrag(session, "drop", [
        Object.assign(new File(["image"], "image.png", { type: "image/png" }), {
          path: "/project/image.png",
        }),
      ]);
    });

    expect(attachmentCount()).toBe(1);
  });

  it("accepts image items when the browser leaves FileList and types empty", async () => {
    const session = await render();
    const file = Object.assign(new File(["image"], "image.png", { type: "image/png" }), {
      path: "/project/image.png",
    });
    await act(async () => {
      domDrag(session, "drop", [], {
        types: [],
        items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
      });
    });

    expect(attachmentCount()).toBe(1);
  });

  it("processes a native drop once when the browser reports it too", async () => {
    const session = await render();
    await nativeDrop(["/project/image.png"]);
    await act(async () => {
      domDrag(session, "drop", [
        Object.assign(new File(["image"], "image.png", { type: "image/png" }), {
          path: "/project/image.png",
        }),
      ]);
    });

    expect(invoke.mock.calls.filter(([command]) => command === "inspect_paths")).toHaveLength(1);
    expect(attachmentCount()).toBe(1);
  });
});

describe("Composer drop feedback", () => {
  const fileItems = (count: number, type = "image/png") =>
    Array.from({ length: count }, () => ({ kind: "file", type, getAsFile: () => null }));
  const box = () => container.querySelector<HTMLElement>("[data-composer-box]")!;

  it("states the number of files and marks the box once", async () => {
    const target = await render();
    act(() => domDrag(target, "dragover", [], { items: fileItems(3) }));
    expect(dropBadge()).toBe("Attach 3 files");
    expect(target.dataset.dropIndicator).toBe("inside");
    expect(document.querySelectorAll("[data-drop-indicator]")).toHaveLength(1);
    expect(document.querySelectorAll(".pointer-drop-hint")).toHaveLength(1);
    expect(document.querySelector("[data-drag-announcer]")?.textContent).toBe("Attach 3 files");
  });

  it("says how many files fit when the draft would overflow", async () => {
    const target = await render();
    act(() => domDrag(target, "dragover", [], { items: fileItems(25) }));
    expect(dropBadge()).toBe("Attach 20 of 25 files");
  });

  it("names the provider limit instead of offering the drop", async () => {
    const target = await render({ harness: "fx" });
    const event = domDrag(target, "dragover", [], { items: fileItems(1) });
    expect(dropBadge()).toBe("This provider does not support attachments");
    expect(target.dataset.dropIndicator).toBe("blocked");
    expect((event as unknown as { dataTransfer: DataTransfer }).dataTransfer.dropEffect).toBe(
      "none",
    );
  });

  it("counts files from the native enter event", async () => {
    await render();
    await act(async () => {
      for (const handler of handlers)
        handler({
          payload: {
            type: "enter",
            paths: ["/a.png", "/b.png"],
            position: { x: 100, y: 100 },
          } as DragDropEvent,
        });
    });
    expect(dropBadge()).toBe("Attach 2 files");
    expect(box().dataset.dropIndicator).toBe("inside");
    await act(async () => {
      for (const handler of handlers) handler({ payload: { type: "leave" } as DragDropEvent });
    });
    expect(dropBadge()).toBeNull();
    expect(box().dataset.dropIndicator).toBeUndefined();
  });

  it("hides the native badge when the pointer leaves the box", async () => {
    await render();
    await act(async () => {
      for (const handler of handlers)
        handler({
          payload: {
            type: "enter",
            paths: ["/a.png"],
            position: { x: 100, y: 100 },
          } as DragDropEvent,
        });
    });
    expect(dropBadge()).toBe("Attach 1 file");
    await act(async () => {
      for (const handler of handlers)
        handler({ payload: { type: "over", position: { x: 900, y: 900 } } as DragDropEvent });
    });
    expect(dropBadge()).toBeNull();
  });

  it.each([
    ["dragleave", () => window.dispatchEvent(new Event("blur"))],
    ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
    ["blur", () => window.dispatchEvent(new Event("blur"))],
    ["dragend", () => window.dispatchEvent(new Event("dragend"))],
  ])("cleans up on %s", async (name, end) => {
    const target = await render();
    act(() => domDrag(target, "dragover", [], { items: fileItems(1) }));
    expect(dropBadge()).not.toBeNull();
    if (name === "dragleave") act(() => domDrag(target, "dragleave"));
    else act(end);
    expect(dropBadge()).toBeNull();
    expect(target.dataset.dropIndicator).toBeUndefined();
  });

  it("cleans up on drop and on unmount", async () => {
    const target = await render();
    act(() => domDrag(target, "dragover", [], { items: fileItems(1) }));
    await act(async () => {
      domDrag(target, "drop", [new File(["x"], "a.png", { type: "image/png" })]);
    });
    expect(dropBadge()).toBeNull();
    expect(target.dataset.dropIndicator).toBeUndefined();

    act(() => domDrag(target, "dragover", [], { items: fileItems(1) }));
    expect(dropBadge()).not.toBeNull();
    act(() => root.unmount());
    expect(dropBadge()).toBeNull();
    root = createRoot(container);
  });

  it("shows the badge for the Explorer pointer drag and hands it back on end", async () => {
    await render();
    act(() =>
      window.dispatchEvent(
        explorerDrag({
          type: "move",
          path: "/p/a.ts",
          paths: ["/p/a.ts", "/p/b.ts"],
          x: 100,
          y: 100,
        }),
      ),
    );
    expect(dropBadge()).toBe("Attach 2 files");
    act(() => window.dispatchEvent(explorerDrag({ type: "end", path: "/p/a.ts" })));
    expect(dropBadge()).toBeNull();
  });
});
