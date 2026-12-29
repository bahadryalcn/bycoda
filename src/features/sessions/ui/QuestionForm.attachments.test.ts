// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment } from "../model/session";
import type { UserQuestionPrompt } from "../model/userQuestion";
import { pendingPasteCount } from "../model/pasteMarkers";
import {
  questionDraftKey,
  resolveQuestionDraft,
  writeQuestionDraft,
} from "../model/questionDrafts";
import { questionAttachmentIdentity } from "../model/questionAttachments";
import { QuestionForm } from "./QuestionForm";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  pick: vi.fn(),
  fromFiles: vi.fn(),
  prepare: vi.fn(),
  listDrafts: vi.fn(),
  reconcile: vi.fn(),
  drop: undefined as
    | undefined
    | {
        enabled: boolean;
        disabled: boolean;
        readDroppedAttachments: (read: () => Promise<Attachment[]>) => void;
      },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: () => false,
}));
vi.mock("../model/attachments", async (original) => ({
  ...(await original<typeof import("../model/attachments")>()),
  pickAttachments: mocks.pick,
  attachmentsFromFiles: mocks.fromFiles,
}));
vi.mock("../model/questionAttachments", async (original) => ({
  ...(await original<typeof import("../model/questionAttachments")>()),
  prepareQuestionAttachments: mocks.prepare,
  listQuestionAttachmentDrafts: mocks.listDrafts,
  reconcileQuestionAttachment: mocks.reconcile,
}));
vi.mock("./useComposerFileDrop", () => ({
  useComposerFileDrop: (options: NonNullable<typeof mocks.drop>) => {
    mocks.drop = options;
  },
}));
vi.mock("./AttachmentChip", () => ({
  AttachmentChip: ({ attachment, onRemove }: { attachment: Attachment; onRemove?: () => void }) =>
    createElement(
      "div",
      { "data-attachment": attachment.id },
      attachment.name,
      onRemove
        ? createElement(
            "button",
            { type: "button", onClick: onRemove },
            `Remove ${attachment.name}`,
          )
        : null,
    ),
}));

let node: HTMLDivElement;
let root: Root;
let sequence = 0;
let prompt: UserQuestionPrompt;
let scope: string;
const file: Attachment = {
  id: "file-one",
  name: "details.pdf",
  kind: "file",
  mimeType: "application/pdf",
  size: 12,
  path: "C:/question-files/details.pdf",
};

