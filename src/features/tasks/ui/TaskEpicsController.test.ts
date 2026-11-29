// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { deleteEpic, type BoardEpic } from "../model/epicClient";
import { epicKey } from "../model/epicClient";
import { useTaskEpics } from "./TaskEpicsController";
import { useTaskBoardOperations } from "./useTaskBoardOperations";

vi.mock("../model/epicClient", async (original) => ({
  ...(await original<typeof import("../model/epicClient")>()),
  deleteEpic: vi.fn(),
}));

it("retains epic and filter after a rejected deletion, then commits only a confirmed retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const epic = {
    id: "epic",
    machineId: "local",
    title: "Release",
    status: "cancelled",
  } as BoardEpic;
  const key = epicKey(epic.machineId, epic.id);
  const removeEpic = vi.fn();
  const refresh = vi.fn(async () => {});
  let current!: { epics: ReturnType<typeof useTaskEpics>; filter: string };
  const scope = {
    machines: [],
    projectFilter: "all",
    lock: { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() },
  } as Parameters<typeof useTaskEpics>[0]["scope"];
  function Probe() {
    const ops = useTaskBoardOperations(refresh);
    const [filter, setFilter] = useState(key);
    const epics = useTaskEpics({
      ops,
      scope,
      stored: [],
      putEpic: vi.fn(),
      removeEpic,
      filter,
      setFilter,
      openSession: vi.fn(),
    });
    useLayoutEffect(() => {
      current = { epics, filter };
    });
    return ops.confirmDialog;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const confirm = () =>
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
      (button) => button.textContent === "Delete",
    )!;
  try {
    vi.mocked(deleteEpic)
      .mockRejectedValueOnce(new Error("Stop this epic’s running tasks before deleting it."))
      .mockResolvedValueOnce(undefined);
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      void current.epics.remove(epic);
    });
    await act(async () => confirm().click());
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      "Stop this epic’s running tasks",
    );
    expect(current.filter).toBe(key);
    expect(removeEpic).not.toHaveBeenCalled();
    await act(async () => confirm().click());
    expect(removeEpic).toHaveBeenCalledWith(epic);
    expect(current.filter).toBe("all");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
