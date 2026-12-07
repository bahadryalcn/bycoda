import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { hostModelRoutingService } from "../model-routing/runtime";
import { catalogFactsDomain } from "../model-routing/catalog-facts";
import { createModelRoutingDomainService } from "../domains/model-routing/service";
import { resolveHelpers } from "../model-routing/helpers";
import {
  providerImplicitAccounts,
  readProviderAccountStyles,
} from "../providers/provider-account-styles";
import { ownedByOtherWork } from "../sessions/session-owner";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import { IMAGE_MODELS_KEY } from "../../src/shared/model/host-contracts/image-models";
import type { ModelRoutingDelegation } from "../../src/shared/model/host-contracts/model-routing";

const PROPAGATED_DELEGATION_KEYS = [
  CROSS_SUBAGENTS_KEY,
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  IMAGE_MODELS_KEY,
] as const;

function nextPropagatedModelSettings(
  session: { harness: string; providerAccountId?: string; modelSettings?: Record<string, string> },
  prevDelegation: ModelRoutingDelegation,
  nextDelegation: ModelRoutingDelegation,
  implicitAccounts: Readonly<Partial<Record<string, string>>>,
): Record<string, string> | undefined {
  const prevEffective = resolveHelpers({
    delegation: prevDelegation,
    target: session,
    implicitAccounts,
  }).settings;
  const nextEffective = resolveHelpers({
    delegation: nextDelegation,
    target: session,
    implicitAccounts,
  }).settings;
  const current = session.modelSettings ?? {};
  let changed = false;
  const updated: Record<string, string> = { ...current };
  for (const key of PROPAGATED_DELEGATION_KEYS) {
    if (prevEffective[key] === nextEffective[key]) continue;
    if (current[key] !== prevEffective[key]) continue;
    changed = true;
    if (nextEffective[key] === undefined) delete updated[key];
    else updated[key] = nextEffective[key]!;
  }
  return changed ? updated : undefined;
}

async function propagateDelegationSettings(
  engine: ServerBindings["engine"],
  prevDelegation: ModelRoutingDelegation,
  nextDelegation: ModelRoutingDelegation,
): Promise<void> {
  const store = engine.store;
  const implicitAccounts = providerImplicitAccounts(await readProviderAccountStyles(store));
  const sessions = await store.sessions();
  for (const item of sessions) {
    if (item.archived) continue;
    if (await ownedByOtherWork(store, item)) continue;
    if (
      !nextPropagatedModelSettings(item.session, prevDelegation, nextDelegation, implicitAccounts)
    )
      continue;
    const write = async () => {
      const current = await store.session(item.session.id);
      if (current.archived) return;
      const modelSettings = nextPropagatedModelSettings(
        current.session,
        prevDelegation,
        nextDelegation,
        implicitAccounts,
      );
      if (!modelSettings) return;
      await store.save(
        {
          ...current,
          revision: current.revision + 1,
          session: {
            ...current.session,
            modelSettings,
          },
        },
        { type: "session.metadata", patch: {} },
      );
    };
    try {
      if (typeof engine.sessionStoreWrite === "function")
        await engine.sessionStoreWrite(item.session.id, write);
      else await write();
    } catch {
      // A single deleted or conflicted session must not fail saving Settings > Models.
    }
  }
}

export async function handleModelRoutingRpc(
  dependencies: Pick<ServerBindings, "engine" | "featureDirectory">,
  request: OwnerRpcRequest,
): Promise<void> {
  const routingService = hostModelRoutingService(dependencies.engine.store);
  const service = createModelRoutingDomainService(routingService);
  switch (request.input.method) {
    case "modelRouting.get":
      request.result = await service.get(request.params, request.domainContext);
      break;
    case "modelRouting.save": {
      const prev = await routingService.get();
      const saved = await service.save(request.params, request.domainContext);
      request.result = saved;
      if (JSON.stringify(prev.delegation) !== JSON.stringify(saved.state.delegation)) {
        await propagateDelegationSettings(
          dependencies.engine,
          prev.delegation,
          saved.state.delegation,
        );
      }
      break;
    }
    case "modelRouting.status":
      request.result = await service.status(request.params, request.domainContext);
      break;
    case "modelRouting.resolve":
      request.result = await service.resolve(request.params, request.domainContext);
      break;
    case "modelRouting.catalogFacts":
      request.result = await catalogFactsDomain(dependencies.featureDirectory).catalogFacts(
        request.params,
        request.domainContext,
      );
      break;
  }
}
