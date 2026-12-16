import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RemoteMcpConfigTarget } from "../model/mcpConfigTarget";
import {
  deleteCachedRemoteManagedIntegrations,
  discoverRemoteManagedIntegrations,
  getCachedRemoteManagedIntegrations,
  invalidateRemoteManagedIntegrations,
  remoteManagedIntegrationsScopeKey,
  setCachedRemoteManagedIntegrations,
  type ManagedIntegrationId,
} from "../model/remoteManagedIntegrations";

type ScopeState = {
  scopeKey: string | null;
  providers: ManagedIntegrationId[];
};

/**
 * Connected Bycoda-managed integrations for a trusted remote Host scope.
 * Never falls back to local desktop state, isolates every Host/scope cache entry,
 * and drops stale or aborted replies when switching targets or refreshing.
 */
export function useRemoteManagedIntegrations(
  remote: RemoteMcpConfigTarget | undefined,
  globalOnly: boolean,
): {
  providers: ManagedIntegrationId[];
  refresh: () => Promise<void>;
} {
  const scopeKey = remote ? remoteManagedIntegrationsScopeKey(remote, globalOnly) : null;
  const [state, setState] = useState<ScopeState>(() => ({
    scopeKey,
    providers: scopeKey ? (getCachedRemoteManagedIntegrations(scopeKey) ?? []) : [],
  }));
  const epoch = useRef(0);
  const activeController = useRef<AbortController | undefined>(undefined);

  async function run(interactive: boolean): Promise<void> {
    activeController.current?.abort();
    activeController.current = undefined;
    const version = ++epoch.current;
    if (!remote || !scopeKey) {
      setState({ scopeKey, providers: [] });
      return;
    }
    const controller = new AbortController();
    activeController.current = controller;
    if (interactive) invalidateRemoteManagedIntegrations(remote);
    const outcome = await discoverRemoteManagedIntegrations(remote, {
      globalOnly,
      interactive,
      signal: controller.signal,
    });
    if (activeController.current === controller) activeController.current = undefined;
    if (controller.signal.aborted || version !== epoch.current) return;
    if (outcome.kind === "ready") {
      setCachedRemoteManagedIntegrations(scopeKey, outcome.providers);
      setState({ scopeKey, providers: outcome.providers });
      return;
    }
    if (outcome.kind === "unavailable" || outcome.kind === "error") {
      deleteCachedRemoteManagedIntegrations(scopeKey);
      setState({ scopeKey, providers: [] });
    }
  }

  const loadForScope = useEffectEvent(() => {
    void run(false).catch(() => undefined);
  });

  // Reason: discover remote Host managed integrations for the active trusted scope; abort drops stale replies.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- discovers managed integrations for the selected remote scope; epoch and abort drop stale replies
  useEffect(() => {
    if (!scopeKey) return;
    loadForScope();
    return () => {
      epoch.current += 1;
      activeController.current?.abort();
      activeController.current = undefined;
    };
  }, [scopeKey]);

  const providers = state.scopeKey === scopeKey ? state.providers : [];

  return {
    providers,
    refresh: () => run(true),
  };
}
