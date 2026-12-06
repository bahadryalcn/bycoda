import { useCallback, useEffect, useState } from "react";
import { isHostAuthorizationRefusal } from "../../connections/public/remoteFailure";
import type { OwnerSecret, SecretsClient } from "../model/secretsClient";
import { secretsLoadReason } from "../model/secretsLoadReason";

export type OwnerSecretsState =
  | { status: "loading" }
  | { status: "error"; reason?: string; revoked?: boolean }
  | {
      status: "ready";
      secrets: OwnerSecret[];
      projectNames: Map<string, string>;
      projectPaths: Map<string, string>;
      projectsFailed: boolean;
      loadedAt: number;
    };

/** Loads saved secrets and project names; `reload` re-reads after a removal or a failure. */
export function useOwnerSecrets(client: SecretsClient | null) {
  const [state, setState] = useState<OwnerSecretsState>({ status: "loading" });
  const [reloading, setReloading] = useState(false);
  const [version, setVersion] = useState(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs saved secrets and project metadata with the active Host client and reload counter.
  useEffect(() => {
    if (!client) return;
    let current = true;
    setReloading(version > 0);
    void (async () => {
      try {
        let projectsFailed = false;
        const [listed, projects] = await Promise.all([
          client.list(),
          // Names are a nicety: a failed project read still shows the secrets by id when unlocked.
          client.projects().catch(() => {
            projectsFailed = true;
            return [];
          }),
        ]);
        if (current)
          setState({
            status: "ready",
            secrets: listed.secrets,
            projectNames: new Map(projects.map((project) => [project.id, project.name])),
            projectPaths: new Map(projects.map((project) => [project.id, project.cwd])),
            projectsFailed,
            loadedAt: Date.now(),
          });
      } catch (reason) {
        if (current)
          setState({
            status: "error",
            reason: secretsLoadReason(reason),
            revoked: isHostAuthorizationRefusal(reason),
          });
      } finally {
        if (current) setReloading(false);
      }
    })();
    return () => {
      current = false;
    };
  }, [client, version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return {
    state: client ? state : ({ status: "error" } as OwnerSecretsState),
    reloading,
    reload,
  };
}