function button(label: string) {
  return [...node.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  )!;
}
function render(onReply = vi.fn()) {
  act(() =>
    root.render(
      createElement(QuestionForm, { prompt, draftScope: scope, parentSessionId: scope, onReply }),
    ),
  );
  return onReply;
}
function type(text: string) {
  const field = node.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function pick() {
  await act(async () => button("Attach files").click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Happy DOM sets the text through React's value tracker, so React would miss the input event.
  const write = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  HTMLTextAreaElement.prototype.setRangeText = function (
    this: HTMLTextAreaElement,
    text: string,
    start?: number,
    end?: number,
  ) {
    const from = start ?? this.selectionStart;
    const { value } = this;
    write.call(this, value.slice(0, from) + text + value.slice(end ?? this.selectionEnd));
    this.setSelectionRange(from + text.length, from + text.length);
  };
  vi.clearAllMocks();
  mocks.pick.mockResolvedValue([file]);
  mocks.fromFiles.mockResolvedValue([file]);
  mocks.prepare.mockImplementation(async (files: Attachment[]) => files);
  mocks.listDrafts.mockResolvedValue([]);
  mocks.reconcile.mockImplementation(async (item: Attachment) => item);
  scope = `question-attachment-test-${++sequence}`;
  prompt = {
    requestId: sequence,
    occurrenceId: `occurrence-${sequence}`,
    callId: scope,
    questions: [
      {
        id: "answer",
        prompt: "Share supporting files",
        allowCustom: true,
        multiSelect: false,
        options: [],
      },
    ],
  };
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
});
afterEach(() => {
  act(() => root.unmount());
  resolveQuestionDraft(scope, prompt);
  node.remove();
  vi.unstubAllGlobals();
});

describe("question attachments", () => {
  it("offers attach as a compact icon action named by its accessible name, beside the answer actions", () => {
    render();
    const attach = button("Attach files");
    expect(attach.getAttribute("aria-label")).toBe("Attach files");
    // Icon only: the name is not repeated as visible text.
    expect(attach.textContent?.trim()).toBe("");
    expect(attach.querySelector("svg")).not.toBeNull();
    // One calm row: attach at the start, the actions in the same footer.
    expect(attach.parentElement?.contains(button("Send answer"))).toBe(true);
  });

  it("lists attached files directly above the action row", async () => {
    render();
    await pick();
    const list = node.querySelector('[aria-label="Attachments"]')!;
    expect(list.textContent).toContain("details.pdf");
    expect(list.nextElementSibling?.contains(button("Attach files"))).toBe(true);
  });

  it("shows no attach action where attachments are not supported", () => {
    act(() =>
      root.render(
        createElement(QuestionForm, {
          prompt,
          draftScope: scope,
          parentSessionId: scope,
          attachmentsSupported: false,
          onReply: vi.fn(),
        }),
      ),
    );
    expect(button("Attach files")).toBeUndefined();
    expect(mocks.drop?.enabled).toBe(false);
  });

  it("keeps legacy questions usable for text answers", () => {
    prompt = { ...prompt, occurrenceId: undefined, providerTurnId: undefined };
    const onReply = render();
    type("Text only");
    act(() => button("Send answer").click());
    expect(onReply).toHaveBeenCalledWith(
      prompt.requestId,
      expect.objectContaining({ kind: "answered" }),
    );
  });

  it("sends a picked file as an attachment-only answer", async () => {
    const onReply = render();
    expect(button("Send answer").getAttribute("aria-disabled")).toBe("true");
    await pick();
    expect(node.textContent).toContain(file.name);
    expect(button("Send answer").disabled).toBe(false);
    act(() => button("Send answer").click());
    expect(onReply).toHaveBeenCalledWith(
      prompt.requestId,
      expect.objectContaining({
        kind: "answered",
        attachments: { answer: [file] },
      }),
    );
  });

  it("removes a file without changing the typed answer", async () => {
    render();
    type("Use this report");
    await pick();
    act(() => button(`Remove ${file.name}`).click());
    expect(node.querySelector("[data-attachment]")).toBeNull();
    expect(node.querySelector("textarea")!.value).toBe("Use this report");
    expect(button("Send answer").disabled).toBe(false);
  });

  it("pastes clipboard files into the question rather than the outer composer", async () => {
    render();
    const image = new File(["image"], "screen.png", { type: "image/png" });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => "", files: [image], items: [] },
    });
    await act(async () => node.querySelector("textarea")!.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(mocks.fromFiles).toHaveBeenCalledWith([image], {
      persistBlobs: false,
      onSkipped: expect.any(Function),
    });
    expect(node.textContent).toContain(file.name);
  });

  it("attaches the valid pasted files and names the oversized one instead of rejecting all", async () => {
    render();
    const huge = new File(["x"], "backup.zip", { type: "application/zip" });
    const image = new File(["image"], "screen.png", { type: "image/png" });
    mocks.fromFiles.mockImplementationOnce(
      async (
        _files: File[],
        options?: { onSkipped?: (skipped: { name: string; reason: string }[]) => void },
      ) => {
        options?.onSkipped?.([{ name: "backup.zip", reason: "too-large" }]);
        return [file];
      },
    );
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => "", files: [huge, image], items: [] },
    });
    await act(async () => node.querySelector("textarea")!.dispatchEvent(event));

    expect(node.textContent).toContain(file.name);
    expect(node.textContent).toContain("backup.zip is larger than 20 MB and was not attached.");
    expect(node.textContent).not.toContain("Try attaching them again");
  });

  describe("pasted text with images", () => {
    const text = "See ![one.png](app://clipboard/image/a) and ![two.png](app://clipboard/image/b)";
    function pasteEvent(files: File[], plain: string) {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? plain : ""),
          files,
          items: [],
        },
      });
      return event;
    }
    async function pasteText(files: File[] = [], plain = text) {
      const event = pasteEvent(files, plain);
      await act(async () => node.querySelector("textarea")!.dispatchEvent(event));
      return event;
    }
    const two = new File(["image"], "two.png", { type: "image/png" });
    const marked = "See [Image not attached: one.png] and [Image not attached: two.png]";

    it("keeps both, names the attached image in the text and lists the missing one", async () => {
      const attached = { ...file, id: "two", name: "two.png" };
      mocks.fromFiles.mockResolvedValue([attached]);
      const onReply = render();
      await pasteText([two]);
      expect(node.textContent).toContain(
        "These images were not attached: one.png. Their places are marked in the text.",
      );
      act(() => button("Send answer").click());
      expect(onReply).toHaveBeenCalledWith(
        prompt.requestId,
        expect.objectContaining({
          custom: { answer: "See [Image not attached: one.png] and two.png" },
          attachments: { answer: [attached] },
        }),
      );
    });

    it("keeps every marker and the reason when the image cannot be saved", async () => {
      mocks.prepare.mockRejectedValueOnce(new Error("disk full"));
      render();
      await pasteText([two]);
      expect(node.querySelector("textarea")!.value).toBe(marked);
      expect(node.textContent).toContain("disk full");
      expect(node.textContent).toContain("These images were not attached: one.png, two.png.");
    });

    it("reads no files when the clipboard has no image bytes", async () => {
      render();
      await pasteText();
      expect(node.querySelector("textarea")!.value).toBe(marked);
      expect(mocks.fromFiles).not.toHaveBeenCalled();
      expect(node.textContent).toContain("These images were not attached: one.png, two.png.");
    });

    it("leaves typed fields exactly as they are", async () => {
      // Their text must match what the provider asked for.
      prompt.questions[0].preserveCustomWhitespace = true;
      render();
      expect((await pasteText([two])).defaultPrevented).toBe(false);
      expect(mocks.fromFiles).not.toHaveBeenCalled();
    });

    it("keeps a very large text in the answer and marks its images after it is read", async () => {
      render();
      const prose = "Shop notes. ".repeat(22_000);
      await pasteText([], `![one.png](app://1) ${prose}`);
      const field = node.querySelector("textarea")!;
      expect(field.value).toContain(prose);
      await act(async () =>
        vi.waitFor(() =>
          expect(node.textContent).toContain("These images were not attached: one.png."),
        ),
      );
      expect(field.value).toBe(`[Image not attached: one.png] ${prose}`);
      expect(mocks.fromFiles).not.toHaveBeenCalled();
    });

    it("reads no image when its large text was deleted before the markers went in", async () => {
      const onReply = render();
      // Nothing is awaited here, so the text is deleted before its read can end.
      const event = pasteEvent([two], `${text} ${"Shop notes. ".repeat(22_000)}`);
      act(() => void node.querySelector("textarea")!.dispatchEvent(event));
      type("Another answer");
      // React shows what the read found only when `act` ends.
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(node.textContent).toContain("These images were not attached: one.png, two.png.");
      });
      expect(mocks.fromFiles).not.toHaveBeenCalled();
      act(() => button("Send answer").click());
      expect(onReply.mock.calls[0][1].custom).toEqual({ answer: "Another answer" });
      expect(onReply.mock.calls[0][1].attachments?.answer ?? []).toEqual([]);
    });

    it("does not stage an image whose marker was deleted while it was read", async () => {
      const read = Promise.withResolvers<Attachment[]>();
      mocks.fromFiles.mockReturnValueOnce(read.promise);
      const onReply = render();
      await pasteText([two]);
      type("Another answer");
      await act(async () => read.resolve([{ ...file, id: "two", name: "two.png" }]));
      expect(node.textContent).toContain("These images were not attached: one.png, two.png.");
      act(() => button("Send answer").click());
      expect(onReply.mock.calls[0][1].custom).toEqual({ answer: "Another answer" });
      expect(onReply.mock.calls[0][1].attachments?.answer ?? []).toEqual([]);
    });

    it("removes and names an image whose marker was deleted while it was saved", async () => {
      const save = Promise.withResolvers<Attachment[]>();
      const attached = { ...file, id: "two", name: "two.png" };
      mocks.fromFiles.mockResolvedValue([attached]);
      mocks.prepare.mockReturnValueOnce(save.promise);
      const onReply = render();
      await pasteText([two]);
      expect(mocks.prepare).toHaveBeenCalledOnce();
      type("Another answer");
      await act(async () => save.resolve([attached]));
      expect(node.textContent).toContain("These images were not attached: one.png, two.png.");
      act(() => button("Send answer").click());
      expect(onReply.mock.calls[0][1].attachments?.answer ?? []).toEqual([]);
      expect(pendingPasteCount()).toBe(0);
    });

    it("keeps a deleted paste's image out of the place of the same paste", async () => {
      const read = Promise.withResolvers<Attachment[]>();
      mocks.fromFiles.mockReturnValueOnce(read.promise);
      const onReply = render();
      await pasteText([two]);
      type("");
      // The field takes no text while the first one is read.
      await pasteText([two]);
      const kept = node.querySelector("textarea")!.value;
      expect(kept).toBe("");
      expect(mocks.fromFiles).toHaveBeenCalledOnce();
      await act(async () => read.resolve([{ ...file, id: "two", name: "two.png" }]));
      expect(node.querySelector("textarea")!.value).toBe(kept);
      expect(node.querySelector("[data-attachment]")).toBeNull();
      type("Another answer");
      act(() => button("Send answer").click());
      expect(onReply.mock.calls[0][1].attachments?.answer ?? []).toEqual([]);
      expect(pendingPasteCount()).toBe(0);
    });

    it("stops dropped text that is too long", () => {
      render();
      type("My answer");
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        value: { types: ["text/plain"], getData: () => "x".repeat(1_000_001) },
      });
      act(() => void node.querySelector("textarea")!.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      expect(node.textContent).toContain("This text is too long to paste");
    });

    it.each([false, true])(
      "stops a paste that is too long and keeps the answer (typed field: %s)",
      async (typed) => {
        prompt.questions[0].preserveCustomWhitespace = typed;
        render();
        type("My answer");
        const event = await pasteText([], "x".repeat(1_000_001));
        expect(event.defaultPrevented).toBe(true);
        expect(node.querySelector("textarea")!.value).toBe("My answer");
        expect(node.textContent).toContain("This text is too long to paste");
      },
    );
  });

  it("uses the shared file-drop read path", async () => {
    render();
    expect(mocks.drop?.enabled).toBe(true);
    await act(async () => mocks.drop!.readDroppedAttachments(async () => [file]));
    expect(mocks.prepare).toHaveBeenCalledWith([file]);
    expect(node.textContent).toContain(file.name);
  });

  it("keeps text and permits retry when attachment preparation fails", async () => {
    render();
    type("Keep this exact answer");
    mocks.prepare.mockRejectedValueOnce(new Error("Attachment storage unavailable"));
    await pick();
    expect(node.textContent).toContain("Attachment storage unavailable");
    expect(node.querySelector("textarea")!.value).toBe("Keep this exact answer");
    expect(button("Attach files").disabled).toBe(false);
    await pick();
    expect(node.textContent).not.toContain("Attachment storage unavailable");
    expect(node.textContent).toContain(file.name);
  });

  it("retains prepared file metadata when the question remounts", async () => {
    render();
    await pick();
    act(() => root.render(null));
    const onReply = render();
    expect(node.textContent).toContain(file.name);
    act(() => button("Send answer").click());
    expect(onReply).toHaveBeenCalledWith(
      prompt.requestId,
      expect.objectContaining({ attachments: { answer: [file] } }),
    );
  });

  it("prevents new files, removal and duplicate submit while sending", async () => {
    const onReply = render();
    await pick();
    act(() => button("Send answer").click());
    expect(button("Attach files").getAttribute("aria-disabled")).toBe("true");
    expect(button(`Remove ${file.name}`)).toBeUndefined();
    expect(mocks.drop?.disabled).toBe(true);
    act(() =>
      node
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it("waits for file preparation before allowing the answer to send", async () => {
    let finish!: (files: Attachment[]) => void;
    mocks.prepare.mockReturnValueOnce(
      new Promise<Attachment[]>((resolve) => {
        finish = resolve;
      }),
    );
    const onReply = render();
    type("Supporting document");
    await pick();
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(button("Attach files").getAttribute("aria-disabled")).toBe("true");
    act(() => button("Attach files").click());
    expect(mocks.pick).toHaveBeenCalledTimes(1);
    expect(button("Send answer").getAttribute("aria-disabled")).toBe("true");
    expect(button("Send answer").getAttribute("aria-description")).toContain(
      "Wait for the current attachments to finish loading",
    );
    act(() =>
      node
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(onReply).not.toHaveBeenCalled();
    await act(async () => finish([file]));
    expect(button("Send answer").getAttribute("aria-disabled")).toBeNull();
    act(() => button("Send answer").click());
    expect(onReply).toHaveBeenCalledWith(
      prompt.requestId,
      expect.objectContaining({
        custom: { answer: "Supporting document" },
        attachments: { answer: [file] },
      }),
    );
  });

  it("preserves typed schema fields by withholding attachment controls", () => {
    prompt.questions[0].preserveCustomWhitespace = true;
    render();
    expect(button("Attach files")).toBeUndefined();
    expect(mocks.drop?.enabled).toBe(false);
  });

  it("explains a missing attachment on step 1 when restored on step 2, and allows repair and submit", async () => {
    prompt = {
      ...prompt,
      questions: [
        {
          id: "q1",
          prompt: "Step one question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
        {
          id: "q2",
          prompt: "Step two question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
      ],
    };
    const missingFile: Attachment = { ...file, id: "missing-1", missing: true };
    writeQuestionDraft(scope, prompt, {
      step: 1,
      answers: { q1: ["__custom__"], q2: ["__custom__"] },
      custom: { q1: "step one text", q2: "step two text" },
      attachments: { q1: [missingFile] },
    });
    const onReply = render();
    expect(node.textContent).toContain("2 / 2");
    expect(node.textContent).toContain(
      "An attachment on step 1 is missing. Remove or re-attach it before sending.",
    );
    expect(button("Send answer").getAttribute("aria-disabled")).toBe("true");
    expect(button("Send answer").getAttribute("aria-description")).toContain(
      "An attachment on step 1 is missing.",
    );

    // Go Back to step 1, remove the missing file, return to step 2, and submit.
    act(() => button("Back").click());
    expect(node.textContent).toContain("1 / 2");
    act(() => button(`Remove ${missingFile.name}`).click());
    act(() => button("Next").click());
    expect(node.textContent).toContain("2 / 2");
    expect(button("Send answer").getAttribute("aria-disabled")).toBeNull();
    act(() => button("Send answer").click());
    expect(onReply).toHaveBeenCalledWith(
      prompt.requestId,
      expect.objectContaining({
        kind: "answered",
        custom: { q1: "step one text", q2: "step two text" },
      }),
    );
  });

  it("lets Back reach a later step with a missing attachment via Next instead of trapping the user", () => {
    prompt = {
      ...prompt,
      questions: [
        {
          id: "q1",
          prompt: "Step one question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
        {
          id: "q2",
          prompt: "Step two question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
      ],
    };
    const missingFile: Attachment = { ...file, id: "missing-2", missing: true };
    writeQuestionDraft(scope, prompt, {
      step: 1,
      answers: { q1: ["__custom__"], q2: ["__custom__"] },
      custom: { q1: "step one text", q2: "step two text" },
      attachments: { q2: [missingFile] },
    });
    const onReply = render();
    expect(node.textContent).toContain("2 / 2");
    expect(button("Send answer").getAttribute("aria-disabled")).toBe("true");

    // Click Back to step 1: step 2's missing attachment must be named, and Next must stay enabled
    // so the user can return to step 2 and repair it.
    act(() => button("Back").click());
    expect(node.textContent).toContain("1 / 2");
    expect(node.textContent).toContain(
      "An attachment on step 2 is missing. Remove or re-attach it before sending.",
    );
    expect(button("Next").getAttribute("aria-disabled")).toBeNull();
    act(() => button("Next").click());
    expect(node.textContent).toContain("2 / 2");
    act(() => button(`Remove ${missingFile.name}`).click());
    act(() => button("Send answer").click());
    expect(onReply).toHaveBeenCalledOnce();
  });

  it("maps recovery list and reconcile failures to safe localized messages with retry and retained text", async () => {
    // 1. Recovery list failure does not leak raw error text, retains draft text, and supports Retry.
    mocks.listDrafts
      .mockRejectedValueOnce(new Error("SQLITE_BUSY: C:\\Users\\secret\\drafts.db"))
      .mockResolvedValueOnce([]);
    writeQuestionDraft(scope, prompt, {
      step: 0,
      answers: { answer: ["__custom__"] },
      custom: { answer: "Keep my typed draft" },
    });
    const onReply = vi.fn();
    await act(async () => {
      root.render(
        createElement(QuestionForm, {
          prompt,
          draftScope: scope,
          parentSessionId: scope,
          sessionId: scope,
          onReply,
        }),
      );
    });
    expect(node.textContent).toContain(
      "Could not restore saved attachments for this question. Your draft is kept. Try again.",
    );
    expect(node.textContent).not.toContain("SQLITE_BUSY");
    expect(node.textContent).not.toContain("C:\\Users\\secret");
    expect(node.querySelector("textarea")!.value).toBe("Keep my typed draft");

    await act(async () => button("Retry").click());
    expect(node.textContent).not.toContain("Could not restore saved attachments");
    expect(node.querySelector("textarea")!.value).toBe("Keep my typed draft");

    // 2. Reconcile failure maps to safe localized message, keeps draft text, and retries cleanly.
    await act(async () => {
      root.render(null);
    });
    const custodyFile = {
      ...file,
      id: "custody-1",
      questionCustody: {
        sessionId: scope,
        scope: questionDraftKey(scope, prompt),
        questionId: questionAttachmentIdentity(prompt, "answer")!,
        operationId: "op-1",
        claimId: "claim-1",
      },
    };
    mocks.reconcile
      .mockRejectedValueOnce(new Error("EACCES: /private/host/attachment/secret.bin"))
      .mockResolvedValueOnce(custodyFile);
    writeQuestionDraft(scope, prompt, {
      step: 0,
      answers: { answer: ["__custom__"] },
      custom: { answer: "Keep my typed draft" },
      attachments: { answer: [custodyFile as never] },
    });
    await act(async () => {
      root.render(
        createElement(QuestionForm, {
          prompt,
          draftScope: scope,
          parentSessionId: scope,
          sessionId: scope,
          onReply,
        }),
      );
    });
    await act(async () => {});
    expect(node.textContent).toContain(
      "Could not verify saved attachments for this question. Your draft is kept. Try again.",
    );
    expect(node.textContent).not.toContain("EACCES");
    expect(node.textContent).not.toContain("/private/host");
    expect(node.querySelector("textarea")!.value).toBe("Keep my typed draft");
    expect(button("Send answer").getAttribute("aria-disabled")).toBe("true");

    await act(async () => button("Retry").click());
    await act(async () => {});
    expect(node.textContent).not.toContain("Could not verify saved attachments");
    expect(button("Send answer").getAttribute("aria-disabled")).toBeNull();
  });

  it("blocks only submit on permanent pending reconcile so Back, Skip and Remove still work and kept text submits", async () => {
    prompt = {
      ...prompt,
      questions: [
        {
          id: "q1",
          prompt: "Step one question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
        {
          id: "q2",
          prompt: "Step two question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
      ],
    };
    const pendingFile = {
      ...file,
      id: "pending-custody-1",
      questionCustody: {
        sessionId: scope,
        scope: questionDraftKey(scope, prompt),
        questionId: questionAttachmentIdentity(prompt, "q2")!,
        operationId: "op-pending",
        claimId: "claim-pending",
      },
    };
    mocks.reconcile.mockRejectedValue(new Error("Attachment record is still pending"));
    mocks.invoke.mockImplementation(async (command: string) =>
      command === "release_question_attachment" ? { state: "released" } : undefined,
    );
    writeQuestionDraft(scope, prompt, {
      step: 1,
      answers: { q1: ["__custom__"], q2: ["__custom__"] },
      custom: { q1: "Keep step one", q2: "Keep step two" },
      attachments: { q2: [pendingFile as never] },
    });
    const onReply = vi.fn();
    await act(async () => {
      root.render(
        createElement(QuestionForm, {
          prompt,
          draftScope: scope,
          parentSessionId: scope,
          sessionId: scope,
          onReply,
        }),
      );
    });
    await act(async () => {});
    expect(node.textContent).toContain(
      "Could not verify saved attachments for this question. Your draft is kept. Try again.",
    );
    expect(button("Send answer").getAttribute("aria-disabled")).toBe("true");
    expect(button("Back").getAttribute("aria-disabled")).toBeNull();
    expect(button("Skip").getAttribute("aria-disabled")).toBeNull();
    expect(button(`Remove ${pendingFile.name}`)).toBeTruthy();

    // Retry fails again because the record stays pending, yet controls remain unlocked.
    await act(async () => button("Retry").click());
    await act(async () => {});
    expect(node.textContent).toContain(
      "Could not verify saved attachments for this question. Your draft is kept. Try again.",
    );
    expect(button("Send answer").getAttribute("aria-disabled")).toBe("true");

    // Back and Next still work while reconcileFailed is active.
    act(() => button("Back").click());
    expect(node.textContent).toContain("1 / 2");
    act(() => button("Next").click());
    expect(node.textContent).toContain("2 / 2");

    // Removing the permanently pending attachment releases it via native layer and unblocks submit.
    await act(async () => button(`Remove ${pendingFile.name}`).click());
    await act(async () => {});
    expect(mocks.invoke).toHaveBeenCalledWith(
      "release_question_attachment",
      expect.objectContaining({
        operationId: "op-pending",
        claimId: "claim-pending",
      }),
    );
    expect(node.textContent).not.toContain("Could not verify saved attachments");
    expect(button("Send answer").getAttribute("aria-disabled")).toBeNull();
    await act(async () => button("Send answer").click());
    expect(onReply).toHaveBeenCalledWith(
      prompt.requestId,
      expect.objectContaining({
        kind: "answered",
        custom: { q1: "Keep step one", q2: "Keep step two" },
      }),
    );
  });

  it("re-verifies step 1's valid file and submits the first answer in one Skip click when step 2 has a permanent pending file", async () => {
    prompt = {
      ...prompt,
      questions: [
        {
          id: "q1",
          prompt: "Step one question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
        {
          id: "q2",
          prompt: "Step two question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
      ],
    };
    const draftKey = questionDraftKey(scope, prompt);
    const validFile = {
      ...file,
      id: "valid-step-1",
      name: "valid.pdf",
      missing: true as const,
      questionCustody: {
        sessionId: scope,
        scope: draftKey,
        questionId: questionAttachmentIdentity(prompt, "q1")!,
        operationId: "op-valid-1",
        claimId: "claim-valid-1",
      },
    };
    const pendingFile = {
      ...file,
      id: "pending-step-2",
      name: "stuck.pdf",
      missing: true as const,
      questionCustody: {
        sessionId: scope,
        scope: draftKey,
        questionId: questionAttachmentIdentity(prompt, "q2")!,
        operationId: "op-pending-2",
        claimId: "claim-pending-2",
      },
    };
    mocks.reconcile.mockImplementation(
      async (candidate: { id: string; path?: string; missing?: true }) => {
        if (candidate.id === pendingFile.id) throw new Error("Attachment record is still pending");
        if (!candidate.missing && candidate.path === "C:/question-files/valid.pdf")
          return candidate;
        return { ...candidate, path: "C:/question-files/valid.pdf", missing: undefined };
      },
    );
    mocks.invoke.mockImplementation(async (command: string) =>
      command === "release_question_attachment"
        ? { state: "released" }
        : command === "retain_question_attachment"
          ? { state: "retained" }
          : undefined,
    );
    writeQuestionDraft(scope, prompt, {
      step: 1,
      answers: { q1: ["__custom__"], q2: ["__custom__"] },
      custom: { q1: "First answer kept", q2: "Skipped step" },
      attachments: { q1: [validFile as never], q2: [pendingFile as never] },
    });
    const onReply = vi.fn();
    await act(async () => {
      root.render(
        createElement(QuestionForm, {
          prompt,
          draftScope: scope,
          parentSessionId: scope,
          sessionId: scope,
          onReply,
        }),
      );
    });
    await act(async () => {});
    expect(node.textContent).toContain(
      "Could not verify saved attachments for this question. Your draft is kept. Try again.",
    );
    expect(button("Send answer").getAttribute("aria-disabled")).toBe("true");

    // One click on Skip releases step 2's pending file, re-verifies step 1's valid file, retains
    // it, and submits step 1's answer immediately.
    await act(async () => button("Skip").click());
    await act(async () => {});
    expect(mocks.invoke).toHaveBeenCalledWith(
      "release_question_attachment",
      expect.objectContaining({ operationId: "op-pending-2", claimId: "claim-pending-2" }),
    );
    expect(mocks.invoke).toHaveBeenCalledWith(
      "retain_question_attachment",
      expect.objectContaining({ operationId: "op-valid-1", claimId: "claim-valid-1" }),
    );
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply).toHaveBeenCalledWith(
      prompt.requestId,
      expect.objectContaining({
        kind: "answered",
        custom: { q1: "First answer kept" },
      }),
    );
  });

  it("verifies step 1's valid file and sends once when Skip is clicked while initial verification is still running", async () => {
    prompt = {
      ...prompt,
      questions: [
        {
          id: "q1",
          prompt: "Step one question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
        {
          id: "q2",
          prompt: "Step two question",
          allowCustom: true,
          multiSelect: false,
          options: [],
        },
      ],
    };
    const draftKey = questionDraftKey(scope, prompt);
    const validFile = {
      ...file,
      id: "valid-in-flight-1",
      name: "valid.pdf",
      missing: true as const,
      questionCustody: {
        sessionId: scope,
        scope: draftKey,
        questionId: questionAttachmentIdentity(prompt, "q1")!,
        operationId: "op-valid-flight-1",
        claimId: "claim-valid-flight-1",
      },
    };
    const pendingFile = {
      ...file,
      id: "pending-in-flight-2",
      name: "stuck.pdf",
      missing: true as const,
      questionCustody: {
        sessionId: scope,
        scope: draftKey,
        questionId: questionAttachmentIdentity(prompt, "q2")!,
        operationId: "op-pending-flight-2",
        claimId: "claim-pending-flight-2",
      },
    };
    let resolveInitialValid!: (value: unknown) => void;
    let rejectInitialPending!: (error: Error) => void;
    let initialValidDeferred = true;
    let initialPendingDeferred = true;
    mocks.reconcile.mockImplementation(
      (candidate: { id: string; path?: string; missing?: true }) => {
        if (candidate.id === pendingFile.id) {
          if (initialPendingDeferred) {
            initialPendingDeferred = false;
            return new Promise((_resolve, reject) => {
              rejectInitialPending = reject;
            });
          }
          return Promise.reject(new Error("Attachment record is still pending"));
        }
        if (initialValidDeferred) {
          initialValidDeferred = false;
          return new Promise((resolve) => {
            resolveInitialValid = resolve;
          });
        }
        if (!candidate.missing && candidate.path === "C:/question-files/valid.pdf") {
          return Promise.resolve(candidate);
        }
        return Promise.resolve({
          ...candidate,
          path: "C:/question-files/valid.pdf",
          missing: undefined,
        });
      },
    );
    mocks.invoke.mockImplementation(async (command: string) =>
      command === "release_question_attachment"
        ? { state: "released" }
        : command === "retain_question_attachment"
          ? { state: "retained" }
          : undefined,
    );
    writeQuestionDraft(scope, prompt, {
      step: 1,
      answers: { q1: ["__custom__"], q2: ["__custom__"] },
      custom: { q1: "First answer during verify", q2: "Skipped step" },
      attachments: { q1: [validFile as never], q2: [pendingFile as never] },
    });
    const onReply = vi.fn();
    await act(async () => {
      root.render(
        createElement(QuestionForm, {
          prompt,
          draftScope: scope,
          parentSessionId: scope,
          sessionId: scope,
          onReply,
        }),
      );
    });
    // Initial verification is still running (no failure banner yet, validFile still has missing=true).
    expect(node.textContent).not.toContain("Could not verify saved attachments");

    // Click Skip while the first verification is still in flight.
    await act(async () => button("Skip").click());
    await act(async () => {});

    // Finish the delayed initial verification promises as well: must still have sent exactly once.
    await act(async () => {
      resolveInitialValid({
        ...validFile,
        path: "C:/question-files/valid.pdf",
        missing: undefined,
      });
      rejectInitialPending(new Error("Attachment record is still pending"));
    });
    await act(async () => {});

    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply).toHaveBeenCalledWith(
      prompt.requestId,
      expect.objectContaining({
        kind: "answered",
        custom: { q1: "First answer during verify" },
      }),
    );
  });
});
