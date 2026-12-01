import { z } from "zod";
import * as dto from "../../../src/shared/model/host-contracts/sprints";
import { assertDomainAuthority, type HostDomainContext } from "../context";
import { createWorkAccess, type WorkVisibilityLoader } from "../projects/work-visibility";
import { createSprintView, type SprintVisibilityPorts } from "./visibility";

export interface HostSprintsServicePorts extends SprintVisibilityPorts {
  visibility?: WorkVisibilityLoader;
  sprints: {
    withAuthorization<T>(authorized: () => Promise<boolean>, work: () => Promise<T>): Promise<T>;
    list(): Promise<dto.SprintBoard>;
    get(id: string): Promise<dto.HostSprint | undefined>;
    create(input: dto.SprintCreateInput): Promise<dto.HostSprint>;
    update(id: string, input: dto.SprintUpdateInput): Promise<dto.HostSprint>;
    start(id: string, input: dto.SprintCommand): Promise<dto.HostSprint>;
    complete(id: string, input: dto.SprintCompleteInput): Promise<dto.HostSprint>;
    archive(id: string, input: dto.SprintCommand): Promise<dto.HostSprint>;
    plan(input: dto.SprintPlanInput): Promise<dto.SprintPlanItem>;
    report(id: string): Promise<dto.SprintReport>;
    ingest(input: dto.SprintIngestInput): Promise<dto.SprintSourceState>;
    setEpicContext(input: dto.SprintEpicContextInput): Promise<dto.SprintEpicContext>;
  };
}
type Options = { legacy?: boolean };
/** Paired owner planning only; execution and project-scoped tool grants stay
 * with their existing owners. No scheduler or provider authority is created. */
export function createHostSprintsService(ports: HostSprintsServicePorts) {
  const { sprints } = ports;
  type View = ReturnType<typeof createSprintView>;
  async function execute<S extends z.ZodObject, R>(
    schema: S,
    raw: unknown,
    context: HostDomainContext,
    options: Options,
    stateful: boolean,
    operation: (params: z.output<S>) => Promise<R>,
    /** Runs only for a limited caller: refuse a write, or narrow what a read returned. */
    limits: {
      admit?: (view: View, params: z.output<S>) => unknown;
      narrow?: (view: View, result: R) => R | Promise<R>;
    },
  ): Promise<R> {
    await assertDomainAuthority(context);
    let params: z.output<S>;
    if (options.legacy) {
      // Keep owner field/default/CAS validation and HTTP input receipt bytes.
      // Unknown nested fields were tolerated; do not strip or reserialize them.
      const legacy = { ...(raw as Record<string, unknown>) };
      if ("id" in schema.shape) legacy.id = String(legacy.id ?? "");
      params = legacy as z.output<S>;
    } else params = schema.parse(raw) as z.output<S>;
    const active: HostDomainContext = stateful
      ? { authorized: () => context.authorized(), principalId: context.principalId }
      : context;
    const access = createWorkAccess(ports.visibility, active);
    const view = createSprintView(ports, access);
    // Cancellation stops waiting for an accepted metadata transaction. Its live
    // device grant still guards concrete writes after every preparation wait.
    const result = await sprints.withAuthorization(
      async () => {
        await assertDomainAuthority(active);
        return access.retained();
      },
      async () => {
        await assertDomainAuthority(active);
        const limited = await access.admit();
        if (limited) await limits.admit?.(view, params);
        const value = await operation(params);
        if (!limited || !limits.narrow) return value;
        await access.latest();
        return limits.narrow(view, value);
      },
    );
    await assertDomainAuthority(active);
    if (access.scope) context.retainResultAuthority?.(access.retained);
    return result;
  }
  const whole = async (view: View, params: { id: string }) =>
    view.requireWhole(await sprints.get(params.id));
  const target = async (view: View, id: string | null | undefined) => {
    if (typeof id === "string") view.requireTarget(await sprints.get(id));
  };
  return {
    list: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.SprintsEmptyParamsSchema, p, c, o, false, () => sprints.list(), {
        narrow: (view, board) => view.board(board),
      }),
    get: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(
        dto.SprintsIdParamsSchema,
        p,
        c,
        o,
        false,
        async (v): Promise<dto.HostSprint | null | undefined> => {
          const result = await sprints.get(v.id);
          return o.legacy ? result : (result ?? null);
        },
        {
          narrow: (view, sprint) =>
            (sprint ? view.sprint(sprint) : undefined) ?? (o.legacy ? undefined : null),
        },
      ),
    create: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.SprintsCreateParamsSchema, p, c, o, true, (v) => sprints.create(v.input), {
        admit: (view, v) => view.requireProjects(v.input.projects),
      }),
    update: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.SprintsUpdateParamsSchema, p, c, o, true, (v) => sprints.update(v.id, v.input), {
        admit: async (view, v) => {
          await whole(view, v);
          view.requireProjects(v.input.projects ?? []);
        },
      }),
    start: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.SprintsCommandParamsSchema, p, c, o, true, (v) => sprints.start(v.id, v.input), {
        admit: whole,
      }),
    complete: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(
        dto.SprintsCompleteParamsSchema,
        p,
        c,
        o,
        true,
        (v) => sprints.complete(v.id, v.input),
        {
          admit: async (view, v) => {
            await whole(view, v);
            await target(view, v.input.rollover?.targetSprintId);
          },
        },
      ),
    archive: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(
        dto.SprintsCommandParamsSchema,
        p,
        c,
        o,
        true,
        (v) => sprints.archive(v.id, v.input),
        { admit: whole },
      ),
    plan: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.SprintsPlanParamsSchema, p, c, o, true, (v) => sprints.plan(v.input), {
        admit: async (view, v) => {
          await view.requireTask(v.input);
          await target(view, v.input.sprintId);
        },
      }),
    report: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.SprintsIdParamsSchema, p, c, o, false, (v) => sprints.report(v.id), {
        narrow: (view, report) => view.report(report),
      }),
    ingest: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.SprintsIngestParamsSchema, p, c, o, true, (v) => sprints.ingest(v.input), {
        admit: (view, v) => view.requireIngest(v.input),
        narrow: (view, source) => view.source(source),
      }),
    setEpicContext: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(
        dto.SprintsEpicContextParamsSchema,
        p,
        c,
        o,
        true,
        (v) => sprints.setEpicContext(v.input),
        {
          admit: async (view, v) => {
            await view.requireEpic(v.input);
            await target(view, v.input.sprintId);
          },
        },
      ),
  };
}
