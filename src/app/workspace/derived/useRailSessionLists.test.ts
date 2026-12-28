// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Session } from "../../../features/sessions/model/session";
import { newTab } from "../../../features/workspace/model/layout";
import { useRailSessionLists, type RailSessionLists } from "./useRailSessionLists";

const titleTab = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../helpers/tabHelpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../helpers/tabHelpers")>();
  return {
    ...actual,
    toTitleTab: (...args: Parameters<typeof actual.toTitleTab>) => {
      titleTab.calls += 1;
      return actual.toTitleTab(...args);
    },
  };
});

function session(id: string, text = "hi"): Session {
  return {
    id,
    cwd: "/repo",
    title: id,
    harness: "claude",
    model: "m",
    blocks: [{ id: `${id}-u`, role: "user", text, startedAt: 1_000 }],
  } as unknown as Session;
}

it("rebuilds only what changed when sessions or unrelated App state update", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const tab = newTab("a");
  const tabProjectsRef = { current: new Map<string, string>() };
  const stable = {
    unseenFinishedIds: new Set<string>(),
    sessionWaits: new Map(),
    unopenedRemote: [],
    unopenedLocal: [],
    hostUnseenFinishedIds: new Set<string>(),
    history: [],
    deckProjectTabs: [tab],
    dirtyFiles: new Set<string>(),
    pendingWindowMoves: {},
    windowTransferPending: false,
    movingWindows: new Set<string>(),
    tabProjectsRef,
  };
  let result!: RailSessionLists;
  function Harness(props: { sessions: Session[]; history: unknown[]; unopenedLocal?: unknown[] }) {
    result = useRailSessionLists({ ...stable, ...props } as never);
    return null;
  }
  const a = session("a");
  const b = session("b");
  const sessions = [a, b];
  try {
    await act(async () => root.render(createElement(Harness, { sessions, history: [] })));
    const first = result;
    const calls = titleTab.calls;

    // Unrelated App state (history) changes: no title-tab rebuild, same rail list.
    await act(async () =>
      root.render(createElement(Harness, { sessions, history: [{ id: "h" }] })),
    );
    expect(titleTab.calls).toBe(calls);
    expect(result.railLiveSessions).toBe(first.railLiveSessions);
    expect(result.titleTabs).toBe(first.titleTabs);

    // One session changes: the others keep their rail entries.
    const b2 = session("b", "changed");
    b2.title = "renamed";
    await act(async () =>
      root.render(createElement(Harness, { sessions: [a, b2], history: [{ id: "h" }] })),
    );
    expect(result.railLiveSessions.map((info) => info.title)).toEqual(["a", "renamed"]);
    expect(result.railLiveSessions[0]).toBe(first.railLiveSessions[0]);

    // Sessions only the Host runs join the rail while they work; idle ones come from history.
    const row = (id: string, status: string) => ({
      project: "/repo",
      fresh: true,
      session: { id, title: id, harness: "claude", status, updatedAt: 1 },
    });
    const unopenedLocal = [row("host-working", "running"), row("host-idle", "idle")];
    await act(async () =>
      root.render(createElement(Harness, { sessions: [a], history: [], unopenedLocal })),
    );
    expect(result.railLiveSessions.map((info) => info.id)).toEqual(["a", "host-working"]);
    expect(result.railLiveSessions[1]).toMatchObject({ status: "working", cwd: "/repo" });

    // A change in an open session does not go through the listed rows again.
    let reads = 0;
    const counted = unopenedLocal.map(({ session: listed, ...rest }) => ({
      ...rest,
      get session() {
        reads += 1;
        return listed;
      },
    }));
    const show = (open: Session) =>
      act(async () =>
        root.render(
          createElement(Harness, { sessions: [open], history: [], unopenedLocal: counted }),
        ),
      );
    await show(a);
    reads = 0;
    await show(session("a", "changed again"));
    expect(reads).toBe(0);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
