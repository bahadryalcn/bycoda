import { z } from "zod";
import * as dto from "../../../src/shared/model/host-contracts/automations";
import { assertDomainAuthority, type HostDomainContext } from "../context";
import {
  createWorkAccess,
  requireWorkVisibility,
  visibleWorkProject,
  type WorkAccess,
  type WorkVisibility,
  type WorkVisibilityLoader,
} from "../projects/work-visibility";

export interface HostAutomationsServicePorts {
  visibility?: WorkVisibilityLoader;
  propose?: (
    input: dto.AutomationProposalInput,
    context: HostDomainContext,
  ) => Promise<dto.AutomationProposal>;
  automations: {
    withAuthorization<T>(authorized: () => Promise<boolean>, work: () => Promise<T>): Promise<T>;
    list(): Promise<dto.HostAutomation[]>;
    preview(schedule: unknown): dto.AutomationPreview;
    save(automation: unknown, sourceSessionId?: string): Promise<dto.HostAutomation>;
    stopRun?(id: string, runId: string): Promise<{ run: dto.HostAutomationRun }>;
    delete(id: string): Promise<void>;
    runs(id: string): Promise<dto.HostAutomationRun[]>;
    runNow(id: string): Promise<dto.HostAutomationRun>;
    decide(
      id: string,
      runId: string,
      approve: boolean,
      stepId?: string,
    ): Promise<dto.HostAutomationRun>;
  };
}
type Options = { legacy?: boolean };

/** Scheduling, run ownership and effects remain in the existing HostAutomations.
 * Mutations wait for this attempt and are never automatically replayed. */
export function createHostAutomationsService(ports: HostAutomationsServicePorts) {
  const visibleAutomation = (
    scope: WorkVisibility | undefined,
    automation: Pick<dto.HostAutomation, "projectId">,
  ) => !automation.projectId || visibleWorkProject(scope, automation.projectId);

  const touchAutomation = (
    access: WorkAccess,
    automation: Partial<Pick<dto.HostAutomation, "projectId">> | undefined,
  ) => {
    if (automation?.projectId) access.touch([automation.projectId]);
  };

  async function execute<S extends z.ZodObject, R>(
    schema: S,
    raw: unknown,
    context: HostDomainContext,
    options: Options,
    mutation: boolean,
    operation: (params: z.output<S>, access: WorkAccess) => R | Promise<R>,
  ): Promise<R> {
    await assertDomainAuthority(context);
    let params: z.output<S>;
    if (options.legacy) {
      // V1 passes nested input untouched and coerces only the three ID routes.
      const legacy = { ...(raw as Record<string, unknown>) };
      if ("automationId" in schema.shape) legacy.automationId = String(legacy.automationId ?? "");
      params = legacy as z.output<S>;
    } else params = schema.parse(raw) as z.output<S>;
    // A cancelled response waiter does not stop an accepted automation launch.
    // The live paired grant still follows all manual preparation and effects.
    const accepted: HostDomainContext = mutation
      ? { authorized: () => context.authorized(), principalId: context.principalId }
      : context;
    const access = createWorkAccess(ports.visibility, accepted);
    const result = await ports.automations.withAuthorization(
      async () => (await accepted.authorized()) && access.retained(),
      async () => {
        await assertDomainAuthority(accepted);
        const scope = await access.admit();
        if (scope && typeof params.automationId === "string") {
          const current = (await ports.automations.list()).find(
            ({ id }) => id === params.automationId,
          );
          requireWorkVisibility(!!current && visibleAutomation(scope, current));
          touchAutomation(access, current);
        }
        return operation(params, access);
      },
    );
    await assertDomainAuthority(accepted);
    if (access.scope) context.retainResultAuthority?.(access.retained);
    return result;
  }
  return {
    propose: (p: unknown, c: HostDomainContext) =>
      execute(dto.AutomationsProposeParamsSchema, p, c, {}, false, async (v, access) => {
        if (!ports.propose) throw new Error("Automation proposal helper unavailable.");
        requireWorkVisibility(visibleWorkProject(access.scope, v.projectId));
        access.touch([v.projectId]);
        return dto.AutomationsProposeResultSchema.parse(await ports.propose(v, c));
      }),
    list: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.AutomationsEmptyParamsSchema, p, c, o, false, async (_, access) => {
        const automations = await ports.automations.list();
        const scope = await access.latest();
        const visible = automations.filter((automation) => visibleAutomation(scope, automation));
        for (const automation of visible) touchAutomation(access, automation);
        return visible;
      }),
    preview: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.AutomationsPreviewParamsSchema, p, c, o, false, (v) =>
        ports.automations.preview(v.schedule),
      ),
    save: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.AutomationsSaveParamsSchema, p, c, o, true, async (v, access) => {
        const { scope } = access;
        if (scope) {
          const automation = v.automation as Partial<dto.HostAutomation> | undefined;
          const current =
            typeof automation?.id === "string"
              ? (await ports.automations.list()).find(({ id }) => id === automation.id)
              : undefined;
          requireWorkVisibility(
            (!current || visibleAutomation(scope, current)) &&
              (!automation?.projectId ||
                visibleAutomation(scope, { projectId: automation.projectId })),
          );
          touchAutomation(access, current);
          touchAutomation(access, automation);
        }
        return v.sourceSessionId
          ? ports.automations.save(v.automation, v.sourceSessionId)
          : ports.automations.save(v.automation);
      }),
    delete: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.AutomationsIdParamsSchema, p, c, o, true, async (v) => {
        await ports.automations.delete(v.automationId);
        return { deleted: true as const };
      }),
    runs: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.AutomationsIdParamsSchema, p, c, o, false, (v) =>
        ports.automations.runs(v.automationId),
      ),
    stopRun: (p: unknown, c: HostDomainContext) =>
      execute(dto.AutomationsStopRunParamsSchema, p, c, {}, true, async (v) => {
        if (!ports.automations.stopRun) throw new Error("Automation stop is unavailable.");
        return (await ports.automations.stopRun(v.automationId, v.runId)).run;
      }),
    runNow: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.AutomationsIdParamsSchema, p, c, o, true, (v) =>
        ports.automations.runNow(v.automationId),
      ),
    decide: (p: unknown, c: HostDomainContext, o: Options = {}) =>
      execute(dto.AutomationsDecideParamsSchema, p, c, o, true, (v) =>
        ports.automations.decide(v.automationId, v.runId, v.approve, v.stepId),
      ),
  };
}
