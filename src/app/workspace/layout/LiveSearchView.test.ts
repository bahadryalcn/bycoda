// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { useSearchActions, type SearchActionDeps } from "../actions/useSearchActions";
import { TitleBarSearch } from "../../shell/TitleBarLead";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LiveSearchView } from "./LiveSearchView";
import { resetSessionsStore, setSessions } from "../../../features/sessions/model/sessionsStore";
import type { Session } from "../../../features/sessions/model/session";
import { NOTHING_LOCKED } from "../../../features/group-lock/model/lockState";

const rendered = vi.hoisted(() => vi.fn());
vi.mock("../../shell/WindowControls", () => ({ WindowControls: () => null }));
vi.mock("../surfaces/lazySurfaces", () => ({
  preloadToolSurface: vi.fn(),
  SearchView: (props: { sessions: Session[] }) => {
    rendered(props.sessions);
    return null;
  },
}));
it("keeps the search button busy until the dialog is ready and cancels on Escape", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const pending = new Promise<never>(() => {});
  rendered.mockImplementation(() => {
    throw pending;
  });
  const deps = {
    setSearchViewOpen: vi.fn(),
    setFilePickerOpen: vi.fn(),
    setSearchViewFocusToken: vi.fn(),
  } as unknown as SearchActionDeps;
  function Workspace() {
    const search = useSearchActions(deps);
    return createElement(
      "div",
      null,
      createElement(TitleBarSearch, {
        active: false,
        pending: search.searchPending,
        onClick: search.onOpenSearch,
      }),
      createElement(LiveSearchView, {
        open: search.searchDialogOpen,
        presentation: "dialog",
        onClose: search.onLeaveSearch,
        lockSnapshot: NOTHING_LOCKED,
      } as unknown as ComponentProps<typeof LiveSearchView>),
    );
  }
  try {
    await act(async () => root.render(createElement(Workspace)));
    const button = node.querySelector<HTMLButtonElement>("[data-title-search]")!;
    await act(async () => button.click());
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(button.hasAttribute("aria-busy")).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    rendered.mockReset();
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it("loads the search page without temporary workspace controls", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  rendered.mockImplementation(() => {
    throw new Promise<never>(() => {});
  });
  try {
    await act(async () =>
      root.render(
        createElement(LiveSearchView, {
          presentation: "page",
          open: true,
          besideRail: true,
          onClose: vi.fn(),
          lockSnapshot: NOTHING_LOCKED,
        } as unknown as ComponentProps<typeof LiveSearchView>),
      ),
    );
    expect(document.body.textContent).not.toContain("Back to workspace");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(node.querySelector("[data-loading-card]")).toBeTruthy();
    expect(node.querySelector("[data-loading-card] [data-content]")).toBeNull();
  } finally {
    rendered.mockReset();
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps search stable during streamed prose and adopts its text when the turn settles", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetSessionsStore([
    {
      id: "one",
      cwd: "/p",
      blocks: [{ id: "a", role: "assistant", text: "a", streaming: true }],
    } as Session,
  ]);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      root.render(
        createElement(LiveSearchView, {
          open: true,
          lockSnapshot: NOTHING_LOCKED,
        } as ComponentProps<typeof LiveSearchView>),
      ),
    );
    rendered.mockClear();
    await act(async () =>
      setSessions((items) => [
        { ...items[0], blocks: [{ ...items[0].blocks[0], text: "ab" }] } as Session,
      ]),
    );
    expect(rendered).not.toHaveBeenCalled();
    await act(async () =>
      setSessions((items) => [
        { ...items[0], blocks: [{ ...items[0].blocks[0], streaming: false }] } as Session,
      ]),
    );
    expect(rendered).toHaveBeenCalledOnce();
    expect(rendered.mock.lastCall![0][0].blocks[0].text).toBe("ab");
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});

it("hides delegated advisors and subagents from live search", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const parent = (kind: string) =>
    JSON.stringify({ parentSessionId: "p", runId: kind, kind, model: "m", startedAt: 1 });
  resetSessionsStore([
    { id: "p", cwd: "/p", blocks: [], modelSettings: {} } as Session,
    {
      id: "a",
      cwd: "/p",
      blocks: [],
      modelSettings: { delegationParent: parent("advisor") },
    } as Session,
    {
      id: "s",
      cwd: "/p",
      blocks: [],
      modelSettings: { delegationParent: parent("subagent") },
    } as Session,
  ]);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      root.render(
        createElement(LiveSearchView, {
          open: true,
          lockSnapshot: NOTHING_LOCKED,
        } as ComponentProps<typeof LiveSearchView>),
      ),
    );
    expect(rendered.mock.lastCall![0].map((session: Session) => session.id)).toEqual(["p"]);
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});
