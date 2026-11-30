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
import { antigravitySpawnCwd, modelsFromSessionNew } from "./antigravityProtocol";
import { parseAntigravityModels } from "./antigravityStreamProtocol";

const retirements = createProviderRetirementLedger("antigravity.catalog", killChild);

const PROBE_ID = "bycoda-antigravity-probe";
const REQUEST_TIMEOUT_MS = 12_000;
let inflight: Promise<void> | null = null;

export function refreshAntigravityCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = discoverAntigravityModels()
    // A failed or empty probe rejects; the last live catalog (or startup seeds) stays.
    .then((models) => applyProbedCatalog("antigravity", models))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function discoverAntigravityModels(workingDirectory?: string): Promise<AgentModel[]> {
  // The window runs no provider; the Host lists the models with its own agy CLI.
  if (providersRunOnHost() && workingDirectory === undefined)
    return runProviderOperation<AgentModel[]>({ name: "catalog.discoverAntigravity" });
  const { path, args, transport } = await resolveAntigravityBinary();
  if (transport === "stream-json") {
    // No ACP server on this machine: the CLI lists its own models.
    return parseAntigravityModels(
      await execChild(path, ["models"], undefined, "antigravity", undefined, "management"),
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
        undefined,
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
      return modelsFromSessionNew(created);
    },
    async () => {
      acp.close();
      await retirements.retire([probeProcess]);
    },
  );
}
