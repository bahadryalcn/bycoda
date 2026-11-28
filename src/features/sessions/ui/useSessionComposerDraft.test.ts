// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getComposerDraft, setComposerDraft } from "../model/draftCache";
import { useSessionComposerDraft } from "./useSessionComposerDraft";

type Draft = ReturnType<typeof useSessionComposerDraft>;

let root: Root;
let host: HTMLElement;
let current: Draft;
let renders: number;
const touched = new Set<string>();

function mount(prepareHistory?: (id: string) => Promise<boolean>) {
  function Probe({
    sessionId,
    revision,
    composerMount,
  }: {
    sessionId: string;
    revision?: number;
    composerMount?: string;
  }) {
    renders += 1;
    current = useSessionComposerDraft(sessionId, revision, prepareHistory, composerMount);
    return createElement("output", null, `${current.present}:${current.initialDraft ?? ""}`);
  }
  return {
    render: (sessionId: string, revision?: number, composerMount?: string) =>
      act(async () => root.render(createElement(Probe, { sessionId, revision, composerMount }))),
  };
}

it("starts partial history preparation once on an edit, before send, including after switching sessions", async () => {
  const prepare = vi.fn(async (_id: string) => true);
  const view = mount(prepare);
  seed("draft-tail", "saved");
  await view.render("draft-tail", 1);
  await act(async () => current.change("saved"));
  expect(prepare).not.toHaveBeenCalled();
  await act(async () => current.change(""));
  await act(async () => current.change("new reply"));
  await act(async () => current.change("new reply!"));
  expect(prepare.mock.calls).toEqual([["draft-tail", "prefetch"]]);
  await view.render("complete");
  await act(async () => current.change("another reply"));
  await view.render("other-tail", 1);
  await act(async () => current.change("next"));
  await view.render("other-tail", 2);
  await act(async () => current.change("next revision"));
  expect(prepare.mock.calls).toEqual([
    ["draft-tail", "prefetch"],
    ["other-tail", "prefetch"],
    ["other-tail", "prefetch"],
  ]);
});

function seed(sessionId: string, text: string) {
  touched.add(sessionId);
  setComposerDraft(sessionId, text);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  renders = 0;
});

afterEach(() => {
  act(() => root.unmount());
  for (const id of touched) setComposerDraft(id, "");
  touched.clear();
  vi.unstubAllGlobals();
});

it("restores the cache once, commits edits and never reintroduces a consumed seed", async () => {
  const sessionId = "parent-draft-echo-regression";
  seed(sessionId, "Restored draft 👩🏽‍💻");
  const view = mount();
  await view.render(sessionId);
  expect(current.initialDraft).toBe("Restored draft 👩🏽‍💻");
  expect(current.present).toBe(true);
  expect(current.text()).toBe("Restored draft 👩🏽‍💻");
  await act(async () => current.change("New unsent text"));
  expect(current.text()).toBe("New unsent text");
  expect(current.initialDraft).toBeUndefined();
  await act(async () => current.change(""));
  // An emptied draft is still a draft the user owns, not a fresh seedable session.
  expect(current.present).toBe(true);
  expect(current.text()).toBe("");
  expect(current.initialDraft).toBeUndefined();
  await view.render(sessionId);
  expect(current.initialDraft).toBeUndefined();
  // The existing parent publisher still owns cache writes and admission.
  expect(getComposerDraft(sessionId)).toBe("Restored draft 👩🏽‍💻");
});

it("keeps the parent idle while typing: only the first edit renders, later keystrokes bail out", async () => {
  const sessionId = "parent-draft-typing-idle";
  seed(sessionId, "restored");
  const view = mount();
  await view.render(sessionId);
  await act(async () => current.change("restored!"));
  const afterFirstEdit = renders;
  const text = "a longer unsent message, typed one character at a time 👩🏽‍💻";
  for (let end = 1; end <= text.length; end += 1) {
    await act(async () => current.change(text.slice(0, end)));
    expect(current.text()).toBe(text.slice(0, end));
  }
  // React re-runs the component once before it bails out of the first no-op update; later
  // keystrokes then render nothing, so 60 keystrokes cost at most that one extra render.
  expect(renders).toBeLessThanOrEqual(afterFirstEdit + 1);
  expect(current.initialDraft).toBeUndefined();
});

it("offers the latest text again when a blank chat's composer moves from the hero to the dock", async () => {
  const sessionId = "parent-draft-composer-remount";
  const view = mount();
  await view.render(sessionId, undefined, "hero");
  // The pane writes each edit to the cache as well as to this hook.
  touched.add(sessionId);
  await act(async () => current.change("typed before opening a file"));
  setComposerDraft(sessionId, "typed before opening a file");
  expect(current.initialDraft).toBeUndefined();
  // Opening a file splits the pane, so the composer remounts in the dock.
  await view.render(sessionId, undefined, "dock");
  expect(current.present).toBe(true);
  expect(current.initialDraft).toBe("typed before opening a file");
  await act(async () => current.change("typed before opening a file!"));
  expect(current.initialDraft).toBeUndefined();
  // Sending leaves the blank state: the sent text is not offered to the next composer.
  await view.render(sessionId, undefined, undefined);
  expect(current.initialDraft).toBeUndefined();
});

it("reports no draft for a session that never had one, then present after the first edit", async () => {
  const sessionId = "parent-draft-never-had-one";
  const view = mount();
  await view.render(sessionId);
  expect(current.present).toBe(false);
  expect(current.initialDraft).toBeUndefined();
  expect(current.text()).toBeUndefined();
  await act(async () => current.change("x"));
  expect(current.present).toBe(true);
  await act(async () => current.change("xy"));
  expect(current.present).toBe(true);
});

it("a reused pane takes the next session's cache and never the previous session's text or seed", async () => {
  const first = "parent-draft-switch-a";
  const second = "parent-draft-switch-b";
  const third = "parent-draft-switch-c";
  seed(first, "first restored");
  seed(second, "second restored");
  const view = mount();
  await view.render(first);
  await act(async () => current.change("first edited"));
  expect(current.text()).toBe("first edited");
  await view.render(second);
  expect(current.present).toBe(true);
  expect(current.initialDraft).toBe("second restored");
  expect(current.text()).toBe("second restored");
  await view.render(third);
  expect(current.present).toBe(false);
  expect(current.initialDraft).toBeUndefined();
  expect(current.text()).toBeUndefined();
  await act(async () => current.change("third edited"));
  await view.render(first);
  // Returning to a session reads its own cache, not the edit another session made.
  expect(current.text()).toBe("first restored");
  expect(current.initialDraft).toBe("first restored");
});
