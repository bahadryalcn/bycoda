// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "./session";
import {
  getShellSessions,
  isMeterOnlyChange,
  resetSessionsStore,
  setSessions,
  useWorkspaceSessions,
} from "./sessionsStore";

function session(id: string, overrides: Partial<Session> = {}): Session {
  return { id, title: id, cwd: "/p", busy: true, blocks: [], ...overrides } as Session;
}

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const seen: Session[][] = [];
  function Workspace() {
    seen.push(useWorkspaceSessions());
    return null;
  }
  act(() => root.render(createElement(Workspace)));
  return { seen, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
  resetSessionsStore([session("visible"), session("hidden")]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("treats usage and context readings as meter-only and everything else as a change", () => {
  const a = [session("a"), session("b")];
  expect(isMeterOnlyChange(a, a)).toBe(true);
  expect(isMeterOnlyChange(a, [{ ...a[0], context: { used: 10 } } as Session, a[1]])).toBe(true);
  expect(isMeterOnlyChange(a, [a[0], { ...a[1], usage: { costUsd: 1 } } as Session])).toBe(true);
  expect(isMeterOnlyChange(a, [{ ...a[0], busy: false }, a[1]])).toBe(false);
  expect(
    isMeterOnlyChange(a, [{ ...a[0], context: { used: 1 }, title: "x" } as Session, a[1]]),
  ).toBe(false);
  expect(isMeterOnlyChange(a, [a[1], a[0]])).toBe(false);
  expect(isMeterOnlyChange(a, [a[0]])).toBe(false);
});

it("a meter reading on a hidden session does not re-render Workspace; a status change does", () => {
  const view = mount();
  const renders = view.seen.length;

  act(() => {
    setSessions((current) =>
      current.map((entry) =>
        entry.id === "hidden" ? ({ ...entry, context: { used: 500 } } as Session) : entry,
      ),
    );
  });
  act(() => {
    setSessions((current) =>
      current.map((entry) =>
        entry.id === "hidden" ? ({ ...entry, usage: { costUsd: 0.5 } } as Session) : entry,
      ),
    );
  });
  expect(view.seen).toHaveLength(renders);
  // Hidden panes and other shell readers still receive the reading.
  expect(getShellSessions()[1].context).toEqual({ used: 500 });

  act(() => {
    setSessions((current) =>
      current.map((entry) => (entry.id === "hidden" ? { ...entry, busy: false } : entry)),
    );
  });
  expect(view.seen).toHaveLength(renders + 1);
  const latest = view.seen[view.seen.length - 1][1];
  expect(latest.busy).toBe(false);
  expect(latest.context).toEqual({ used: 500 });
  expect(latest.usage).toEqual({ costUsd: 0.5 });
  view.unmount();
});
