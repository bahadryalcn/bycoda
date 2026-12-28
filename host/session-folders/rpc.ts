import type { ServerBindings } from "../server/bindings";
import { loadWorkVisibility } from "../server/work-visibility";
import { requireWorkVisibility, visibleWorkProject } from "../domains/projects/work-visibility";
import { assertDomainAuthority, type HostDomainContext } from "../domains/context";
import {
  SessionLayoutApplySchema,
  SessionLayoutReadSchema,
} from "../../src/shared/model/host-contracts/session-layout";
import { commitLayout, readLayout } from "./storage";

export function sessionLayoutRpc(dependencies: Pick<ServerBindings, "engine" | "desktop">) {
  const { store } = dependencies.engine;
  const visibility = loadWorkVisibility(dependencies);
  async function guard(projectId: string, context: HostDomainContext) {
    await assertDomainAuthority(context);
    if (!context.principalId) throw new Error("Missing device identity");
    const project = await store.canonicalProject(projectId);
    requireWorkVisibility(visibleWorkProject(await visibility(context), project.id));
    await assertDomainAuthority(context);
  }
  return {
    async "projects.sessionLayout.read"(raw: unknown, context: HostDomainContext) {
      const { projectId, operationId } = SessionLayoutReadSchema.parse(raw);
      await guard(projectId, context);
      const result = await readLayout(store, projectId, operationId);
      await guard(projectId, context);
      return result;
    },
    async "projects.sessionLayout.apply"(raw: unknown, context: HostDomainContext) {
      const { projectId, operationId, gesture } = SessionLayoutApplySchema.parse(raw);
      const authorize = () => guard(projectId, context);
      await authorize();
      const authority = await store.deviceAuthorityByHash(context.principalId!);
      if (gesture.kind === "import" && authority?.kind === "phone" && !authority.localDesktop)
        throw new Error("Only a desktop can hand over folders");
      const result = await commitLayout(
        store,
        projectId,
        operationId,
        gesture,
        !!authority?.localDesktop,
        authorize,
      );
      await authorize();
      return result;
    },
  };
}
