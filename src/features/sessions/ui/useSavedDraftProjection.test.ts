// @vitest-environment happy-dom
import { StrictMode, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  clearComposerDraft,
  composerDraftOf,
  setComposerDraft,
  setComposerDraftSnapshot,
} from "../model/draftCache";
import type { Block } from "../model/session";
import { useSavedDraftProjection } from "./useSavedDraftProjection";
import { Composer } from "./Composer";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []), isTauri: () => false }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => undefined }),
}));
vi.mock("../data/composerDraftStore", async (original) => ({
  ...(await original<typeof import("../data/composerDraftStore")>()),
  composerDraftsLoaded: () => true,
  subscribeComposerDraftLoadState: () => () => {},
}));

const block: Block = {
  id: "saved",
  role: "user",
  text: "saved text",
  draft: true,
  attachments: [
    {
      id: "file",
      name: "file.txt",
      path: "/file.txt",
      kind: "file",
      mimeType: "text/plain",
      size: 5,
    },
  ],
};
const host = document.createElement("div");
let root = createRoot(host);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
function Probe({ sessionId, draft }: { sessionId: string; draft?: Block }) {
  const result = useSavedDraftProjection(sessionId, draft);
  return createElement("div", {
    "data-projected": String(result.projected),
    "data-failed": String(result.failed),
    onClick: result.retry,
  });
}
function ComposerProbe({ sessionId, draft }: { sessionId: string; draft?: Block }) {
  const projection = useSavedDraftProjection(sessionId, draft);
  return projection.projected
    ? createElement(Composer, {
        sessionId,
        focused: false,
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        initialDraft: composerDraftOf(sessionId).text,
        hideTopBar: true,
        onFocus: vi.fn(),
        onCwdChange: vi.fn(),
        onModelChange: vi.fn(),
        onRuntimeModeChange: vi.fn(),
        onSubmit: vi.fn(),
        onDraftChange: vi.fn(),
      })
    : null;
}
afterEach(() => {
  act(() => root.unmount());
  clearComposerDraft("projection-a");
  clearComposerDraft("projection-b");
  root = createRoot(host);
});

it("seeds once across StrictMode replay and remount with exact attachment identity", async () => {
  await act(async () =>
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(Probe, { sessionId: "projection-a", draft: block }),
      ),
    ),
  );
  expect(composerDraftOf("projection-a").text).toBe("saved text");
  expect(composerDraftOf("projection-a").attachments).toEqual(block.attachments);
  expect(host.firstElementChild?.getAttribute("data-projected")).toBe("true");
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-b", draft: block })),
  );
  expect(composerDraftOf("projection-b").text).toBe("saved text");
});

it("mounts the editor with the projected text and preserves subsequent typing", async () => {
  await act(async () =>
    root.render(createElement(ComposerProbe, { sessionId: "projection-a", draft: block })),
  );
  const input = host.querySelector("textarea")!;
  expect(input.value).toBe("saved text");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "new text",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    root.render(createElement(ComposerProbe, { sessionId: "projection-a", draft: block })),
  );
  expect(input.value).toBe("new text");
});

it("keeps newer input and attachments instead of replacing them", async () => {
  const newer = { text: "newer", mcpTags: [], attachments: block.attachments ?? [] };
  setComposerDraftSnapshot("projection-a", newer);
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-a", draft: block })),
  );
  expect(composerDraftOf("projection-a").text).toBe("newer");
  expect(composerDraftOf("projection-a").attachments).toBe(newer.attachments);
  expect(host.firstElementChild?.getAttribute("data-projected")).toBe("false");
});

it("ends the tie when the box is emptied, and then neither refills nor sends the draft", async () => {
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-a", draft: block })),
  );
  setComposerDraftSnapshot("projection-a", {
    text: "",
    mcpTags: [],
    attachments: [],
  });
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-b", draft: block })),
  );
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-a", draft: block })),
  );
  expect(composerDraftOf("projection-a").text).toBe("");
  // The draft shows in the conversation again, also after something else is typed.
  expect(host.firstElementChild?.getAttribute("data-projected")).toBe("false");
  await act(async () => setComposerDraft("projection-a", "another message"));
  expect(host.firstElementChild?.getAttribute("data-projected")).toBe("false");
});

it.each([
  { ...block, text: "changed" },
  { ...block, attachments: [{ ...block.attachments![0], id: "other" }] },
  { ...block, attachments: [{ ...block.attachments![0], size: 6 }] },
  { ...block, attachments: [] },
])("does not associate edited input with a changed source", async (changed) => {
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-a", draft: block })),
  );
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-a", draft: changed })),
  );
  expect(host.firstElementChild?.getAttribute("data-projected")).toBe("false");
  expect(composerDraftOf("projection-a").attachments[0].path).toBe("/file.txt");
});

it("knows the Host's copy of a draft saved here, which has no path and no bytes", async () => {
  const saved = { ...block, attachments: [{ ...block.attachments![0], data: "bytes" }] };
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-a", draft: saved })),
  );
  const { path: _path, data: _data, ...hostFile } = saved.attachments[0];
  await act(async () =>
    root.render(
      createElement(Probe, {
        sessionId: "projection-a",
        draft: { ...saved, attachments: [hostFile] },
      }),
    ),
  );
  expect(host.firstElementChild?.getAttribute("data-projected")).toBe("true");
  expect(composerDraftOf("projection-a").attachments[0]).toMatchObject({ path: "/file.txt" });
});

it("puts a new saved draft into an empty composer that held an earlier one", async () => {
  setComposerDraftSnapshot("projection-a", {
    text: "",
    mcpTags: [],
    attachments: [],
    sourceDraftId: "other",
  });
  await act(async () =>
    root.render(createElement(Probe, { sessionId: "projection-a", draft: block })),
  );
  expect(composerDraftOf("projection-a")).toMatchObject({
    text: "saved text",
    sourceDraftId: "saved",
  });
  expect(host.firstElementChild?.getAttribute("data-projected")).toBe("true");
});

it("follows other text once it is gone, hands the text over once, and waits while held", async () => {
  const onProject = vi.fn();
  function Held({ hold }: { hold: boolean }) {
    const result = useSavedDraftProjection("projection-a", block, hold, onProject);
    return createElement("div", { "data-projected": String(result.projected) });
  }
  const projected = () => host.firstElementChild?.getAttribute("data-projected");
  const render = (hold: boolean) => act(async () => root.render(createElement(Held, { hold })));
  const newer = { text: "newer", mcpTags: [], attachments: [] };
  setComposerDraftSnapshot("projection-a", newer);
  await render(true);
  await act(async () => setComposerDraftSnapshot("projection-a", { ...newer, text: "" }));
  // A turn runs: the saved text stays in its own turn.
  expect(projected()).toBe("false");
  expect(composerDraftOf("projection-a").text).toBe("");
  await render(false);
  expect(projected()).toBe("true");
  expect(onProject).toHaveBeenCalledExactlyOnceWith(block);
  // It is recognized while held, so it never shows twice.
  await render(true);
  expect(projected()).toBe("true");
  expect(onProject).toHaveBeenCalledTimes(1);
});
