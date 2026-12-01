// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Composer } from "./Composer";
import { openErrorDetails } from "./errorDetails.fixture";
import {
  clearComposerDraft,
  getComposerDraft,
  getComposerAttachments,
  setComposerDraft,
} from "../model/draftCache";
import { findTokens } from "../model/attachmentTokens";
import { extractChatCitations, withChatCitations } from "../model/chatCitation";
import { terminalResultFixture } from "../model/terminalResult.fixture";
import type { Attachment } from "../model/session";
import { returnToComposer } from "../model/composerIntake";

const picker = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []), isTauri: () => false }));
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostRequest: async () => ({ drafts: [] }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => undefined }),
}));
vi.mock("../model/attachments", async (original) => ({
  ...(await original<typeof import("../model/attachments")>()),
  pickAttachments: picker.read,
}));

let container: HTMLDivElement;
let root: Root;
let submit: ReturnType<typeof vi.fn>;
let save: ReturnType<typeof vi.fn>;
const id = "composer-draft-ownership";
const file: Attachment = {
  id: "picked",
  name: "selected.txt",
  kind: "file",
  mimeType: "text/plain",
  size: 4,
  path: "/fake/selected.txt",
};

let drawn: unknown;
async function draw(props: Record<string, unknown> = {}) {
  // A redraw keeps the draft that the composer opened with.
  drawn = props.initialDraft ?? drawn ?? "Keep the selected file";
  const initialDraft = drawn as string;
  await act(async () =>
    root.render(
      createElement(Composer, {
        sessionId: id,
        focused: false,
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        initialDraft,
        hideTopBar: true,
        onFocus: vi.fn(),
        onCwdChange: vi.fn(),
        onModelChange: vi.fn(),
        onRuntimeModeChange: vi.fn(),
        onSubmit: submit,
        onSaveDraft: save,
        canSaveDraft: true,
        onDraftChange: (text) => setComposerDraft(id, text),
        ...props,
      }),
    ),
  );
}
async function click(label: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
  );
}
async function choose(description: string, menu: "attachments" | "mode" = "attachments") {
  if (menu === "mode") {
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button[data-composer-mode-trigger]")!.click(),
    );
  } else await click("Add files or skills");
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes(description),
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  drawn = undefined;
  picker.read.mockReset();
  submit = vi.fn();
  save = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearComposerDraft(id);
  vi.unstubAllGlobals();
});

it("publishes each typed draft once while preserving immediate owner updates", async () => {
  const onDraftChange = vi.fn();
  await draw({ onDraftChange });
  onDraftChange.mockClear();
  const textarea = container.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea,
      "one edit",
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onDraftChange).toHaveBeenCalledWith("one edit");
  });
  expect(onDraftChange).toHaveBeenCalledTimes(1);
});

it("waits for a pending picker and includes its file in the original Send", async () => {
  let finish!: (files: Attachment[]) => void;
  picker.read.mockReturnValue(
    new Promise<Attachment[]>((resolve) => {
      finish = resolve;
    }),
  );
  await draw();
  await choose("Upload file");
  await click("Send");
  expect(submit).not.toHaveBeenCalled();
  await act(async () => finish([file]));
  expect(submit).toHaveBeenCalledOnce();
  expect(submit.mock.calls[0][1]).toEqual([file]);
  expect(container.querySelector("textarea")!.value).toBe("");
  expect(container.querySelector('[data-attachment-name="selected.txt"]')).toBeNull();
});

