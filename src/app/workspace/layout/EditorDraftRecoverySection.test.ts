// @vitest-environment happy-dom
import { openSelect, selectTrigger } from "../../../shared/ui/Select.test-support";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorDraftRecoveryMetadata } from "../../../features/files/data/editorDraftRecovery";
import { EditorDraftRecoverySection } from "./EditorDraftRecoverySection";
import type { useEditorDraftRecovery } from "../files/useEditorDraftRecovery";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const digest = (seed: string) => seed.repeat(64).slice(0, 64);
function row(name: string, unsaved: boolean, updatedAt = 1): EditorDraftRecoveryMetadata {
  return {
    ownerId: digest("a"),
    documentId: name,
    revision: 1,
    payloadDigest: digest("b"),
    path: `/work/${name}`,
    windowLabel: "main",
    state: "retained",
    serializedTextDigest: digest(unsaved ? "c" : "d"),
    baselineDigest: digest("d"),
    updatedAt,
  } as unknown as EditorDraftRecoveryMetadata;
}
const recovery = {
  loading: false,
  error: null,
  pendingKeys: new Set<string>(),
  errors: new Set<string>(),
  refresh: async () => {},
  restore: async () => {},
} as unknown as ReturnType<typeof useEditorDraftRecovery>;

async function render(records: EditorDraftRecoveryMetadata[]) {
  await act(async () =>
    root.render(createElement(EditorDraftRecoverySection, { recovery, records })),
  );
}
const many = (count: number) =>
  Array.from({ length: count }, (_, index) => row(`file-${index}.ts`, true, index + 1));
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

