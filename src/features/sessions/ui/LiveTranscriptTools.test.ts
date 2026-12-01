// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Block } from "../model/session";
import { SessionPane, type SessionPaneProps } from "./SessionPane";

type Tool = { renders: number; blocks: Block[]; setLive: (live: boolean) => void };
const tools = vi.hoisted((): { find: Tool; outline: Tool } => ({
  find: { renders: 0, blocks: [], setLive: () => {} },
  outline: { renders: 0, blocks: [], setLive: () => {} },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => [], isTauri: () => false }));
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostRequest: async () => ({ drafts: [] }),
}));
// Every chat is Host-backed, and its connection rebuilds the callbacks with each streamed frame.
vi.mock("../../connections/public/RemoteSession", () => ({
  RemoteSession: ({ shell, render }: { shell: unknown; render: (overrides: object) => unknown }) =>
    render({
      session: shell,
      remoteSession: true,
      onLoadRemoteHistory: () => {},
      onLoadRemoteBlock: () => {},
    }),
}));
vi.mock("./TranscriptFind", async () => {
  const { memo } = await import("react");
  return {
    TranscriptFind: memo((props: { blocks: Block[]; onSearchingChange: Tool["setLive"] }) => {
      tools.find.renders++;
      tools.find.blocks = props.blocks;
      tools.find.setLive = props.onSearchingChange;
      return null;
    }),
  };
});
vi.mock("./PromptOutline", async () => {
  const { memo } = await import("react");
  return {
    PromptOutline: memo((props: { blocks: Block[]; onOpenChange: Tool["setLive"] }) => {
      tools.outline.renders++;
      tools.outline.blocks = props.blocks;
      tools.outline.setLive = props.onOpenChange;
      return null;
    }),
  };
});

const id = "streaming-pane";
const noop = () => {};
let root: Root;
let container: HTMLDivElement;

const base = newSession("codex", "/fixture", "");
const prompt: Block = { id: "u1", role: "user", text: "Go" };
const stream = (text: string) =>
  act(async () =>
    root.render(
      createElement(SessionPane, {
        onFocus: noop,
        onClose: noop,
        onSubmit: noop,
        onStop: noop,
        onOpenFile: noop,
        session: {
          ...base,
          id,
          busy: true,
          blocks: [prompt, { id: "a1", role: "assistant", text, streaming: true }],
        },
        visible: true,
        focused: false,
        inSplit: false,
        composerFocused: false,
        recents: [],
      } as unknown as SessionPaneProps),
    ),
  );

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

it.each(["find", "outline"] as const)(
  "%s stays idle while a Host-backed chat streams, and reads its text while in use",
  async (name) => {
    const tool = tools[name];
    await stream("One");
    await stream("One two");
    const atRest = tool.renders;
    expect(atRest).toBeGreaterThan(0);
    for (const text of ["One two three", "One two three four"]) await stream(text);
    expect(tool.renders).toBe(atRest);

    await act(async () => tool.setLive(true));
    expect(tool.blocks.at(-1)?.text).toBe("One two three four");
    await stream("One two three four five");
    expect(tool.blocks.at(-1)?.text).toBe("One two three four five");
  },
);
