import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../../shared/i18n";
import { remoteRequest } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections";
import {
  withDirectServer,
  type ManagedMcpConfig,
  type ManagedMcpImportResult,
  type ManagedMcpRequest,
  type McpConnectionCheck,
  type McpLoadingPolicy,
  type McpLoadingState,
  type McpOAuthServer,
} from "../model/mcp";
import {
  cacheMcpChecks,
  cacheMcpLoading,
  cacheMcpOAuth,
  getCachedMcpChecks,
  getCachedMcpLoading,
  getCachedMcpOAuth,
} from "../model/mcpSettingsCache";
import type { RemoteMcpConfigTarget } from "../model/mcpConfigTarget";
import {
  closeMcpSignInRequest,
  readMcpSignInRequests,
  requestsForScope,
  runHostSignIn,
  subscribeMcpSignInRequests,
  type McpSignInEntry,
} from "../model/mcpDeviceSignIn";

/** The browser sign-in is abandoned by the Host after this long, so polling stops with it. */
const WAIT_MS = 5 * 60_000;
const POLL_MS = 2_000;

export type McpHub = {
  loading?: McpLoadingState;
  oauth?: McpOAuthServer[];
  /** First read has not answered yet. */
  pending: boolean;
  error: string;
  saving: boolean;
  /** Hub name of the server whose browser sign-in is open. */
  waiting: string;
  /** Hub name of the server with a cancellable sign-in. */
  signingIn?: string;
  /** Hub name of the server with a sign-in or sign-out request in flight. */
  busy: string;
  /** Sessions waiting for the owner to sign in to a connection in this view's scope. */
  signInRequests?: readonly McpSignInEntry[];
  dismissError: () => void;
  refresh: () => Promise<void>;
  setMode: (mode: McpLoadingPolicy["mode"]) => Promise<void>;
  /** Replaces a damaged loading file with the on-demand default; the old file is kept. */
  repairLoading: () => Promise<void>;
  setDirect: (name: string, direct: boolean) => Promise<void>;
  signIn: (name: string) => Promise<void>;
  cancelSignIn?: () => void;
  completeCallbackUrl?: (
    name: string,
    callbackUrl: string,
  ) => Promise<"success" | "cancelled" | "failure">;
  signOut: (name: string) => Promise<void>;
  accountProfile?: (name: string) => Promise<string | undefined>;
  checkConnection?: (name: string) => Promise<McpConnectionCheck>;
  checks?: ReadonlyMap<string, McpConnectionCheck>;
  manageServer?: (
    scope: "user" | "project",
    input: ManagedMcpRequest,
  ) => Promise<
    | { name: string; revision: string; config: ManagedMcpConfig }
    | ManagedMcpImportResult
    | { removed: true }
  >;
  importServer?: (scope: "user" | "project", name: string) => Promise<ManagedMcpImportResult>;
  projectCredentials?: (
    operation: "status" | "set" | "clear",
    name: string,
    values?: Record<string, string>,
    options?: { merge?: boolean },
  ) => Promise<{ configured: boolean; kind: "http" | "stdio" }>;
};

/**
 * Owner-only Host state for MCP: the loading policy, the secret-free hub inventory and the
 * Host-held sign-ins. A global view reads without a project so only user-wide sources show.
 */
