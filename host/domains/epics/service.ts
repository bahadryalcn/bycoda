import { z } from "zod";
import * as dto from "../../../src/shared/model/host-contracts/epics";
import { assertDomainAuthority, type HostDomainContext } from "../context";

export interface HostEpicsServicePorts<Epic extends dto.HostEpic> {
  epics: {
    withAuthorization<T>(authorized: () => Promise<boolean>, work: () => Promise<T>): Promise<T>;
    list(): Promise<Epic[]>;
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
    operation: (params: z.output<S>) => Promise<R>,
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
    const result = await ports.epics.withAuthorization(
      async () => {
        await assertDomainAuthority(accepted);
        return true;
      },
      async () => {
        await assertDomainAuthority(accepted);
        return operation(params);
      },
    );
    await assertDomainAuthority(accepted);
    return result;
  }
  return {
    list: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsEmptyParamsSchema, p, c, o, () => ports.epics.list()),
    create: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.EpicsCreateParamsSchema, p, c, o, (v) => ports.epics.create(v.epic)),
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