it("never lets a returned text join a file that is still being read or a waiting Send", async () => {
  let finish!: (files: Attachment[]) => void;
  picker.read.mockReturnValue(
    new Promise<Attachment[]>((resolve) => {
      finish = resolve;
    }),
  );
  await draw({ initialDraft: "" });
  await choose("Upload file");
  expect(returnToComposer(id, "Check the totals")).toBe(false);
  const field = container.querySelector("textarea")!;
  await act(async () => {
    field.value = "List";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Send");
  await act(async () => {
    field.value = "";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(returnToComposer(id, "Check the totals")).toBe(false);
  await act(async () => finish([file]));
  expect(submit.mock.calls.flat()).not.toContain("Check the totals");
});

it("retires picker results and a waiting Send when the draft is reset", async () => {
  let finish!: (files: Attachment[]) => void;
  picker.read.mockReturnValue(
    new Promise<Attachment[]>((resolve) => {
      finish = resolve;
    }),
  );
  await draw();
  await choose("Upload file");
  await click("Send");
  await draw({ initialDraft: "", draftResetToken: 1 });
  await act(async () => finish([file]));
  expect(submit).not.toHaveBeenCalled();
  expect(container.querySelector("textarea")!.value).toBe("");
  expect(container.querySelector('[data-attachment-name="selected.txt"]')).toBeNull();
});

it("retains text and cancels a waiting Send when file inspection fails", async () => {
  let fail!: (reason: Error) => void;
  picker.read.mockReturnValue(
    new Promise<Attachment[]>((_resolve, reject) => {
      fail = reject;
    }),
  );
  await draw();
  await choose("Upload file");
  await click("Send");
  await act(async () => fail(new Error("Selected file cannot be read")));
  expect(submit).not.toHaveBeenCalled();
  expect(container.querySelector("textarea")!.value).toBe("Keep the selected file");
  expect(openErrorDetails(container)).toContain("cannot be read");
});

it("restores the Save draft intent through the real cache after remount", async () => {
  await draw();
  await choose("Save this message without starting the agent", "mode");
  const text = getComposerDraft(id);
  act(() => root.unmount());
  root = createRoot(container);
  await draw({ initialDraft: text });
  await click("Save draft");
  expect(save).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

it("does not convert a restored Save draft intent into Send when saving is unavailable", async () => {
  await draw();
  await choose("Save this message without starting the agent", "mode");
  act(() => root.unmount());
  root = createRoot(container);
  await draw({ initialDraft: getComposerDraft(id), canSaveDraft: false, onSaveDraft: undefined });
  await click("Save draft");
  expect(save).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("unavailable");
});

it("keeps the draft's own file and result behind a returned message", async () => {
  const own: Attachment = { ...file, id: "own", name: "own.txt", path: "/fake/own.txt" };
  picker.read.mockResolvedValue([own]);
  await draw({
    initialDraft: withChatCitations("Mine [quote1]", [{ ...terminalResultFixture, id: "mine" }]),
  });
  await choose("Upload file");
  const value = {
    text: withChatCitations("Old [quote1] [file1]", [terminalResultFixture]),
    attachments: [file],
  };
  await draw({ recalledMessage: { id: "back", value } });
  const { text, citations } = extractChatCitations(getComposerDraft(id)!);
  expect(text.startsWith("Old [quote1] [file1]\n\n")).toBe(true);
  expect(text).toContain("Mine [quote2]");
  expect(citations.map((citation) => citation.id)).toEqual(["run", "mine"]);
  const files = getComposerAttachments(id);
  expect(files.map((entry) => entry.id)).toEqual(["picked", "own"]);
  expect(findTokens(text, files).map((match) => match.index)).toEqual([0, 1]);
  expect(submit).not.toHaveBeenCalled();
});

it.each(["!check the totals", "/epic Plan the shop", "$review the totals"])(
  "never runs a returned %j with the draft, and says so",
  async (text) => {
    await draw({ initialDraft: "rm -r out" });
    await draw({ recalledMessage: { id: "back", value: { text, attachments: [] } } });
    const field = container.querySelector("textarea")!;
    const inert = `\`${text[0]}\`${text.slice(1)}`;
    expect(field.value).toBe(`${inert}\n\nrm -r out`);
    expect(field.selectionStart).toBe(inert.length);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("now plain text");
    await click("Send");
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0]).toBe(`${inert}\n\nrm -r out`);
    expect(submit.mock.calls[0][2]).not.toHaveProperty("shell");
  },
);

it("returns a command unchanged to an empty composer, without a notice", async () => {
  await draw({ initialDraft: "" });
  await draw({ recalledMessage: { id: "back", value: { text: "!ls", attachments: [] } } });
  expect(container.querySelector("textarea")!.value).toBe("!ls");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("puts the caret between a returned CRLF message and the draft", async () => {
  await draw({ initialDraft: "Mine" });
  const text = "Line ✨\r\n".repeat(40) + "End";
  await draw({ recalledMessage: { id: "back", value: { text, attachments: [] } } });
  const field = container.querySelector("textarea")!;
  expect(field.value.slice(0, field.selectionStart).endsWith("\nEnd")).toBe(true);
  expect(field.value.slice(field.selectionStart)).toBe("\n\nMine");
});

it("recalls an edited message with its attachments before the existing draft and puts the cursor between them", async () => {
  const applied = vi.fn();
  const recall = {
    id: "edit-user-message",
    value: { text: "Revise this prompt ✨", attachments: [file] },
  };
  await draw();
  const textarea = container.querySelector("textarea")!;
  textarea.setSelectionRange(0, 3);
  await draw({ recalledMessage: recall, onRecalledMessageApplied: applied });
  const joined = `${recall.value.text}\n\nKeep the selected file`;
  expect(textarea.value).toBe(joined);
  expect(textarea.selectionStart).toBe(recall.value.text.length);
  expect(textarea.selectionEnd).toBe(recall.value.text.length);
  expect(document.activeElement).toBe(textarea);
  expect(container.querySelector('[data-attachment-name="selected.txt"]')).not.toBeNull();
  expect(getComposerDraft(id)).toBe(joined);
  expect(getComposerAttachments(id)).toEqual([file]);
  expect(applied).toHaveBeenCalledExactlyOnceWith(recall.id);
  expect(submit).not.toHaveBeenCalled();
  // Rerendering the same recall cannot overwrite the owner's subsequent typing.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea,
      "My revision",
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await draw({ recalledMessage: recall, onRecalledMessageApplied: applied });
  expect(textarea.value).toBe("My revision");
  expect(applied).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
  root = createRoot(container);
  await draw({ initialDraft: getComposerDraft(id) });
  expect(container.querySelector("textarea")!.value).toBe("My revision");
  expect(container.querySelector('[data-attachment-name="selected.txt"]')).not.toBeNull();
  expect(submit).not.toHaveBeenCalled();
});
