import { z } from "zod";
import * as dto from "../../../src/shared/model/host-contracts/epics";
import { assertDomainAuthority, type HostDomainContext } from "../context";
import {
  createWorkAccess,
  requireWorkVisibility,
  visibleWorkEpic,
  workEpicProjects,
  type WorkAccess,
  type WorkVisibilityLoader,
} from "../projects/work-visibility";

export interface HostEpicsServicePorts<Epic extends dto.HostEpic> {
  visibility?: WorkVisibilityLoader;
  epics: {
    withAuthorization<T>(authorized: () => Promise<boolean>, work: () => Promise<T>): Promise<T>;
    list(): Promise<Epic[]>;
    read?(id: string): Promise<Epic | undefined>;
    create(raw: unknown): Promise<Epic>;
    recheckFinalReview(id: string, expectedUpdatedAt: unknown): Promise<Epic>;
    approve(id: string, expectedUpdatedAt?: number): Promise<Epic>;
    update(id: string, settings: unknown, expectedUpdatedAt: unknown): Promise<Epic>;
    replan(
      id: string,
      feedback?: unknown,
      reviewed?: undefined,
      expectedUpdatedAt?: number,
    ): Promise<Epic>;
    cancel(id: string): Promise<Epic>;
    delete(id: string, withTasks?: boolean): Promise<void>;
  };
}
type Options = { legacy?: boolean };
/** Requests are wait-only. The scheduler owns task and review reconciliation. */
export function createHostEpicsService<Epic extends dto.HostEpic>(
  ports: HostEpicsServicePorts<Epic>,
) {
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
      // Existing HTTP delegates nested input/errors/defaults to HostEpics. It
      // ignores outer extras, coerces epic IDs and treats only true as withTasks.
      const legacy = { ...(raw as Record<string, unknown>) };
      if ("epicId" in schema.shape) legacy.epicId = String(legacy.epicId ?? "");
      params = legacy as z.output<S>;
    } else params = schema.parse(raw) as z.output<S>;
    // Admission checks cancellation; accepted work outlives the socket's waiter.
    // The exact live device grant remains mandatory at actual storage/effects.
    const accepted: HostDomainContext = {
      authorized: () => context.authorized(),
      principalId: context.principalId,
    };
    const access = createWorkAccess(ports.visibility, accepted);
    const result = await ports.epics.withAuthorization(
      async () => {
        await assertDomainAuthority(accepted);
        return access.retained();
      },
      async () => {
        await assertDomainAuthority(accepted);
        const scope = await access.admit();
        if (scope && typeof params.epicId === "string") {
          const current = await ports.epics.read?.(params.epicId);
          requireWorkVisibility(!!current && visibleWorkEpic(scope, current));
          access.touch(workEpicProjects(current));
        }
        return operation(params, access);
      },
    );
    await assertDomainAuthority(accepted);
    if (access.scope) context.retainResultAuthority?.(access.retained);
    return result;
  }
  return {
    list: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsEmptyParamsSchema, p, c, o, async (_, access) => {
        const epics = await ports.epics.list();
        const scope = await access.latest();
        const visible = epics.filter((epic) => visibleWorkEpic(scope, epic));
        access.touch(visible.flatMap(workEpicProjects));
        return visible;
      }),
    create: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsCreateParamsSchema, p, c, o, async (v, access) => {
        const { scope } = access;
        if (scope) {
          const epic = v.epic as Partial<Epic> | undefined;
          requireWorkVisibility(
            !!epic &&
              Array.isArray(epic.projectIds) &&
              typeof epic.leadProjectId === "string" &&
              visibleWorkEpic(scope, {
                projectIds: epic.projectIds,
                leadProjectId: epic.leadProjectId,
              }),
          );
          const existing =
            typeof epic?.id === "string" ? await ports.epics.read?.(epic.id) : undefined;
          requireWorkVisibility(!existing || visibleWorkEpic(scope, existing));
          access.touch([
            ...(epic!.projectIds ?? []),
            epic!.leadProjectId!,
            ...workEpicProjects(existing),
          ]);
        }
        return ports.epics.create(v.epic);
      }),
    recheckFinalReview: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsRecheckParamsSchema, p, c, o, (v) =>
        ports.epics.recheckFinalReview(v.epicId, v.expectedUpdatedAt),
      ),
    approve: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsApproveParamsSchema, p, c, o, (v) =>
        ports.epics.approve(v.epicId, v.expectedUpdatedAt),
      ),
    update: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsUpdateParamsSchema, p, c, o, (v) =>
        ports.epics.update(v.epicId, v.settings, v.expectedUpdatedAt),
      ),
    replan: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsReplanParamsSchema, p, c, o, (v) =>
        ports.epics.replan(v.epicId, v.feedback, undefined, v.expectedUpdatedAt),
      ),
    cancel: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsIdParamsSchema, p, c, o, (v) => ports.epics.cancel(v.epicId)),
    delete: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsDeleteParamsSchema, p, c, o, async (v) => {
        await ports.epics.delete(v.epicId, v.withTasks === true);
        return { deleted: true as const };
      }),
  };
}
