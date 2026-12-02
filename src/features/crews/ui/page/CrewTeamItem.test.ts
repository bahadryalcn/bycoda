// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { CrewDefinition } from "../../model/crew";
import { CrewTeamItem } from "./CrewTeamItem";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const board = vi.hoisted(() => vi.fn());
vi.mock("../../../tasks/public/workBoard", () => ({ openWorkBoardAt: board }));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

it.each(["cards", "list"] as const)("offers work and editing directly in %s", (layout) => {
  const onPick = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const crew = { id: "d1", name: "Crew One", agents: [] } as unknown as CrewDefinition;
  act(() =>
    root!.render(
      createElement(CrewTeamItem, {
        crew,
        runs: [],
        layout,
        canOpenCoordinator: false,
        onStart: () => {},
        onOpenRun: () => {},
        onPick,
      }),
    ),
  );
  const buttons = [...host.querySelectorAll("button")];
  act(() => buttons.find((button) => button.textContent === "Crew work")!.click());
  expect(board).toHaveBeenCalledWith({ crewId: "d1" });
  expect(onPick).not.toHaveBeenCalled();
  act(() => buttons.find((button) => button.textContent === "Edit crew")!.click());
  expect(onPick).toHaveBeenCalledWith("edit");
});
