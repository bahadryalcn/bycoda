// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { HostSprint, SprintReport, SprintReportTask } from "../model/hostSprints";
import type { SprintBoardController } from "../model/sprintClient";
import { SprintCompletion } from "./SprintCompletion";

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const project = { environmentId: "pc", projectId: "a", cwd: "/a", name: "A" };
const sprint = (id: string, state: HostSprint["state"], startsAt?: number): HostSprint => ({
  id,
  name: id,
  state,
  projects: [project],
  capacityPoints: 0,
  projectCapacities: {},
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  ...(startsAt === undefined ? {} : { startsAt }),
});
const row = (taskId: string, status: SprintReportTask["status"]): SprintReportTask => ({
  environmentId: "pc",
  projectId: "a",
  taskId,
  sprintId: "one",
  storyPoints: null,
  revision: 1,
  title: taskId,
  status,
  deleted: false,
  updatedAt: 1,
});

async function open(sprints: HostSprint[]) {
  const onComplete = vi.fn(async () => {});
  const report = {
    sprint: sprints[0],
    tasks: [row("open", "todo"), row("finished", "done")],
  } as SprintReport;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(SprintCompletion, {
        board: { sprints } as SprintBoardController,
        report,
        onClose: () => {},
        onComplete,
      }),
    ),
  );
  const submit = async () =>
    act(async () => {
      document.querySelector("form")!.requestSubmit();
    });
  return { onComplete, submit };
}

it("preselects unfinished work for the next planned sprint", async () => {
  const { onComplete, submit } = await open([
    sprint("one", "active"),
    sprint("later", "planned", 9000),
    sprint("next", "planned", 5000),
  ]);
  const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  expect(boxes.map((box) => box.checked)).toEqual([true]);
  await submit();
  expect(onComplete).toHaveBeenCalledWith({
    rollover: { taskKeys: ['["pc","a","open"]'], targetSprintId: "next" },
  });
});

it("moves preselected work to the backlog without a planned sprint", async () => {
  const { onComplete, submit } = await open([sprint("one", "active"), sprint("busy", "active")]);
  await submit();
  expect(onComplete).toHaveBeenCalledWith({
    rollover: { taskKeys: ['["pc","a","open"]'], targetSprintId: null },
  });
});

it("sends an explicit empty selection when the owner keeps all work in the sprint", async () => {
  const { onComplete, submit } = await open([sprint("one", "active"), sprint("next", "planned")]);
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await submit();
  expect(onComplete).toHaveBeenCalledWith({ rollover: { taskKeys: [], targetSprintId: null } });
});
