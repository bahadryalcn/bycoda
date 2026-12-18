import { useMemo, useRef, type ReactNode } from "react";
import { modelDisplayName } from "../../sessions/public/modelDisplayName";
import { useQuery } from "@tanstack/react-query";
import { machineProjects } from "../../automations/model/machineSnapshot";
import { pathKey } from "../../../shared/lib/paths";
import { t } from "../../../shared/i18n";
import { remoteRequest } from "../model/connections";
import { hostImplicitAccount } from "../../../shared/model/helperSettings";
import { usableHostAccounts } from "../../providers/public/providerAccountId";
import { parseRemotePath } from "../model/remoteProjects";
import type {
  HostDescriptor,
  HostModelCatalog,
  RemoteMachine,
  RemoteProvider,
} from "../model/protocol";
import { requireHostDescriptor } from "../model/protocol";
import { remoteModelControls } from "../model/remoteModels";
import { remoteHostAccountUsage } from "../model/remoteAccountQuota";
import type { HarnessId, AgentModel } from "../../sessions";
import {
  LOCAL_MODEL_SOURCE,
  ModelSourceContext,
  type ModelSource,
} from "../../sessions/public/modelSource";

export function hostModelSource(
  id: string,
  descriptor: HostDescriptor | undefined,
  catalog: HostModelCatalog | undefined,
  savedModel: string,
  savedSettings: Record<string, string>,
  refresh: () => void,
  label?: string,
  machine?: Pick<RemoteMachine, "id" | "environmentId" | "localHost">,
): ModelSource {
  const modelsFor = (harness: HarnessId) => catalog?.models[harness as RemoteProvider] ?? [];
  return {
    id,
    ...(machine?.localHost ? { local: true } : {}),
    label,
    // Missing account metadata on older Hosts must not select desktop credentials.
    accounts: Object.fromEntries(
      Object.entries(catalog?.accounts ?? {}).map(([provider, profiles]) => [
        provider,
        usableHostAccounts(profiles),
      ]),
    ),
    accountsKnown: (harness) =>
      !!catalog?.accounts?.[harness as "claude" | "codex" | "grok" | "antigravity"],
    implicitAccount: (harness) =>
      hostImplicitAccount(
        catalog?.accounts?.[harness as "claude" | "codex" | "grok" | "antigravity"],
      ),
    modelsFor,
    resolve: (harness, model = "") => {
      const controls = remoteModelControls(
        catalog,
        harness as RemoteProvider,
        model,
        model === savedModel ? savedSettings : {},
        savedModel,
      );
      return {
        ...(controls.model ?? {
          id: model,
          harness,
          name: model ? modelDisplayName(model, harness) : t("Loading models…"),
          nativeId: model.replace(/^[a-z]+:/, ""),
        }),
        settings: controls.settings,
      } satisfies AgentModel;
    },
    find: (model) =>
      Object.values(catalog?.models ?? {})
        .flat()
        .find((entry) => entry.id === model),
    available: (harness) => descriptor?.providers.includes(harness as RemoteProvider) ?? false,
    probed: () => !!descriptor,
    refresh,
    ...(!machine?.localHost &&
    machine?.id &&
    machine.environmentId &&
    descriptor?.capabilities.includes("usage.limits.read")
      ? { usage: remoteHostAccountUsage(machine.id, machine.environmentId) }
      : {}),
  };
}

/** Poll interval while a provider is still pending: 1 s for ~10 polls, 5 s for 4 more, then 15 s. */
export function pendingCatalogRefetchMs(polls: number) {
  if (polls < 10) return 1_000;
  if (polls < 14) return 5_000;
  return 15_000;
}

/** Catalog ownership follows the execution target, never the desktop context.
 * Reading a catalog does not register a project or alter the host's defaults. */
export function HostModelSource({
  machine,
  cwd,
  model,
  values,
  local = false,
  children,
}: {
  machine?: RemoteMachine;
  cwd: string;
  model: string;
  values: Record<string, string>;
  local?: boolean;
  children: ReactNode;
}) {
  const pendingPolls = useRef(0);
  const query = useQuery({
    queryKey: ["models", "host-form", machine?.id, machine?.endpoint, machine?.environmentId, cwd],
    enabled: !local && !!machine,
    queryFn: async () => {
      const [descriptor, projects] = await Promise.all([
        remoteRequest<HostDescriptor>(machine!.id, "environment.describe"),
        cwd ? machineProjects(machine!) : [],
      ]);
      const hostPath = parseRemotePath(cwd)?.hostPath ?? cwd;
      const project = projects.find((entry) => pathKey(entry.cwd) === pathKey(hostPath));
      const catalog = await remoteRequest<HostModelCatalog>(machine!.id, "models.list", {
        ...(project ? { projectId: project.id } : {}),
        progressive: true,
      });
      if (!catalog?.models || !catalog.errors) throw new Error("Invalid host model catalog");
      return { descriptor: requireHostDescriptor(descriptor), catalog };
    },
    staleTime: 30_000,
    retry: false,
    refetchInterval: (state) => {
      if (!state.state.data?.catalog.pending?.length) {
        pendingPolls.current = 0;
        return false;
      }
      return pendingCatalogRefetchMs(pendingPolls.current++);
    },
  });
  const source = useMemo(
    () =>
      local
        ? LOCAL_MODEL_SOURCE
        : hostModelSource(
            JSON.stringify([machine?.id, machine?.endpoint, machine?.environmentId, cwd]),
            query.data?.descriptor,
            query.data?.catalog,
            model,
            values,
            () => {
              if (machine) void query.refetch();
            },
            machine?.name,
            machine,
          ),
    [local, machine, cwd, query.data, query.refetch, model, values],
  );
  return <ModelSourceContext.Provider value={source}>{children}</ModelSourceContext.Provider>;
}
