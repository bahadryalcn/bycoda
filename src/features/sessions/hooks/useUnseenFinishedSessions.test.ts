// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newSession, type Session } from "../model/session";
import { useUnseenFinishedSessions } from "./useUnseenFinishedSessions";

it("lets the Host's mark decide over what this window saw", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const session = (id: string): Session => ({
    ...newSession("claude", "/shop"),
    id,
    blocks: [{ id: `${id}-u`, role: "user", text: "go" }],
  });
  let sessions = ["here", "elsewhere", "active"].map(session);
  let unseen!: ReadonlySet<string>;
  function Probe({
    busy,
    mark,
  }: {
    busy: ReadonlySet<string>;
    mark?: (id: string) => boolean | undefined;
  }) {
    unseen = useUnseenFinishedSessions(sessions, busy, "active", mark);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = async (busy: string[], marks: Record<string, boolean>) => {
    const props = { busy: new Set(busy), mark: (id: string) => marks[id] };
    await act(async () => root.render(createElement(Probe, props)));
    return [...unseen];
  };
  try {
    await render(["here"], {});
    // Seen to finish here, before the Host's list says anything.
    expect(await render([], {})).toEqual(["here"]);
    // Read on another computer; another one finished without this window seeing it run.
    expect(await render([], { here: false, elsewhere: true, active: true })).toEqual(["elsewhere"]);
    // It runs again, and the list is a moment behind.
    expect(await render(["elsewhere"], { elsewhere: true })).toEqual([]);
    // Its tab moves to another window: nothing here could clear it any more.
    expect(await render([], {})).toEqual(["elsewhere"]);
    sessions = sessions.filter(({ id }) => id !== "elsewhere");
    expect(await render([], {})).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