// Issue #776: the counts live on the segmented control only; no static line repeats them.
describe("file recovery pane summaries", () => {
  it("shows counts once on the segmented control and has no live status line while unfiltered", async () => {
    await render([row("a.ts", true), row("b.ts", false)]);
    expect(container.querySelector(".recovery-status")).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.textContent).not.toMatch(/unsaved drafts · /);
    const trigger = selectTrigger(container, "File recovery filters");
    expect(trigger.textContent).toContain("Unsaved drafts");
    expect((await openSelect(trigger)).map((option) => option.textContent).join(" ")).toContain(
      "All copies",
    );
  });

  it("uses one label per landmark and a placeholder that adds information", async () => {
    // The filter field appears only once the list is long enough to need it.
    await render([row("a.ts", true)]);
    expect(container.querySelector("input")).toBeNull();
    await render(many(9));
    // Per-row actions repeat by design; landmarks and fields carry one label each.
    const labels = [...container.querySelectorAll("[aria-label]:not(button, [role='img'])")].map(
      (node) => node.getAttribute("aria-label"),
    );
    expect(new Set(labels).size).toBe(labels.length);
    const search = container.querySelector("input")!;
    expect(search.getAttribute("aria-label")).not.toBe(search.getAttribute("placeholder"));
    expect(search.getAttribute("placeholder")).toBe("Filter by file name or window");
  });

  it("names the window of a copy, and nothing for a copy the Host keeps", async () => {
    const ofHost = { ...row("b.ts", true), windowLabel: "host" };
    await render([row("a.ts", true, 2), ofHost]);
    const [named, plain] = [...container.querySelectorAll("li")].map((item) => item.textContent);
    expect(named).toContain("main · ");
    expect(plain).not.toContain("host");
    expect(plain).not.toContain(" · ");
  });

  it("lets the narrowed list and its empty state report a filter, with no extra status line", async () => {
    await render([row("alpha.ts", true), ...many(8)]);
    expect(container.querySelectorAll("li")).toHaveLength(9);
    await type(container.querySelector("input")!, "alpha");
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(container.querySelector(".recovery-status")).toBeNull();
    await type(container.querySelector("input")!, "zzz");
    expect(container.textContent).toContain("No matching file copies");
    await type(container.querySelector("input")!, "");
    expect(container.querySelectorAll("li")).toHaveLength(9);
  });

  it("manages hidden copies behind an explicit toggle and confirms permanent deletion", async () => {
    const hiddenCopy = row("abandoned.ts", true, 5);
    const refreshHidden = vi.fn(async () => {});
    const remove = vi.fn(async () => {});
    const fullRecovery = {
      ...recovery,
      hiddenRecords: [hiddenCopy],
      hiddenLoading: false,
      hiddenError: null,
      refreshHidden,
      remove,
    } as unknown as ReturnType<typeof useEditorDraftRecovery>;

    await act(async () =>
      root.render(
        createElement(EditorDraftRecoverySection, {
          recovery: fullRecovery,
          records: [row("visible.ts", true, 2)],
        }),
      ),
    );
    expect(container.textContent).toContain("visible.ts");
    expect(container.textContent).not.toContain("abandoned.ts");

    const toggle = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Hidden copies",
    )!;
    await act(async () => toggle.click());
    expect(refreshHidden).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("abandoned.ts");
    expect(container.textContent).not.toContain("visible.ts");

    const deleteButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete permanently"]',
    )!;
    await act(async () => deleteButton.click());
    expect(document.body.textContent).toContain("Delete hidden recovery copy?");
    const confirmDelete = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Delete permanently",
    )!;
    await act(async () => confirmDelete.click());
    expect(remove).toHaveBeenCalledWith(hiddenCopy);
  });

  it("renders translated capacity, preparation, and inventory error guidance with accessible manual retry", async () => {
    const capRow = row("cap.ts", true, 3);
    const timeoutRow = row("timeout.ts", true, 2);
    const refresh = vi.fn(async () => {});
    const restore = vi.fn(async () => {});
    const capKey = JSON.stringify([
      capRow.ownerId,
      capRow.documentId,
      capRow.revision,
      capRow.payloadDigest,
    ]);
    const timeoutKey = JSON.stringify([
      timeoutRow.ownerId,
      timeoutRow.documentId,
      timeoutRow.revision,
      timeoutRow.payloadDigest,
    ]);
    const typedRecovery = {
      ...recovery,
      error: "invalid-response",
      errors: new Set([capKey, timeoutKey]),
      errorReasons: new Map([
        [capKey, "capacity"],
        [timeoutKey, "deadline"],
      ]),
      refresh,
      restore,
    } as unknown as ReturnType<typeof useEditorDraftRecovery>;

    await act(async () =>
      root.render(
        createElement(EditorDraftRecoverySection, {
          recovery: typedRecovery,
          records: [capRow, timeoutRow],
        }),
      ),
    );

    expect(container.textContent).toContain("The recovery list response could not be read.");
    expect(container.textContent).toContain("Too many recovered drafts are open.");
    expect(container.textContent).toContain("Opening this copy timed out.");
    expect(container.textContent).not.toContain("invalid-response");

    const retryRowButtons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Retry opening copy"]',
    );
    expect(retryRowButtons).toHaveLength(2);
    await act(async () => retryRowButtons[0]!.click());
    expect(restore).toHaveBeenCalledWith(capRow);

    const refreshButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Refresh copies"]',
    )!;
    await act(async () => refreshButton.click());
    expect(refresh).toHaveBeenCalled();
  });

  it("shows distinct guidance for busy-queue and memory limits without telling the user to close tabs when busy", async () => {
    const busyRow = row("busy.ts", true, 3);
    const memRow = row("mem.ts", true, 2);
    const busyKey = JSON.stringify([
      busyRow.ownerId,
      busyRow.documentId,
      busyRow.revision,
      busyRow.payloadDigest,
    ]);
    const memKey = JSON.stringify([
      memRow.ownerId,
      memRow.documentId,
      memRow.revision,
      memRow.payloadDigest,
    ]);
    const typedRecovery = {
      ...recovery,
      errors: new Set([busyKey, memKey]),
      errorReasons: new Map([
        [busyKey, "busy-queue"],
        [memKey, "memory"],
      ]),
    } as unknown as ReturnType<typeof useEditorDraftRecovery>;

    await act(async () =>
      root.render(
        createElement(EditorDraftRecoverySection, {
          recovery: typedRecovery,
          records: [busyRow, memRow],
        }),
      ),
    );

    expect(container.textContent).toContain(
      "Too many recovery operations are running at once. Wait a moment and try again.",
    );
    expect(container.textContent).toContain("Not enough recovery memory is available right now.");
    expect(container.textContent).not.toContain("Too many recovered drafts are open.");
  });
});
