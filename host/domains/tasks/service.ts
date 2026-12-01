import { z } from "zod";
import * as dto from "../../../src/shared/model/host-contracts/tasks";
import { assertDomainAuthority, type HostDomainContext } from "../context";
import {
  createWorkAccess,
  requireWorkVisibility,
  visibleWorkEpic,
  visibleWorkProject,
  workEpicProjects,
  type WorkAccess,
  type WorkVisibilityLoader,
} from "../projects/work-visibility";

export interface HostTasksServicePorts<Task extends dto.TaskIdentity> {
  visibility?: WorkVisibilityLoader;
  epic?(id: string): Promise<{ projectIds: readonly string[]; leadProjectId: string } | undefined>;
  project(id: string): Promise<unknown>;
  withAuthorization<T>(authorized: () => Promise<boolean>, work: () => Promise<T>): Promise<T>;
  tasks: {
    get?(id: string): Promise<Task | undefined | null>;
    snapshotWithCursor(): Promise<dto.TaskSnapshotResult>;
    events(after: number, limit?: number): Promise<dto.TaskEventsResult>;
    list(projectId?: string): Promise<Task[]>;
    save(raw: unknown): Promise<Task>;
    move(id: string, to: unknown): Promise<Task>;
    startTask(id: string): Promise<Task>;
    finishWithFindings(id: string, expectedUpdatedAt: number): Promise<Task>;
    reorder(ids: unknown, expectedUpdatedAt?: Readonly<Record<string, number>>): Promise<Task[]>;
    recheckReview(id: string): Promise<Task>;
    readNotes(id: string, ids: unknown): Promise<Task>;
    resolveNote(id: string, noteId: unknown, resolved: unknown): Promise<Task>;
    delete(id: string, discard: boolean, expectedUpdatedAt?: number): Promise<void>;
    preflight(raw: unknown): Promise<dto.TaskPreflightResult>;
    recordEvaluation(id: string, raw: unknown, expectedUpdatedAt: unknown): Promise<Task>;
  };
  /** Delegation records of a task (or every failed helper); a record has no result or cost. */
  helpers(taskId: string | undefined, failedOnly: boolean): Promise<dto.TaskHelper[]>;
  /** Composition supplies existing authenticated workspace-owner authorization. */
  retarget(
    id: string,
    workspace: unknown,
    autoMerge: unknown,
    context: HostDomainContext,
  ): Promise<Task>;
}
export function createHostTasksService<Task extends dto.TaskIdentity>(
  ports: HostTasksServicePorts<Task>,
) {
  type Options = { legacy?: boolean };
  /** Refuses a hidden task; the request then depends on the task's and its epic's projects. */
  async function requireTask(access: WorkAccess, task: { projectId: string; epicId?: string }) {
    const { scope } = access;
    if (!scope) return;
    requireWorkVisibility(visibleWorkProject(scope, task.projectId));
    const epic = task.epicId ? await ports.epic?.(task.epicId) : undefined;
    requireWorkVisibility(!task.epicId || (!!epic && visibleWorkEpic(scope, epic)));
    access.touch([task.projectId, ...workEpicProjects(epic)]);
  }
  async function filterTasks<T extends { projectId: string; epicId?: string }>(
    rows: T[],
    access: WorkAccess,
  ) {
    if (!access.scope) return rows;
    const scope = await access.latest();
    const touched = new Set<string>();
    const epics = new Map<string, ReturnType<NonNullable<typeof ports.epic>>>();
    const visible: T[] = [];
    for (const row of rows) {
      if (!visibleWorkProject(scope, row.projectId)) continue;
      if (row.epicId) {
        let pending = epics.get(row.epicId);
        if (!pending && ports.epic) {
          pending = ports.epic(row.epicId);
          epics.set(row.epicId, pending);
        }
        const epic = await pending;
        if (!epic || !visibleWorkEpic(scope, epic)) continue;
        for (const id of workEpicProjects(epic)) touched.add(id);
      }
      touched.add(row.projectId);
      visible.push(row);
    }
    access.touch(touched);
    return visible;
  }
  async function execute<S extends z.ZodObject, R>(
    schema: S,
    raw: unknown,
    context: HostDomainContext,
    options: Options,
    operation: (params: z.output<S>, access: WorkAccess) => Promise<R>,
  ): Promise<R> {
    await assertDomainAuthority(context);
    let params: z.output<S>;
    if (options.legacy) {
      // Preserve the old HTTP owner validation/errors and its two ID coercions.
      const legacy = { ...(raw as Record<string, unknown>) };
      if ("taskId" in schema.shape) legacy.taskId = String(legacy.taskId ?? "");
      if ("projectId" in schema.shape && legacy.projectId !== undefined)
        legacy.projectId = String(legacy.projectId);
      params = legacy as z.output<S>;
    } else params = schema.parse(raw) as z.output<S>;
    const access = createWorkAccess(ports.visibility, context);
    const result = await ports.withAuthorization(
      async () => {
        await assertDomainAuthority(context);
        return access.retained();
      },
      async () => {
        await assertDomainAuthority(context);
        const scope = await access.admit();
        if (scope) {
          const ids =
            typeof params.taskId === "string" && params.taskId
              ? [params.taskId]
              : Array.isArray(params.taskIds)
                ? params.taskIds
                : [];
          for (const id of ids) {
            requireWorkVisibility(typeof id === "string");
            const current = await ports.tasks.get?.(id);
            requireWorkVisibility(!!current);
            await requireTask(access, current!);
          }
          if (typeof params.projectId === "string") {
            requireWorkVisibility(visibleWorkProject(scope, params.projectId));
            access.touch([params.projectId]);
          }
          if (params.task) {
            const task = params.task as Partial<Task> & { epicId?: string };
            requireWorkVisibility(typeof task.projectId === "string");
            await requireTask(access, { projectId: task.projectId!, epicId: task.epicId });
            const current =
              typeof task.id === "string" ? await ports.tasks.get?.(task.id) : undefined;
            if (current) await requireTask(access, current);
          }
        }
        return operation(params, access);
      },
    );
    await assertDomainAuthority(context);
    if (access.scope) context.retainResultAuthority?.(access.retained);
    return result;
  }
  return {
    snapshotWithCursor: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksEmptyParamsSchema, p, c, o, async (_, access) => {
        const snapshot = await ports.tasks.snapshotWithCursor();
        return { ...snapshot, tasks: await filterTasks(snapshot.tasks, access) };
      }),
    events: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksEventsParamsSchema, p, c, o, async (params, access) => {
        const result = await ports.tasks.events(params.after, params.limit);
        const allowed = new Set(
          await filterTasks(
            result.events.flatMap(({ task }) => (task ? [task] : [])),
            access,
          ),
        );
        const events = result.events.filter(
          ({ projectId, task }) =>
            visibleWorkProject(access.scope, projectId) && (!task || allowed.has(task)),
        );
        access.touch(events.map(({ projectId }) => projectId));
        return { ...result, events };
      }),
    list: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksListParamsSchema, p, c, o, async (params, access) => {
        if (params.projectId !== undefined) await ports.project(params.projectId);
        return filterTasks(await ports.tasks.list(params.projectId), access);
      }),
    save: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksSaveParamsSchema, p, c, o, (params) => ports.tasks.save(params.task)),
    move: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksMoveParamsSchema, p, c, o, (params) =>
        ports.tasks.move(params.taskId, params.to),
      ),
    start: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksIdParamsSchema, p, c, o, (params) => ports.tasks.startTask(params.taskId)),
    finishWithFindings: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksFinishWithFindingsParamsSchema, p, c, o, (params) =>
        ports.tasks.finishWithFindings(params.taskId, params.expectedUpdatedAt),
      ),
    reorder: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksReorderParamsSchema, p, c, o, (params) =>
        ports.tasks.reorder(params.taskIds, params.expectedUpdatedAt),
      ),
    retarget: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksRetargetParamsSchema, p, c, o, (params) =>
        ports.retarget(params.taskId, params.workspace, params.autoMerge, c),
      ),
    recheckReview: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksIdParamsSchema, p, c, o, (params) =>
        ports.tasks.recheckReview(params.taskId),
      ),
    readNotes: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksNotesReadParamsSchema, p, c, o, (params) =>
        ports.tasks.readNotes(params.taskId, params.noteIds),
      ),
    resolveNote: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksNotesResolveParamsSchema, p, c, o, (params) =>
        ports.tasks.resolveNote(params.taskId, params.noteId, params.resolved),
      ),
    delete: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksDeleteParamsSchema, p, c, o, async (params) => {
        await ports.tasks.delete(params.taskId, params.discard === true, params.expectedUpdatedAt);
        return { deleted: true as const };
      }),
    preflight: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksSaveParamsSchema, p, c, o, (params) => ports.tasks.preflight(params.task)),
    helpers: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksHelpersParamsSchema, p, c, o, async (params, access) => {
        // Legacy validation turns an absent `taskId` into "".
        const rows = await ports.helpers(params.taskId || undefined, params.failedOnly === true);
        if (!access.scope || params.taskId) return rows;
        const withHelpers = new Set(rows.map(({ taskId }) => taskId));
        const tasks = (await ports.tasks.list()).filter(({ id }) => withHelpers.has(id));
        const visible = new Set((await filterTasks(tasks, access)).map(({ id }) => id));
        return rows.filter(({ taskId }) => visible.has(taskId));
      }),
    recordEvaluation: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.TasksEvaluationSaveParamsSchema, p, c, o, (params) =>
        ports.tasks.recordEvaluation(params.taskId, params.evaluation, params.expectedUpdatedAt),
      ),
  };
}
