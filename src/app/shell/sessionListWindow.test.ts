// @vitest-environment happy-dom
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
});

describe("SessionListWindow", () => {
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
      renderRow.mockClear();

      const scroller = container.querySelector<HTMLElement>("[data-scroller]")!;
      scroller.scrollTop = 58 * 6;
      await act(async () => scroller.dispatchEvent(new Event("scroll")));
      const after = rendered();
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
