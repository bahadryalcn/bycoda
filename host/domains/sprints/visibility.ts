import type * as dto from "../../../src/shared/model/host-contracts/sprints";
import {
  requireWorkVisibility,
  visibleWorkEpic,
  workEpicProjects,
  type WorkAccess,
} from "../projects/work-visibility";

type ProjectRef = { environmentId: string; projectId: string };
type TaskRef = ProjectRef & { taskId: string };
type EpicRef = { environmentId: string; epicId: string };
type Epic = { projectIds: readonly string[]; leadProjectId: string };
type Totals = dto.SprintReport["totals"];

export interface SprintVisibilityPorts {
  /** This Host's environment. Its directory knows nothing about another machine's projects. */
  environmentId?: string;
  epic?(id: string): Promise<Epic | undefined>;
  tasks?(): Promise<readonly { id: string; projectId: string; epicId?: string }[]>;
}

const projectKey = (ref: ProjectRef) => JSON.stringify([ref.environmentId, ref.projectId]);

/** What one limited request may see and change of the sprint board. */
export function createSprintView(ports: SprintVisibilityPorts, access: WorkAccess) {
  const epics = new Map<string, Promise<Epic | undefined>>();
  const local = (ref: { environmentId: string }) => ref.environmentId === ports.environmentId;
  const visible = (ref: ProjectRef) =>
    !access.scope || !local(ref) || access.scope.projectIds.has(ref.projectId);
  const touch = (refs: readonly ProjectRef[]) =>
    access.touch(refs.filter(local).map(({ projectId }) => projectId));
  const readEpic = (id: string) => {
    let pending = epics.get(id);
    if (!pending) epics.set(id, (pending = Promise.resolve(ports.epic?.(id))));
    return pending;
  };
  const epicVisible = async (ref: EpicRef) => {
    if (!local(ref)) return true;
    const epic = await readEpic(ref.epicId);
    return !!epic && visibleWorkEpic(access.scope, epic);
  };
  /** Whether a task is hidden: by its project, or by an epic that also spans a hidden one. */
  const taskFilter = async () => {
    const hidden = new Set<string>();
    const environmentId = ports.environmentId ?? "";
    for (const { id, projectId, epicId } of (await ports.tasks?.()) ?? []) {
      if (!epicId || !visible({ environmentId, projectId })) continue;
      if (!(await epicVisible({ environmentId, epicId }))) hidden.add(id);
    }
    return (ref: TaskRef) => visible(ref) && !(local(ref) && hidden.has(ref.taskId));
  };
  const whole = (sprint: dto.HostSprint) => sprint.projects.every(visible);
  const narrowSprint = (sprint: dto.HostSprint): dto.HostSprint | undefined => {
    const projects = sprint.projects.filter(visible);
    if (!projects.length) return undefined;
    touch(projects);
    const keys = new Set(projects.map(projectKey));
    const projectCapacities = Object.fromEntries(
      Object.entries(sprint.projectCapacities).filter(([key]) => keys.has(key)),
    );
    const partial = projects.length < sprint.projects.length;
    return { ...sprint, projects, projectCapacities, ...(partial ? { partial: true } : {}) };
  };
  const narrowSource = (source: dto.SprintSourceState): dto.SprintSourceState => {
    if (!source.visibleProjectIds) return source;
    const { environmentId } = source;
    return {
      ...source,
      visibleProjectIds: source.visibleProjectIds.filter((projectId) =>
        visible({ environmentId, projectId }),
      ),
    };
  };
  /** Every project a write names must be visible; the write then depends on them. */
  const requireProjects = (refs: readonly ProjectRef[]) => {
    requireWorkVisibility(refs.every(visible));
    touch(refs);
  };

  return {
    sprint: narrowSprint,
    source: narrowSource,
    requireProjects,
    async board(board: dto.SprintBoard): Promise<dto.SprintBoard> {
      const shown = await taskFilter();
      const contexts: NonNullable<dto.SprintBoard["contexts"]> = [];
      for (const context of board.contexts ?? []) {
        if (!(await epicVisible(context))) continue;
        contexts.push(context);
        if (local(context)) access.touch(workEpicProjects(await readEpic(context.epicId)));
      }
      const planning = board.planning.filter(shown);
      touch(planning);
      return {
        ...board,
        sprints: board.sprints.flatMap((sprint) => narrowSprint(sprint) ?? []),
        planning,
        sources: board.sources.map(narrowSource),
        contexts,
        intentFailures: board.intentFailures?.filter(shown),
      };
    },
    async report(report: dto.SprintReport): Promise<dto.SprintReport> {
      const sprint = narrowSprint(report.sprint);
      if (!sprint) {
        requireWorkVisibility(false);
        return report;
      }
      const shown = await taskFilter();
      const sources = report.sources.map(narrowSource);
      const tasks = report.tasks.filter(shown);
      if (tasks.length === report.tasks.length && whole(report.sprint))
        return { ...report, sources };
      const keys = new Set(sprint.projects.map(projectKey));
      const projects = Object.fromEntries(
        sprint.projects.map((project) => [
          projectKey(project),
          taskTotals(tasks.filter((task) => projectKey(task) === projectKey(project))),
        ]),
      );
      const shownKey = (key: string) => {
        const [environmentId, projectId, taskId] = JSON.parse(key) as [string, string, string];
        return shown({ environmentId, projectId, taskId });
      };
      // History without a per-project split cannot be told apart, so it is left out.
      const ledger = report.ledger.flatMap((entry) => {
        if (!entry.projects || (entry.taskKey && !shownKey(entry.taskKey))) return [];
        const split = Object.entries(entry.projects).filter(([key]) => keys.has(key));
        const totals = sumTotals(split.map(([, value]) => value));
        return [{ ...entry, projects: Object.fromEntries(split), totals }];
      });
      return { ...report, sprint, tasks, projects, totals: taskTotals(tasks), ledger, sources };
    },
    async requireTask(ref: TaskRef) {
      requireProjects([ref]);
      requireWorkVisibility((await taskFilter())(ref));
    },
    async requireEpic(ref: EpicRef) {
      requireWorkVisibility(await epicVisible(ref));
      if (local(ref)) access.touch(workEpicProjects(await readEpic(ref.epicId)));
    },
    /** A lifecycle change or edit covers the whole sprint, so all of it must be visible. */
    requireWhole(sprint: dto.HostSprint | undefined) {
      requireWorkVisibility(!!sprint && whole(sprint));
      touch(sprint?.projects ?? []);
    },
    /** A sprint that only receives visible tasks needs one visible project. */
    requireTarget(sprint: dto.HostSprint | undefined) {
      requireWorkVisibility(!!sprint && !!narrowSprint(sprint));
    },
    /** An unscoped local page would mark every task the caller cannot see as deleted. */
    requireIngest(input: dto.SprintIngestInput) {
      const { environmentId, visibleProjectIds, snapshot, events } = input;
      if (!local(input)) return;
      requireWorkVisibility(Array.isArray(visibleProjectIds));
      const named = [...(snapshot?.tasks ?? []), ...(events ?? [])];
      const ids = [...(visibleProjectIds ?? []), ...named.map(({ projectId }) => projectId)];
      requireProjects(ids.map((projectId) => ({ environmentId, projectId })));
    },
  };
}

function sumTotals(values: readonly Totals[]): Totals {
  const sum: Totals = {
    tasks: 0,
    points: 0,
    completedPoints: 0,
    remainingPoints: 0,
    unestimated: 0,
    deleted: 0,
  };
  for (const value of values)
    for (const key of Object.keys(sum) as (keyof Totals)[]) sum[key] += value[key];
  return sum;
}

function taskTotals(tasks: dto.SprintReport["tasks"]): Totals {
  return sumTotals(
    tasks.map(({ deleted, status, storyPoints }) => {
      const points = deleted ? 0 : (storyPoints ?? 0);
      const done = status === "done";
      return {
        tasks: deleted ? 0 : 1,
        points,
        completedPoints: done ? points : 0,
        remainingPoints: done ? 0 : points,
        unestimated: !deleted && storyPoints === null ? 1 : 0,
        deleted: deleted ? 1 : 0,
      };
    }),
  );
}