export function useMcpHub(
  cwd: string,
  globalOnly: boolean,
  remote?: RemoteMcpConfigTarget,
): McpHub {
  const scope = globalOnly ? undefined : cwd;
  const cacheKey = remote
    ? JSON.stringify([remote.machineId, remote.environmentId, remote.projectId])
    : (scope ?? "");
  const [loading, setLoading] = useState<McpLoadingState | undefined>(() =>
    getCachedMcpLoading(cacheKey),
  );
  const [oauth, setOauth] = useState<McpOAuthServer[] | undefined>(() =>
    getCachedMcpOAuth(cacheKey),
  );
  const [checkState, setCheckState] = useState<
    | {
        key: string;
        results: Map<string, McpConnectionCheck>;
      }
    | undefined
  >(() => {
    const cached = getCachedMcpChecks(cacheKey);
    const fromLoading = getCachedMcpLoading(cacheKey)?.lastChecks;
    if (!cached && !fromLoading) return undefined;
    const merged = new Map(cached);
    for (const [name, check] of Object.entries(fromLoading ?? {})) {
      const existing = merged.get(name);
      if (!existing || check.checkedAt >= existing.checkedAt) merged.set(name, check);
    }
    return merged.size ? { key: cacheKey, results: merged } : undefined;
  });
  const [pending, setPending] = useState(!loading);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [waiting, setWaiting] = useState("");
  const [signingIn, setSigningIn] = useState("");
  const [busy, setBusy] = useState("");
  const machine = useRef<RemoteMachine | undefined>(undefined);
  const activeSignIn = useRef<AbortController | undefined>(undefined);
  /** The attempt whose provider page is open in the owner's browser. */
  const browserSignIn = useRef<AbortController | undefined>(undefined);
  const epoch = useRef(0);
  const inFlight = useRef(false);
  const params = scope ? (remote ? { projectId: remote.projectId } : { cwd: scope }) : {};
  const signInRequests = requestsForScope(
    useSyncExternalStore(subscribeMcpSignInRequests, readMcpSignInRequests, readMcpSignInRequests),
    { remote, cwd: scope },
  );

  async function machineId() {
    if (remote) return remote.machineId;
    if (machine.current) return machine.current.id;
    const machines = await invoke<RemoteMachine[]>("remote_machines");
    const local = machines?.find(isLocalSyncMachine);
    if (!local) throw new Error("Local host unavailable");
    machine.current = local;
    return local.id;
  }

  function request<T>(
    target: string,
    method: string,
    data: Record<string, unknown>,
    interactive = false,
  ): Promise<T> {
    return remote
      ? remoteRequest<T>(target, method, data, false, interactive, remote.environmentId)
      : remoteRequest<T>(target, method, data);
  }

  function dropCheck(name?: string) {
    setCheckState((current) => {
      if (!name) {
        cacheMcpChecks(cacheKey, new Map());
        return undefined;
      }
      const source = current?.key === cacheKey ? current.results : getCachedMcpChecks(cacheKey);
      if (!source?.has(name)) return current;
      const results = new Map(source);
      results.delete(name);
      cacheMcpChecks(cacheKey, results);
      return results.size ? { key: cacheKey, results } : undefined;
    });
  }

  async function load(interactive = false) {
    const version = ++epoch.current;
    try {
      const target = await machineId();
      const [nextLoading, nextOauth] = await Promise.all([
        request<McpLoadingState>(
          target,
          "mcp.hub.loading.get",
          interactive ? { ...params, rescan: true } : params,
          interactive,
        ),
        request<{ servers: McpOAuthServer[] }>(target, "mcp.oauth.status", params, interactive),
      ]);
      if (version !== epoch.current) return undefined;
      const previousOauth = new Map(
        (getCachedMcpOAuth(cacheKey) ?? []).map((server) => [server.name, server]),
      );
      const mergedOauth = nextOauth.servers.map((server) => {
        const prior = previousOauth.get(server.name);
        if (
          !server.profile &&
          server.state === "signed-in" &&
          prior?.state === "signed-in" &&
          prior.inherited === server.inherited &&
          prior.profile
        )
          return { ...server, profile: prior.profile };
        return server;
      });
      cacheMcpLoading(cacheKey, nextLoading);
      cacheMcpOAuth(cacheKey, mergedOauth);
      setLoading(nextLoading);
      setOauth(mergedOauth);
      setCheckState((current) => {
        const knownNames = new Set(nextLoading.inventory?.map((server) => server.name) ?? []);
        const priorChecks =
          current?.key === cacheKey ? current.results : getCachedMcpChecks(cacheKey);
        const results = new Map<string, McpConnectionCheck>();
        for (const [name, check] of priorChecks ?? []) {
          if (knownNames.size && !knownNames.has(name)) continue;
          const prevAuth = previousOauth.get(name);
          const nextAuth = mergedOauth.find((server) => server.name === name);
          if (
            prevAuth &&
            nextAuth &&
            (prevAuth.state !== nextAuth.state || prevAuth.inherited !== nextAuth.inherited)
          )
            continue;
          results.set(name, check);
        }
        for (const [name, check] of Object.entries(nextLoading.lastChecks ?? {})) {
          const existing = results.get(name);
          if (!existing || check.checkedAt >= existing.checkedAt) results.set(name, check);
        }
        cacheMcpChecks(cacheKey, results);
        return results.size ? { key: cacheKey, results } : undefined;
      });
      setError("");
      return mergedOauth;
    } catch {
      if (version === epoch.current)
        setError(
          t("MCP session status is unavailable. Check the computer’s connection and refresh."),
        );
      return undefined;
    } finally {
      if (version === epoch.current) setPending(false);
    }
  }

  const loadOnMount = useEffectEvent(() => void load());
  // Reason: read Host-owned loading and sign-in state per view; stale replies are dropped by epoch.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps Host-owned MCP state in step while mounted; epoch drops stale replies
  useEffect(() => {
    const replies = epoch;
    loadOnMount();
    return () => {
      replies.current++;
      // A sign-in already open in the browser belongs to the owner and the Host's own deadline:
      // leaving this view must not close the address the provider is about to send them back to.
      if (activeSignIn.current !== browserSignIn.current) activeSignIn.current?.abort();
      activeSignIn.current = undefined;
    };
  }, [cacheKey]);

  const stateOf = useEffectEvent((name: string) => oauth?.find((s) => s.name === name));
  const poll = useEffectEvent(() => load());
  const finishWaiting = useEffectEvent((attempt: AbortController) => finishSignIn(attempt));
  const relayedSignIn = !!remote;
  // Reason: the browser redirect completes on the Host, so poll until the state changes or the Host gives up.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- polls the Host while one sign-in is open; cleared on completion, timeout or unmount
  useEffect(() => {
    if (!waiting || relayedSignIn) return;
    const attempt = activeSignIn.current;
    if (!attempt) return;
    const before = stateOf(waiting);
    const timer = setInterval(() => {
      void poll().then((next) => {
        const status = next?.find((server) => server.name === waiting);
        if (next && (status?.state !== before?.state || status?.inherited !== before?.inherited))
          finishWaiting(attempt);
      });
    }, POLL_MS);
    const stop = setTimeout(() => finishWaiting(attempt), WAIT_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [waiting, relayedSignIn]);

  async function savePolicy(policy: McpLoadingPolicy, repair = false) {
    if (activeSignIn.current || inFlight.current || (!remote && !machine.current)) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await request<{ policy: McpLoadingPolicy }>(
        await machineId(),
        "mcp.hub.loading.set",
        {
          mode: policy.mode,
          direct: policy.direct,
          expectedRevision: policy.revision,
          ...(repair ? { repair: true } : {}),
        },
        true,
      );
      setLoading((current) => {
        const next = current && {
          ...current,
          policy: result.policy,
          ...(repair ? { corrupt: false } : {}),
        };
        if (next) cacheMcpLoading(cacheKey, next);
        return next;
      });
    } catch {
      // Refetch first: a successful read clears errors, and this one must stay visible.
      await load();
      setError(t("Saving MCP loading failed. The previous setting is still active."));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function finishSignIn(attempt: AbortController) {
    if (activeSignIn.current !== attempt) return;
    activeSignIn.current = undefined;
    setSigningIn("");
    setBusy("");
    setWaiting("");
  }

  async function signIn(name: string) {
    if (activeSignIn.current || inFlight.current || (!remote && !machine.current)) return;
    const attempt = new AbortController();
    const { signal } = attempt;
    activeSignIn.current = attempt;
    setSigningIn(name);
    setBusy(name);
    setError("");
    let keepWaiting = false;
    try {
      const target = await machineId();
      if (signal.aborted) return;
      // The Host's start also closes a session's request for this connection on every device.
      const outcome = await runHostSignIn({
        request: (method, data) => request(target, method, data, true),
        relay: !!remote,
        name,
        params,
        signal,
        onOpened: () => {
          browserSignIn.current = attempt;
          setWaiting(name);
          for (const entry of signInRequests)
            if (entry.server === name) closeMcpSignInRequest(entry.id);
        },
        onReturned: () => {
          setSigningIn("");
          setWaiting("");
        },
        onCancelFailed: () => {
          if (signal.reason === "user" && !activeSignIn.current) setError(t("Sign-in failed"));
        },
      });
      if (outcome === "opened") {
        keepWaiting = true;
        setBusy("");
        return;
      }
      if (outcome === "outdated") setError(t("Update needed"));
      if (outcome === "aborted" || outcome === "outdated" || signal.aborted) return;
      await load();
      if (outcome === "failure" && !signal.aborted) setError(t("Sign-in failed"));
    } catch {
      if (!signal.aborted)
        setError(t("Sign-in could not be started. Check the server, then try again."));
    } finally {
      if (!keepWaiting) finishSignIn(attempt);
    }
  }

  function cancelSignIn() {
    const attempt = activeSignIn.current;
    if (!attempt) return;
    attempt.abort("user");
    finishSignIn(attempt);
  }

  async function completeCallbackUrl(
    name: string,
    callbackUrl: string,
  ): Promise<"success" | "cancelled" | "failure"> {
    const target = await machineId();
    const { status } = await request<{ status: "success" | "cancelled" | "failure" }>(
      target,
      "mcp.oauth.complete",
      { name, ...params, callbackUrl },
      true,
    );
    const attempt = activeSignIn.current;
    if (attempt) finishSignIn(attempt);
    dropCheck(name);
    await load(true);
    if (status === "failure") setError(t("Sign-in failed"));
    return status;
  }

  async function signOut(name: string) {
    if (activeSignIn.current || inFlight.current || (!remote && !machine.current)) return;
    inFlight.current = true;
    setBusy(name);
    setError("");
    try {
      await request(await machineId(), "mcp.oauth.signOut", { name, ...params }, true);
      dropCheck(name);
      await load();
    } catch {
      setError(t("Sign-out failed. Try again."));
    } finally {
      inFlight.current = false;
      setBusy("");
    }
  }

  return {
    loading,
    manageServer: loading?.managedServers
      ? async (scope, input) => {
          if (scope === "project" && !params.cwd && !params.projectId)
            throw new Error(t("Unavailable"));
          const result = await request<
            | { name: string; revision: string; config: ManagedMcpConfig }
            | ManagedMcpImportResult
            | { removed: true }
          >(
            await machineId(),
            "mcp.hub.servers",
            { ...(scope === "project" ? params : {}), ...input },
            true,
          );
          if (input.action !== "get") {
            // The last check lists the tools the owner chooses from, and it stays true.
            if (input.action !== "setReadTools") dropCheck(input.name);
            await load(true);
          }
          return result;
        }
      : undefined,
    importServer: loading?.managedServers
      ? async (scope, name) => {
          if (scope === "project" && !params.cwd && !params.projectId)
            throw new Error(t("Unavailable"));
          const result = await request<ManagedMcpImportResult>(
            await machineId(),
            "mcp.hub.servers",
            { ...(scope === "project" ? params : {}), action: "import", name },
            true,
          );
          await load(true);
          return result;
        }
      : undefined,
    oauth,
    pending,
    error,
    saving,
    waiting,
    signingIn,
    busy,
    signInRequests,
    dismissError: () => setError(""),
    refresh: async () => void (await load(true)),
    setMode: async (mode) => {
      if (loading && !loading.corrupt) await savePolicy({ ...loading.policy, mode });
    },
    repairLoading: async () => {
      if (loading?.corrupt)
        await savePolicy({ ...loading.policy, mode: "onDemand", direct: [] }, true);
    },
    setDirect: async (name, direct) => {
      if (loading && !loading.corrupt)
        await savePolicy(withDirectServer(loading.policy, name, direct));
    },
    signIn,
    cancelSignIn,
    completeCallbackUrl,
    signOut,
    checks: checkState?.key === cacheKey ? checkState.results : undefined,
    checkConnection: loading?.connectionChecks
      ? async (name) => {
          const version = epoch.current;
          setCheckState((current) => {
            if (current?.key !== cacheKey || !current.results.has(name)) return current;
            const results = new Map(current.results);
            results.delete(name);
            return { key: cacheKey, results };
          });
          const result = await request<McpConnectionCheck>(
            await machineId(),
            "mcp.hub.probe",
            { ...params, name },
            true,
          );
          if (version === epoch.current) {
            setCheckState((current) => {
              const results = new Map(
                current?.key === cacheKey ? current.results : getCachedMcpChecks(cacheKey),
              );
              results.set(name, result);
              cacheMcpChecks(cacheKey, results);
              return { key: cacheKey, results };
            });
            // A probe can invalidate a previously signed-in token on the Host.
            // Refresh before polling a new login so the transition back to
            // signed-in is visible even if the redirect completes immediately.
            if (
              "failed" in result &&
              result.reason === "sign-in" &&
              oauth?.some((server) => server.name === name && server.state === "signed-in")
            )
              await load();
          }
          return result;
        }
      : undefined,
    accountProfile: async (name) => {
      const version = epoch.current;
      const result = await request<{ servers: McpOAuthServer[] }>(
        await machineId(),
        "mcp.oauth.status",
        { ...params, profileFor: name },
      );
      const profile = result.servers.find((server) => server.name === name)?.profile;
      if (profile && version === epoch.current) {
        setOauth((current) => {
          const next = current?.map((server) =>
            server.name === name && server.state === "signed-in" ? { ...server, profile } : server,
          );
          if (next) cacheMcpOAuth(cacheKey, next);
          return next;
        });
      }
      return profile;
    },
    projectCredentials:
      scope || loading?.managedServers
        ? async (operation, name, values, options) => {
            const result = await request<{ configured: boolean; kind: "http" | "stdio" }>(
              await machineId(),
              `mcp.projectCredentials.${operation}`,
              {
                ...(!scope
                  ? { global: true }
                  : remote
                    ? { projectId: remote.projectId }
                    : { cwd: scope }),
                name,
                ...(values && { values }),
                ...(operation === "set" && options?.merge ? { merge: true } : {}),
              },
              true,
            );
            if (operation !== "status") {
              dropCheck(name);
              setLoading((current) => {
                if (!current?.inventory) return current;
                const next = {
                  ...current,
                  inventory: current.inventory.map((server) =>
                    server.name === name
                      ? { ...server, projectCredentialsConfigured: result.configured }
                      : server,
                  ),
                };
                cacheMcpLoading(cacheKey, next);
                return next;
              });
              await load();
            }
            return result;
          }
        : undefined,
  };
}
