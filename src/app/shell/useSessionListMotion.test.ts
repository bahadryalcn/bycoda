// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useSessionListMotion, type SessionInsertMotion } from "./useSessionListMotion";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";

const row = (id: string): SessionSummary => ({
  id,
  cwd: "/p",
  title: id,
  harness: "codex",
  model: "",
  runtimeMode: "full-access",
  createdAt: 1,
  updatedAt: 1,
});

it("remembers every listed row of a large list, so none of them counts as new later", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  let motion: { current: SessionInsertMotion } | undefined;
  const scrollRef = { current: null };
  function Probe({ sessions }: { sessions: SessionSummary[] }) {
    motion = useSessionListMotion(scrollRef, "/p", sessions).insertMotion;
    return null;
  }
  const sessions = Array.from({ length: 5000 }, (_, index) => row(`s${index}`));
  try {
    await act(async () => root.render(createElement(Probe, { sessions })));
    await act(async () => root.render(createElement(Probe, { sessions: [...sessions] })));
    expect(motion!.current.seen.size).toBe(5000);
    expect(motion!.current.seen.has("s0")).toBe(true);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
