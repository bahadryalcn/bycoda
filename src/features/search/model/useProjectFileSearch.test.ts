// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProjectFileSearch } from "./useProjectFileSearch";
import type { ProjectSearchResult } from "./search";

const bridge = vi.hoisted(() => ({ searchProject: vi.fn(), cancelProjectSearch: vi.fn() }));
vi.mock("./search", () => bridge);
let view: ReturnType<typeof useProjectFileSearch>;
function Consumer({ cwd, query }: { cwd: string; query: string }) {
  view = useProjectFileSearch(true, cwd, query);
  return null;
}
let root: Root;
let container: HTMLDivElement;
const result: ProjectSearchResult = {
  matches: [{ path: "/old/a.ts", relative: "a.ts", line: 1, column: 1, preview: "old query" }],
  truncated: false,
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  bridge.searchProject.mockReset();
  bridge.cancelProjectSearch.mockReset().mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const render = (cwd: string, query: string) =>
  act(async () => root.render(createElement(Consumer, { cwd, query })));
const advance = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });

it("starts a specific file search within 120ms and skips superseded input", async () => {
  bridge.searchProject.mockResolvedValue(result);
  await render("/old", "bek");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(80);
  });
  await render("/old", "bekir");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120);
  });
  expect(bridge.searchProject).toHaveBeenCalledTimes(1);
  expect(bridge.searchProject.mock.calls[0][0].query).toBe("bekir");
});

it("hides previous-project and previous-query results before the next request starts", async () => {
  bridge.searchProject.mockResolvedValue(result);
  await render("/old", "old");
  await advance();
  expect(view.result).toEqual(result);
  await render("/new", "old");
  expect(view.result.matches).toEqual([]);
  expect(view.loading).toBe(true);
  await advance();
  await render("/new", "new");
  expect(view.result.matches).toEqual([]);
  expect(view.loading).toBe(true);
});

it("cancels a superseded project request and ignores its late completion", async () => {
  let finish!: (value: ProjectSearchResult) => void;
  bridge.searchProject.mockReturnValueOnce(
    new Promise<ProjectSearchResult>((resolve) => {
      finish = resolve;
    }),
  );
  await render("/old", "old");
  await advance();
  const searchId = bridge.searchProject.mock.calls[0][0].searchId;
  await render("/new", "new");
  expect(bridge.cancelProjectSearch).toHaveBeenCalledWith("/old", searchId);
  await act(async () => finish(result));
  expect(view.result.matches).toEqual([]);
});

it("keeps failure recoverable through Retry", async () => {
  bridge.searchProject
    .mockRejectedValueOnce(new Error("Search unavailable"))
    .mockResolvedValueOnce(result);
  await render("/old", "old");
  await advance();
  expect(view.error).toBe("Search unavailable");
  await act(async () => view.retry());
  await advance();
  expect(view.error).toBeNull();
  expect(view.result).toEqual(result);
});

it("retains same-query matches during retry and after a retry failure", async () => {
  let rejectRetry!: (cause: unknown) => void;
  bridge.searchProject.mockResolvedValueOnce(result).mockReturnValueOnce(
    new Promise((_, reject) => {
      rejectRetry = reject;
    }),
  );
  await render("/old", "old");
  await advance();
  act(() => view.retry());
  expect(view.loading).toBe(true);
  expect(view.result).toEqual(result);
  await advance();
  expect(view.loading).toBe(true);
  expect(view.result).toEqual(result);
  await act(async () => rejectRetry(new Error("Refresh failed")));
  expect(view.error).toBe("Refresh failed");
  expect(view.result).toEqual(result);
  await render("/new", "old");
  expect(view.result.matches).toEqual([]);
});
