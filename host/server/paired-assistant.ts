import { assistantDomain } from "../domains/assistant/service";
import type { HostDomainContext } from "../domains/context";
import type { ServerBindings } from "./bindings";

/**
 * `assistant.request` of a paired device. A phone shows only messages with a project list, so an
 * answer that cannot name its projects, and every later one written from it, would vanish there.
 * While nothing is hidden or locked for that phone the Host lists the projects such an answer is
 * known to touch, and the phone checks them as usual. Every read decides this anew.
 */
export function pairedAssistantDomain(
  dependencies: Pick<ServerBindings, "assistant" | "engine" | "desktop">,
) {
  const { store } = dependencies.engine;
  const request = assistantDomain(dependencies.assistant, store);
  return async (raw: unknown, context: HostDomainContext) => {
    const result = await request(raw, context);
    const unplaced = [result.message, ...(result.messages ?? [])].flatMap((message) =>
      message?.unverifiedToolContext && !message.projectIds && message.visibilityProjectIds
        ? message
        : [],
    );
    if (!unplaced.length || !context.principalId) return result;
    const device = await store.deviceAuthorityByHash(context.principalId);
    if (device?.kind !== "phone" || device.localDesktop) return result;
    const { live } = dependencies.desktop;
    if (!live.nothingConcealed(live.groupLock.access(context.principalId))) return result;
    for (const message of unplaced) message.projectIds = message.visibilityProjectIds;
    return result;
  };
}
