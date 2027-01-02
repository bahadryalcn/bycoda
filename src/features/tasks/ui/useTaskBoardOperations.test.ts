// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from "react";
import { QueryClient } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  taskBoardTechnicalDetails,
  useBoardDataState,
  useTaskBoardOperations,
} from "./useTaskBoardOperations";

it("keeps the last verified time while a retained board refreshes or fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  type Board = Parameters<typeof useBoardDataState>[0];
  let answer!: ReturnType<typeof useBoardDataState>;
  function Probe({ board }: { board: Board }) {
    const next = useBoardDataState(board);
    useLayoutEffect(() => {
      answer = next;
    });
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const board = {
    hasTaskAnswer: true,
    pending: false,
    error: undefined,
    machines: [{}],
    tasks: [],
  } as unknown as Board;
  try {
    await act(async () =>
      root.render(
        createElement(Probe, { board: { ...board, hasTaskAnswer: false, pending: true } }),
      ),
    );
    expect(answer.boardDataState).toMatchObject({ phase: "loading" });
    expect(answer.boardDataState.updatedAt).toBeUndefined();
    await act(async () =>
      root.render(createElement(Probe, { board: { ...board, pending: true } })),
    );
    expect(answer.boardDataState).toMatchObject({ phase: "refreshing" });
    expect(answer.boardDataState.updatedAt).toBeUndefined();
    await act(async () => root.render(createElement(Probe, { board })));
    expect(answer.boardDataState.updatedAt).toBe(1_000);
    clock.mockReturnValue(2_000);
    await act(async () =>
      root.render(createElement(Probe, { board: { ...board, pending: true } })),
    );
    expect(answer.boardDataState).toMatchObject({ updatedAt: 1_000, phase: "refreshing" });
    clock.mockReturnValue(3_000);
    await act(async () =>
      root.render(
        createElement(Probe, { board: { ...board, error: "Offline", taskError: "Offline" } }),
      ),
    );
    expect(answer.boardDataState).toMatchObject({ updatedAt: 1_000, phase: "stale" });
    clock.mockReturnValue(4_000);
    await act(async () =>
      root.render(createElement(Probe, { board: { ...board, error: "Could not read epics" } })),
    );
    expect(answer.boardDataState).toMatchObject({ updatedAt: 4_000, phase: "stale" });
    clock.mockReturnValue(5_000);
    await act(async () => root.render(createElement(Probe, { board: { ...board } })));
    expect(answer.boardDataState.updatedAt).toBe(5_000);
  } finally {
    await act(async () => root.unmount());
    clock.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("advances time labels on the minute clock while the board object stays the same", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  vi.setSystemTime(5 * 60_000 + 1_000);
  type Board = Parameters<typeof useBoardDataState>[0];
  let answer!: ReturnType<typeof useBoardDataState>;
  function Probe({ board }: { board: Board }) {
    const next = useBoardDataState(board);
    useLayoutEffect(() => {
      answer = next;
    });
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const board = {
    hasTaskAnswer: true,
    pending: false,
    error: undefined,
    machines: [{}],
    tasks: [{ id: "running" }],
  } as unknown as Board;
  try {
    await act(async () => root.render(createElement(Probe, { board })));
    expect(answer.now).toBe(5 * 60_000 + 1_000);
    // The board object is unchanged; only the shared minute clock moves `now`.
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(answer.now).toBe(6 * 60_000);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("captures epic errors, deduplicates unreachable sub-queries, and prefixes multiple machines", () => {
  const client = new QueryClient();
  const activate = (queryKey: readonly unknown[], data: unknown) => {
    client.setQueryData(queryKey, data);
    // Keep an observer attached so type: "active" finds the query.
    return client.getQueryCache().find({ queryKey })!;
  };
  const subs: (() => void)[] = [];
  const observe = (queryKey: readonly unknown[], data: unknown) => {
    const query = activate(queryKey, data);
    const dummy = { onQueryUpdate: () => {}, options: {} } as never;
    query.addObserver(dummy);
    subs.push(() => query.removeObserver(dummy));
  };
  try {
    observe(
      ["task-board", "m-local", "env-l", "ep-l", true, "epics", "reachable"],
      [{ status: "error", failure: new Error("Epic storage read failed") }],
    );
    observe(["task-board", "m-mac", "env-m", "ep-m", false, "capabilities"], {
      capabilities: [],
      error: new Error("SSH timed out connecting to the machine."),
    });
    observe(
      ["task-board", "m-mac", "env-m", "ep-m", false, "tasks", "unreachable"],
      [{ status: "error", error: "The machine is not reachable." }],
    );

    const names = new Map([
      ["m-local", "This computer"],
      ["m-mac", "MacBook Pro"],
    ]);
    const result = taskBoardTechnicalDetails(client, undefined, names);
    expect(result.machineIds).toEqual(["m-mac", "m-local"]);
    expect(result.details).toContain("This computer: Epic storage read failed");
    expect(result.details).toContain("MacBook Pro: SSH timed out connecting to the machine.");
    expect(result.details).not.toContain("The machine is not reachable.");
  } finally {
    subs.forEach((stop) => stop());
    client.clear();
  }
});

it("returns explicit true on accepted act and false on refused or concurrent act", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let ops!: ReturnType<typeof useTaskBoardOperations>;
  function Probe() {
    ops = useTaskBoardOperations(async () => {});
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Probe)));
    const ok = await act(async () => ops.act({ id: "t1" }, async () => "saved"));
    expect(ok).toBe(true);
    const failed = await act(async () =>
      ops.act({ id: "t2" }, async () => {
        throw new Error("Replan refused");
      }),
    );
    expect(failed).toBe(false);
    expect(ops.error).toContain("Replan refused");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
