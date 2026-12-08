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
  decodeAdvisor,
  decodeSubagents,
  pruneDelegationAccounts,
  type DelegateModelRef,
} from "../../src/shared/model/host-contracts/delegation";
import { IMAGE_MODELS_KEY } from "../../src/shared/model/host-contracts/image-models";
import type { ModelRoutingDelegation } from "../../src/shared/model/host-contracts/model-routing";

const PROPAGATED_DELEGATION_KEYS = [
  CROSS_SUBAGENTS_KEY,
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  IMAGE_MODELS_KEY,
] as const;

function collectDelegationAccountRefs(delegation: ModelRoutingDelegation): Set<string> {
  const refs = new Set<string>();
  const scan = (layer: Record<string, string> | undefined) => {
    if (!layer) return;
    const advisor = decodeAdvisor(layer[CROSS_ADVISOR_KEY]);
    if (advisor?.providerAccountId) refs.add(`${advisor.harness}\n${advisor.providerAccountId}`);
    for (const sub of decodeSubagents(layer[CROSS_SUBAGENTS_KEY])) {
      if (sub.providerAccountId) refs.add(`${sub.harness}\n${sub.providerAccountId}`);
    }
  };
  scan(delegation.global);
  for (const layer of Object.values(delegation.providers)) scan(layer);
  for (const [key, layer] of Object.entries(delegation.accounts)) {
    refs.add(key);
    scan(layer);
  }
  return refs;
}

function nextPropagatedModelSettings(
  session: { harness: string; providerAccountId?: string; modelSettings?: Record<string, string> },
  prevDelegation: ModelRoutingDelegation,
  nextDelegation: ModelRoutingDelegation,
  implicitAccounts: Readonly<Partial<Record<string, string>>>,
  removedAccounts: ReadonlySet<string>,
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
  let updated: Record<string, string> = { ...current };
  for (const key of PROPAGATED_DELEGATION_KEYS) {
    if (prevEffective[key] === nextEffective[key]) continue;
    if (current[key] !== prevEffective[key]) continue;
    changed = true;
    if (nextEffective[key] === undefined) delete updated[key];
    else updated[key] = nextEffective[key]!;
  }
  if (removedAccounts.size > 0) {
    const pruned = pruneDelegationAccounts(updated, (harness, accountId) =>
      removedAccounts.has(`${harness}\n${accountId}`),
    );
    if (pruned && pruned !== updated) {
      updated = pruned;
      changed = true;
    }
  }
  return changed ? updated : undefined;
}

/** Strips removed provider account references from all non-archived sessions on the Host. */
export async function pruneRemovedAccountsFromSessions(
  engine: ServerBindings["engine"],
  isRemoved: (harness: DelegateModelRef["harness"], accountId: string) => boolean,
): Promise<void> {
  const store = engine.store;
  const sessions = await store.sessions();
  for (const item of sessions) {
    if (item.archived) continue;
    if (await ownedByOtherWork(store, item)) continue;
    const currentSettings = item.session.modelSettings;
    const preview = pruneDelegationAccounts(currentSettings, isRemoved);
    if (!preview || preview === currentSettings) continue;
    const write = async () => {
      const current = await store.session(item.session.id);
      if (current.archived) return;
      const modelSettings = pruneDelegationAccounts(current.session.modelSettings, isRemoved);
      if (!modelSettings || modelSettings === current.session.modelSettings) return;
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
      // A single deleted or conflicted session must not fail account cleanup.
    }
  }
}

async function propagateDelegationSettings(
  engine: ServerBindings["engine"],
  prevDelegation: ModelRoutingDelegation,
  nextDelegation: ModelRoutingDelegation,
): Promise<void> {
  const store = engine.store;
  const styles = await readProviderAccountStyles(store);
  const implicitAccounts = providerImplicitAccounts(styles);
  const nextRefs = collectDelegationAccountRefs(nextDelegation);
  const removedAccounts = new Set(
    [...collectDelegationAccountRefs(prevDelegation)].filter((key) => {
      if (nextRefs.has(key)) return false;
      const [harness, accountId] = key.split("\n");
      if (!harness || !accountId) return false;
      const known = styles[harness as keyof typeof styles];
      // Only treat as a removed account when Host styles for that provider are known and omit it.
      return !!known && Object.keys(known).length > 0 && !(accountId in known);
    }),
  );
  const sessions = await store.sessions();
  for (const item of sessions) {
    if (item.archived) continue;
    if (await ownedByOtherWork(store, item)) continue;
    if (
      !nextPropagatedModelSettings(
        item.session,
        prevDelegation,
        nextDelegation,
        implicitAccounts,
        removedAccounts,
      )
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
        removedAccounts,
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
