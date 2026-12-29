// @vitest-environment happy-dom
import { queryObjects } from "node:v8";
import { act, createElement, useRef, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { SessionListEntry } from "../../features/sessions/model/sessionFolders";
import {
  flattenSessionList,
  SessionListWindow,
  startsSessionSection,
  type SessionListRow,
  type SessionListVirtualProps,
} from "./sessionListWindow";

const session = (id: string) => ({ id, cwd: "C:\\p", title: id }) as SessionSummary;
const entries = [
  { kind: "pinned", collapsed: false, folders: [], sessions: [session("p1"), session("p2")] },
  { kind: "session", session: session("a") },
  { kind: "session", session: session("b") },
  { kind: "settled", collapsed: false, sessions: [session("s")] },
] as unknown as SessionListEntry[];

describe("flattenSessionList", () => {
  it("starts built-in group rows flush and breaks after Pinned and before Settled", () => {
    const rows = flattenSessionList(entries, false);
    expect(rows.map((row) => (row.kind === "session" ? row.depth : row.kind))).toEqual([
      "group",
      0,
      0,
      0,
      0,
      "group",
      0,
    ]);
    expect(rows.map((_, index) => startsSessionSection(rows, index))).toEqual([
      false,
      false,
      false,
      true,
      false,
      true,
      false,
    ]);
  });

  it("breaks right after a collapsed Pinned header", () => {
    const collapsed = [{ ...entries[0], collapsed: true }, entries[1]] as SessionListEntry[];
    const rows = flattenSessionList(collapsed, false);
    expect(rows.map((_, index) => startsSessionSection(rows, index))).toEqual([false, true]);
  });

  it("assigns deterministic alternating stripe parity per section and folder", () => {
    const folderEntries = [
      { kind: "pinned", collapsed: false, folders: [], sessions: [session("p1"), session("p2")] },
      {
        kind: "folder",
        folder: { id: "f1", name: "One", collapsed: false },
        folders: [],
        sessions: [session("f1a"), session("f1b"), session("f1c")],
        allSessions: [session("f1a"), session("f1b"), session("f1c")],
      },
      {
        kind: "folder",
        folder: { id: "f2", name: "Two", collapsed: true },
        folders: [],
        sessions: [],
        allSessions: [],
      },
      { kind: "session", session: session("u1") },
      { kind: "session", session: session("u2") },
      { kind: "settled", collapsed: false, sessions: [session("s1"), session("s2")] },
    ] as unknown as SessionListEntry[];
    const rows = flattenSessionList(folderEntries, false);
    expect(
      rows.map((row) => [row.key, row.kind === "group" ? null : Boolean(row.stripeAlt)]),
    ).toEqual([
      ["group:pinned", null],
      ["session:p1", false],
      ["session:p2", true],
      ["folder:f1", false],
      ["session:f1a", false],
      ["session:f1b", true],
      ["session:f1c", false],
      ["folder:f2", true],
      ["session:u1", false],
      ["session:u2", true],
      ["group:settled", null],
      ["session:s1", false],
      ["session:s2", true],
    ]);
  });
});

describe("SessionListWindow", () => {
  it("releases the rows of earlier renders while other rows are reused", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const row = (id: string) =>
      flattenSessionList(
        [{ kind: "session", session: session(id) }] as SessionListEntry[],
        false,
      )[0];
    const kept = row("kept");
    class FreshRow {}
    const scrollRef: RefObject<HTMLDivElement | null> = { current: null };
    const renderRow = (item: SessionListRow, props: SessionListVirtualProps) =>
      createElement("li", { key: item.key, ...props }, item.key);
    const root = createRoot(document.createElement("div"));
    const render = () => {
      // The same session with fresh data, as a poll delivers it, beside a row that did not change.
      const fresh = Object.assign(new FreshRow(), row("busy"));
      return act(async () =>
        root.render(
          createElement(SessionListWindow<SessionListRow>, {
            rows: [kept, fresh],
            scrollRef,
            activeKey: null,
            renderRow,
          }),
        ),
      );
    };
    try {
      for (let index = 0; index < 30; index++) await render();
      // Counts what is left after a full collection; React itself keeps the last couple of renders.
      expect(queryObjects(FreshRow, { format: "count" })).toBeLessThan(5);
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it("renders only rows entering the range when the list scrolls", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(56);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    const rows = flattenSessionList(
      Array.from({ length: 200 }, (_, index) => ({
        kind: "session",
        session: session(`s${index}`),
      })) as SessionListEntry[],
      false,
    );
    const offscreen = rows[120];
    const readKey = vi.fn(() => "session:s120");
    Object.defineProperty(offscreen, "key", { get: readKey });
    const renderRow = vi.fn((row: SessionListRow, props: SessionListVirtualProps) =>
      createElement("li", { key: row.key, ...props }, row.key),
    );
    function Window() {
      const scrollRef = useRef<HTMLDivElement>(null);
      return createElement(
        "div",
        { ref: scrollRef, "data-scroller": "" },
        createElement(SessionListWindow<SessionListRow>, {
          rows,
          scrollRef: scrollRef as RefObject<HTMLDivElement | null>,
          activeKey: null,
          activeRowKey: "session:s199",
          renderRow,
        }),
      );
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(createElement(Window)));
      const rendered = () =>
        new Set(
          Array.from(container.querySelectorAll<HTMLElement>("[data-index]"), (row) =>
            Number(row.dataset.index),
          ),
        );
      const before = rendered();
      expect(before.has(0)).toBe(true);
      expect(before.has(199)).toBe(true);
      readKey.mockClear();
      renderRow.mockClear();

      const scroller = container.querySelector<HTMLElement>("[data-scroller]")!;
      scroller.scrollTop = 58 * 6;
      await act(async () => scroller.dispatchEvent(new Event("scroll")));
      const after = rendered();
      expect(after.has(199)).toBe(true);
      expect(readKey).not.toHaveBeenCalled();
      const entered = [...after].filter((index) => !before.has(index));
      expect(entered.length).toBeGreaterThan(0);
      // Rows that stayed in the range keep their element; only the new ones render.
      expect(renderRow.mock.calls.map(([row]) => rows.indexOf(row)).sort((a, b) => a - b)).toEqual(
        entered.sort((a, b) => a - b),
      );
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
