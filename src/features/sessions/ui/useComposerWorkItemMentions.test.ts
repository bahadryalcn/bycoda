// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connected: vi.fn(),
  search: vi.fn(),
}));

vi.mock("../../inbox/public/workItemMentions", async (importActual) => ({
  ...(await importActual<typeof import("../../inbox/public/workItemMentions")>()),
  connectedWorkItemProviders: (...args: unknown[]) => mocks.connected(...args),
  searchWorkItemMentionCandidates: (...args: unknown[]) => mocks.search(...args),
  peekWorkItemMentionCandidates: () => [],
}));

import { useComposerWorkItemMentions } from "./useComposerWorkItemMentions";

function Probe({ query }: { query: string }) {
  const state = useComposerWorkItemMentions({ cwd: "/repo", active: true, query });
  return createElement("div", { "data-loading": String(state.loading) });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  mocks.connected.mockResolvedValue(["github"]);
  mocks.search.mockImplementation(() => new Promise(() => {}));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("clears loading when an unscoped @-mention query is deleted back to bare @ while searching", async () => {
  await act(async () => {
    root.render(createElement(Probe, { query: "fix" }));
    await Promise.resolve();
  });
  await act(async () => {
    vi.advanceTimersByTime(225);
    await Promise.resolve();
  });
  expect(container.querySelector("[data-loading]")?.getAttribute("data-loading")).toBe("true");

  await act(async () => {
    root.render(createElement(Probe, { query: "" }));
    await Promise.resolve();
  });
  expect(container.querySelector("[data-loading]")?.getAttribute("data-loading")).toBe("false");
});
