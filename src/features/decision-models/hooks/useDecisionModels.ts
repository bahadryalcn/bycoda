import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateDecisionAssistAvailability } from "../../decision-assist/public/decisionAssist";
import type { DecisionModelsClient } from "../model/decisionModelsClient";
import type {
  DecisionCatalogEntry,
  DecisionRouting,
  DecisionSource,
  DecisionSourceInput,
  DiscoveryCandidate,
} from "../model/decisionTypes";
import { cleanRouting } from "../model/decisionView";

/**
 * Loads and changes decision-model state through the typed client. Each slice keeps its own error,
 * so one failing read does not hide the others. API keys are passed straight to the RPC and never stored.
 */
export function useDecisionModels(client: DecisionModelsClient) {
  const [sources, setSources] = useState<DecisionSource[] | null>(null);
  const [sourcesError, setSourcesError] = useState<unknown>(null);
  const [routing, setRouting] = useState<DecisionRouting>({});
  const [localOnly, setLocalOnly] = useState(false);
  const [routingError, setRoutingError] = useState<unknown>(null);
  const [routingLoaded, setRoutingLoaded] = useState(false);
  const [found, setFound] = useState<DiscoveryCandidate[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<unknown>(null);
  const [scanIncomplete, setScanIncomplete] = useState(false);
  const [catalog, setCatalog] = useState<DecisionCatalogEntry[] | null>(null);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const [pending, setPending] = useState<Record<string, true>>({});
  const alive = useRef(true);
  const scanFlight = useRef<Promise<void> | null>(null);
  const scanGeneration = useRef(0);
  const scopeChangePending = useRef(false);
  const ownershipCheck = useRef<{ client: DecisionModelsClient; promise: Promise<boolean> } | null>(
    null,
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const track = useCallback(async <T>(key: string, action: () => Promise<T>): Promise<T> => {
    setPending((current) => ({ ...current, [key]: true }));
    try {
      return await action();
    } finally {
      if (alive.current) {
        setPending((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      }
    }
  }, []);

  const reloadSources = useCallback(async () => {
    try {
      let includeManaged = false;
      if (typeof client.sources.ownershipSupported === "function") {
        if (ownershipCheck.current?.client !== client) {
          ownershipCheck.current = {
            client,
            promise: client.sources.ownershipSupported().catch(() => false),
          };
        }
        includeManaged = await ownershipCheck.current.promise;
      }
      const result = await client.sources.list(includeManaged ? { includeManaged: true } : {});
      if (alive.current) {
        setSources(result.sources);
        setSourcesError(null);
      }
    } catch (error: unknown) {
      if (alive.current) setSourcesError(error);
    }
  }, [client]);

  const reloadRouting = useCallback(async () => {
    setRoutingError(null);
    try {
      const result = await track("routing-read", () => client.routing.get({}));
      if (!alive.current) return;
      setRouting(result.routing);
      setLocalOnly(result.localOnlyPersonalData);
      setRoutingLoaded(true);
    } catch (error: unknown) {
      if (alive.current) setRoutingError(error);
    }
  }, [client, track]);

  const scan = useCallback(
    (options?: { scopeChanged?: boolean }) => {
      if (options?.scopeChanged) scopeChangePending.current = true;
      if (scanFlight.current) return scanFlight.current;
      scanGeneration.current++;
      setScanning(true);
      setScanError(null);
      const operation = (async () => {
        try {
          const result = await client.discovery.scan({});
          const keepSameScope = !scopeChangePending.current;
          scopeChangePending.current = false;
          if (alive.current) {
            setFound((previous) =>
              keepSameScope && result.incomplete && result.found.length === 0
                ? previous
                : result.found,
            );
            setScanIncomplete(result.incomplete ?? false);
          }
        } catch (error: unknown) {
          if (alive.current) setScanError(error);
        } finally {
          scanFlight.current = null;
          if (alive.current) setScanning(false);
        }
      })();
      scanFlight.current = operation;
      return operation;
    },
    [client],
  );

  const cancelScan = useCallback(async () => {
    if (!scanFlight.current) return;
    try {
      await track("scan-cancel", () => client.discovery.cancel({}));
    } catch (error: unknown) {
      if (alive.current) setScanError(error);
    }
  }, [client, track]);

  const reloadCatalog = useCallback(async () => {
    try {
      const result = await track("catalog-read", () => client.catalog.get({}));
      if (alive.current) {
        setCatalog(result.entries);
        setCatalogError(null);
      }
    } catch (error: unknown) {
      if (alive.current) setCatalogError(error);
    }
  }, [client, track]);

  useEffect(() => {
    scopeChangePending.current = false;
    const cachedGeneration = scanGeneration.current;
    void reloadSources().catch(() => undefined);
    void reloadRouting();
    void client.discovery.results({}).then(
      (result) => {
        if (!alive.current || scanGeneration.current !== cachedGeneration) return;
        setFound(result.found);
        setScanIncomplete(result.incomplete ?? false);
        // First open with no valid scan on the Host: look once, in the background. An empty answer
        // the Host stamped with `scannedAt` is a finished scan (shown with "Scan again", and with
        // its incomplete notice when it was one), so merely opening the page never rescans.
        if (result.found.length === 0 && result.scannedAt === undefined)
          void scan().catch(() => undefined);
      },
      (error: unknown) => {
        if (alive.current && scanGeneration.current === cachedGeneration) setScanError(error);
      },
    );
    void reloadCatalog();
  }, [client, reloadSources, reloadRouting, reloadCatalog, scan]);

  const addSource = useCallback(
    async (source: DecisionSourceInput, apiKey?: string) => {
      const created = await track("add", () =>
        client.sources.add({ source, ...(apiKey ? { apiKey } : {}) }),
      );
      await reloadSources();
      invalidateDecisionAssistAvailability();
      return created;
    },
    [client, reloadSources, track],
  );

  const updateSource = useCallback(
    async (id: string, patch: Partial<DecisionSourceInput>, apiKey?: string) => {
      const updated = await track(`update:${id}`, () =>
        client.sources.update({ id, patch, ...(apiKey ? { apiKey } : {}) }),
      );
      await reloadSources();
      invalidateDecisionAssistAvailability();
      return updated;
    },
    [client, reloadSources, track],
  );

  const removeSource = useCallback(
    async (id: string) => {
      const result = await track(`remove:${id}`, () => client.sources.remove({ id }));
      await Promise.all([reloadSources(), reloadRouting()]);
      invalidateDecisionAssistAvailability();
      return result;
    },
    [client, reloadSources, reloadRouting, track],
  );

  const testSource = useCallback(
    async (id: string) => {
      const result = await track(`test:${id}`, () => client.sources.test({ id }));
      await reloadSources();
      invalidateDecisionAssistAvailability();
      return result;
    },
    [client, reloadSources, track],
  );

  const evaluateSource = useCallback(
    async (id: string) => {
      const result = await track(`evaluate:${id}`, () => client.sources.evaluate({ id }));
      await reloadSources();
      invalidateDecisionAssistAvailability();
      return result;
    },
    [client, reloadSources, track],
  );

  const saveRouting = useCallback(
    async (next: DecisionRouting) => {
      const result = await track("routing", () =>
        client.routing.set({ routing: cleanRouting(next) }),
      );
      setRouting(result.routing);
      setLocalOnly(result.localOnlyPersonalData);
      invalidateDecisionAssistAvailability();
      return result;
    },
    [client, track],
  );

  const changeLocalOnly = useCallback(
    async (value: boolean) => {
      const result = await track("routing-local-only", () =>
        client.routing.set({ localOnlyPersonalData: value }),
      );
      setRouting(result.routing);
      setLocalOnly(result.localOnlyPersonalData);
      invalidateDecisionAssistAvailability();
      return result;
    },
    [client, track],
  );

  const localAction = useCallback(
    async (kind: "start" | "stop" | "uninstall", id: string) => {
      const call = () =>
        kind === "start"
          ? client.local.start({ id })
          : kind === "stop"
            ? client.local.stop({ id })
            : client.local.uninstall({ id });
      const result = await track(`local:${id}`, call);
      if (kind === "uninstall") await Promise.all([reloadSources(), reloadRouting()]);
      else await reloadSources();
      invalidateDecisionAssistAvailability();
      return result;
    },
    [client, reloadSources, reloadRouting, track],
  );

  const isPending = (key: string) => pending[key] === true;

  return {
    sources,
    sourcesError,
    routing,
    localOnly,
    routingError,
    routingLoaded,
    found,
    scanning,
    scanError,
    scanIncomplete,
    catalog,
    catalogError,
    isPending,
    actions: {
      reloadSources,
      reloadRouting,
      reloadCatalog,
      scan,
      cancelScan,
      addSource,
      updateSource,
      removeSource,
      testSource,
      evaluateSource,
      saveRouting,
      changeLocalOnly,
      localAction,
    },
  };
}

export type DecisionModelsState = ReturnType<typeof useDecisionModels>;
