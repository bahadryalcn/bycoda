import { useEffect, useState } from "react";
import {
  readProjectMcpHub,
  matchesMcpAlias,
  remoteMcpProjectTarget,
  type McpHubServer,
} from "../../settings/public/mcp";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { t } from "../../../shared/i18n";
import {
  describeMcpConfigWarnings,
  getCachedMcpSettings,
  loadMcpSettings,
  subscribeMcpSettings,
  type McpSettingsSnapshot,
} from "../../settings/public/mcpSettingsCache";
import type { HarnessId } from "../model/session";
import { hubMcpChoices, type McpChoice } from "../model/mcpPicker";

export type ComposerMcpCatalog = {
  connections: McpChoice[];
  /** Claude health by server name; empty for other harnesses. */
  status: ReadonlyMap<string, string>;
  loading: boolean;
  error: string;
};

type ScopedMcpCatalog = ComposerMcpCatalog & { scope: string };

const NO_CONNECTIONS: McpChoice[] = [];
const NO_STATUS: ReadonlyMap<string, string> = new Map();
const IDLE: ComposerMcpCatalog = {
  connections: NO_CONNECTIONS,
  status: NO_STATUS,
  loading: false,
  error: "",
};
const LOADING: ComposerMcpCatalog = { ...IDLE, loading: true };

/** One MCP read is valid for a single execution directory and health mode. */
export function mcpCatalogScope(executionCwd: string, claudeHealth: boolean): string {
  return `${claudeHealth ? "claude" : "plain"}\n${executionCwd}`;
}

export function claudeMcpStatus(servers: McpSettingsSnapshot["servers"]): Map<string, string> {
  return new Map(
    servers
      .filter((server) => server.provider === "claude")
      .map((server): [string, string] => [server.name, server.status]),
  );
}

/** An empty list with unreadable files is a failed read, not "No MCP servers found". */
export function mcpCatalogError(snapshot: McpSettingsSnapshot): string {
  if (snapshot.error || snapshot.servers.length > 0 || !snapshot.configWarnings?.length)
    return snapshot.error;
  return `${t("Some MCP configuration files could not be read, so their servers are not listed.")}\n${describeMcpConfigWarnings(snapshot.configWarnings)}`;
}

/** Rejects a read that belongs to another scope than the one being shown. */
export function visibleMcpCatalog(
  state: ScopedMcpCatalog | null,
  scope: string,
  active: boolean,
): ComposerMcpCatalog {
  if (state && state.scope === scope) return state;
  return active ? LOADING : IDLE;
}

/**
 * Read-only MCP server list for the composer's picker. It subscribes only while
 * `active`, and a snapshot that arrives after the scope changed or the picker
 * closed is dropped. Which servers are tagged on the draft stays with the
 * Composer's draft owner.
 */
export function useComposerMcpCatalog(input: {
  executionCwd: string;
  projectCwd?: string;
  harness: HarnessId;
  active: boolean;
}): ComposerMcpCatalog & { reset(): void } {
  const { executionCwd, projectCwd = executionCwd, harness, active } = input;
  const claudeHealth = harness === "claude";
  const scope = JSON.stringify([mcpCatalogScope(executionCwd, claudeHealth), projectCwd, harness]);
  const [state, setState] = useState<ScopedMcpCatalog | null>(null);

  /** Opening the picker shows a loading list rather than the previous one. */
  const reset = () => {
    setState({ ...LOADING, scope });
  };

  // Reason: read both inventories while the picker is open and ignore replies for closed scopes.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    let latest: McpSettingsSnapshot | undefined;
    let inventory: McpHubServer[] = [];
    let discoveryWarning = "";
    const apply = (snapshot: McpSettingsSnapshot) => {
      if (cancelled) return;
      latest = snapshot;
      const servers = snapshot.servers.filter(
        (row) =>
          !inventory.some(
            (entry) =>
              (entry.gatewayClient || entry.connectionScope) &&
              entry.aliases.some((alias) => matchesMcpAlias(alias, row)),
          ),
      );
      const hub = hubMcpChoices(inventory, servers, harness);
      setState({
        scope,
        connections: [...servers, ...hub],
        status: claudeMcpStatus(snapshot.servers),
        error: discoveryWarning || (hub.length ? "" : mcpCatalogError(snapshot)),
        loading: false,
      });
    };
    async function load() {
      const source = parseRemotePath(projectCwd);
      const remote = source ? await remoteMcpProjectTarget(projectCwd) : undefined;
      if (cancelled) return;
      const discoveryCwd = source?.hostPath ?? executionCwd;
      stop = subscribeMcpSettings(discoveryCwd, apply, false, remote);
      const cached = getCachedMcpSettings(discoveryCwd, false, remote);
      if (cached) apply(cached);
      void loadMcpSettings(discoveryCwd, false, { claudeHealth, remote }).catch(() => undefined);
      const reply = await readProjectMcpHub(projectCwd, remote).catch(() => undefined);
      inventory = reply?.inventory ?? [];
      if (reply?.discovery?.warnings.length)
        discoveryWarning = `${t("Some MCP settings could not be imported.")}\n${[
          ...new Set(reply.discovery.warnings.map(({ path }) => path)),
        ].join("\n")}`;
      if (latest) apply(latest);
    }
    void load().catch(() => {
      if (!cancelled)
        setState({ ...IDLE, scope, error: t("Could not load MCP computers and projects.") });
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [active, claudeHealth, executionCwd, harness, projectCwd, scope]);

  const view = visibleMcpCatalog(state, scope, active);
  return {
    connections: view.connections,
    status: view.status,
    loading: view.loading,
    error: view.error,
    reset,
  };
}
