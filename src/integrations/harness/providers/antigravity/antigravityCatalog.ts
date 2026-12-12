import { killChild } from "../../core/child";
import {
  createProviderRetirementLedger,
  withProviderRetirement,
} from "../../core/providerRetirement";
import { applyProbedCatalog } from "../../core/catalogProbe";
import { homeDir } from "../../../../platform/tauri/fs";
import { AcpClient } from "../../core/acp";
import { providersRunOnHost, runProviderOperation } from "../../core/hostOperation";
import type { AgentModel } from "../../../../shared/model/agentModel";
import {
  createChildProcessHandle,
  execChild,
  resolveAntigravityBinary,
  spawnChild,
  watchChild,
} from "../../core/child";
import {
  antigravitySpawnCwd,
  asRecord,
  modelsFromSessionNew,
  sessionIdFromResult,
  sessionModelConfig,
} from "./antigravityProtocol";
import { parseAntigravityModels } from "./antigravityStreamProtocol";

const retirements = createProviderRetirementLedger("antigravity.catalog", killChild);

const PROBE_ID = "bycoda-antigravity-probe";
const REQUEST_TIMEOUT_MS = 12_000;
const inflight = new Map<string, Promise<void>>();

export function refreshAntigravityCatalog(accountId = "default"): Promise<void> {
  const current = inflight.get(accountId);
  if (current) return current;
  const pending = discoverAntigravityModels(undefined, accountId)
    .then((models) => applyProbedCatalog("antigravity", models))
    .finally(() => {
      inflight.delete(accountId);
    });
  inflight.set(accountId, pending);
  return pending;
}

export async function discoverAntigravityModels(
  workingDirectory?: string,
  accountId?: string,
): Promise<AgentModel[]> {
  if (providersRunOnHost() && workingDirectory === undefined) {
    const { defaultHarnessAccount } = await import("../../core/auth");
    return runProviderOperation<AgentModel[]>({
      name: "catalog.discoverAntigravity",
      accountId: accountId ?? defaultHarnessAccount("antigravity").id,
    });
  }
  const account =
    accountId && accountId !== "default"
      ? { provider: "antigravity" as const, id: accountId }
      : undefined;
  const { path, args, transport } = await resolveAntigravityBinary();
  if (transport === "stream-json") {
    // No ACP server on this machine: the CLI lists its own models.
    return parseAntigravityModels(
      await execChild(
        path,
        ["models"],
        undefined,
        "antigravity",
        undefined,
        "management",
        account?.id,
      ),
    );
  }
  const cwd = workingDirectory ?? (await homeDir());
  const probeId = `${PROBE_ID}-${crypto.randomUUID()}`;
  const probeProcess = retirements.admit(
    createChildProcessHandle(probeId, undefined, "management"),
    "antigravity.catalog",
  );
  const acp = new AcpClient(probeProcess, {
    onRequest: (id, method) => {
      const response =
        method === "session/request_permission"
          ? acp.respond(id, { outcome: { outcome: "cancelled" } })
          : acp.respondError(id, {
              code: -32601,
              message: `Method not found: ${method}`,
            });
      void response.catch(() => undefined);
    },
  });
  watchChild(
    probeProcess,
    (line) => acp.pushLine(line),
    () => acp.close(new Error("Antigravity probe exited")),
  );
  return withProviderRetirement(
    async () => {
      await spawnChild(
        probeProcess,
        path,
        args,
        antigravitySpawnCwd(path, cwd),
        account,
        "antigravity",
      );
      await acp.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            // Without this claim a compliant agent may omit configOptions from
            // session/new, leaving the catalog with nothing to enumerate.
            session: { configOptions: { boolean: {} } },
          },
          clientInfo: { name: "bycoda", version: "0.1.0" },
        },
        REQUEST_TIMEOUT_MS,
      );
      // Authentication stays in the provider's Terminal UI; never start OAuth here.
      const created = await acp.request("session/new", { cwd, mcpServers: [] }, REQUEST_TIMEOUT_MS);
      const sessionId = sessionIdFromResult(created);
      const { configId, currentValue, choices } = sessionModelConfig(created);
      if (!sessionId || choices.length === 0) return modelsFromSessionNew(created);

      // ACP reports `thought_level` only for the currently active model; probe each
      // listed model on this session so every model gets its exact reasoning options.
      const perModelConfigOptions = new Map<string, unknown>();
      const initialConfigOptions = asRecord(created)?.configOptions;
      if (currentValue && Array.isArray(initialConfigOptions)) {
        perModelConfigOptions.set(currentValue, initialConfigOptions);
      }
      const seen = new Set<string>(currentValue ? [currentValue] : []);
      for (const choice of choices) {
        if (seen.has(choice.value)) continue;
        seen.add(choice.value);
        try {
          const updated = await acp.request(
            "session/set_config_option",
            { sessionId, configId, value: choice.value },
            REQUEST_TIMEOUT_MS,
          );
          const nextOptions = asRecord(updated)?.configOptions;
          if (Array.isArray(nextOptions)) {
            perModelConfigOptions.set(choice.value, nextOptions);
          }
        } catch {
          // A single rejected model switch must not discard the rest of the catalog.
        }
      }
      return modelsFromSessionNew(created, perModelConfigOptions);
    },
    async () => {
      acp.close();
      await retirements.retire([probeProcess]);
    },
  );
}
