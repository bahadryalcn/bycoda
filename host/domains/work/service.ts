import {
  parseWorkDraft,
  WorkComposeParamsSchema,
} from "../../../src/shared/model/host-contracts/work-draft";
import type {
  WorkComposeResult,
  WorkDraft,
} from "../../../src/shared/model/host-contracts/work-draft";
import { assertDomainAuthority, HostDomainOutcomeError, type HostDomainContext } from "../context";
import {
  createWorkAccess,
  requireWorkVisibility,
  visibleWorkProject,
  type WorkVisibilityLoader,
} from "../projects/work-visibility";

export interface HostWorkServicePorts {
  visibility?: WorkVisibilityLoader;
  withAuthorization<T>(authorized: () => Promise<boolean>, work: () => Promise<T>): Promise<T>;
  compose(draft: WorkDraft): Promise<WorkComposeResult>;
  /** Whether the failure proves that this request created nothing. */
  createdNothing(error: unknown): error is Error;
}

/** Thin wire layer: the draft is parsed here, never trusted from the client, and routed by
 * `composeWork` to the existing owners, which keep their own semantic checks. */
export function createHostWorkService(ports: HostWorkServicePorts) {
  return {
    compose: async (raw: unknown, context: HostDomainContext): Promise<WorkComposeResult> => {
      await assertDomainAuthority(context);
      const parsed = WorkComposeParamsSchema.safeParse(raw);
      // The first reason, as the form shows it next to the field the issue path names.
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid work draft");
      // The cross-field rules (projects per shape, repeat, crew) on top of the structure.
      const draft = parseWorkDraft(parsed.data.draft);
      // An accepted creation outlives a cancelled waiter; the live grant guards every write.
      const accepted: HostDomainContext = {
        authorized: () => context.authorized(),
        principalId: context.principalId,
      };
      const access = createWorkAccess(ports.visibility, accepted);
      const result = await ports
        .withAuthorization(
          async () => {
            await assertDomainAuthority(accepted);
            return access.retained();
          },
          async () => {
            await assertDomainAuthority(accepted);
            const scope = await access.admit();
            requireWorkVisibility(draft.projectIds.every((id) => visibleWorkProject(scope, id)));
            access.touch(draft.projectIds);
            return ports.compose(draft);
          },
        )
        .catch((error: unknown) => {
          // Nothing was created. A plain error would reach the client as an unknown outcome.
          if (ports.createdNothing(error))
            throw new HostDomainOutcomeError(error.message, "not-sent", { cause: error });
          throw error;
        });
      await assertDomainAuthority(accepted);
      if (access.scope) context.retainResultAuthority?.(access.retained);
      return result;
    },
  };
}
