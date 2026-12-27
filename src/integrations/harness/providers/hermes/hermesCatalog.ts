import { killChild } from "../../core/child";
import {
  createProviderRetirementLedger,
  withProviderRetirement,
} from "../../core/providerRetirement";
import { applyProbedCatalog } from "../../core/catalogProbe";
import { homeDir } from "../../../../platform/tauri/fs";
import type { AgentModel } from "../../../../features/sessions/model/models";
import { AcpClient } from "../../core/acp";
import {
  createChildProcessHandle,
  resolveHermesBinary,
  spawnChild,
  watchChild,
} from "../../core/child";
import { modelsFromHermesSession } from "./hermesProtocol";

const retirements = createProviderRetirementLedger("hermes.catalog", killChild);

const PROBE_ID = "bycoda-hermes-probe";
/**
 * Hermes loads every plugin and asks each signed-in provider for its models before it answers
 * `session/new`: about 30 s, and 79 s measured on a busy PC. Nothing waits for this list, so the
 * limit only has to end a probe that hangs.
 */
const DISCOVERY_TIMEOUT_MS = 180_000;

let inflight: Promise<void> | null = null;

export function refreshHermesCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = discoverHermesModels()
    .then((models) => applyProbedCatalog("hermes", models))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function discoverHermesModels(workingDirectory?: string): Promise<AgentModel[]> {
  const { path } = await resolveHermesBinary();
  const cwd = workingDirectory ?? (await homeDir());
  const probeId = `${PROBE_ID}-${crypto.randomUUID()}`;
  const probeProcess = retirements.admit(
    createChildProcessHandle(probeId, undefined, "management"),
    "hermes.catalog",
  );
  const acp = new AcpClient(probeProcess, {
    onRequest: (id, method) => {
      void acp
        .respondError(id, {
          code: -32601,
          message: `Method not found: ${method}`,
        })
        .catch(() => undefined);
    },
  });

  const stop = () => {
    acp.close();
    return retirements.retire([probeProcess]);
  };

  watchChild(
    probeProcess,
    (line) => acp.pushLine(line),
    () => acp.close(new Error("Hermes catalog probe exited")),
  );

  return withProviderRetirement(
    async () => {
      await spawnChild(probeProcess, path, ["acp"], cwd, undefined, "hermes");
      return await withTimeout(
        DISCOVERY_TIMEOUT_MS,
        async () => {
          await acp.request(
            "initialize",
            {
              protocolVersion: 1,
              clientCapabilities: {
                fs: { readTextFile: false, writeTextFile: false },
                terminal: false,
              },
              clientInfo: { name: "bycoda", version: "0.1.0" },
            },
            DISCOVERY_TIMEOUT_MS,
          );
          const created = await acp.request<unknown>(
            "session/new",
            { cwd, mcpServers: [] },
            DISCOVERY_TIMEOUT_MS,
          );
          return modelsFromHermesSession(created);
        },
        () => {
          void stop();
        },
      );
    },
    async () => {
      await stop();
    },
  );
}

function withTimeout<T>(ms: number, run: () => Promise<T>, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error("Hermes model discovery timed out"));
    }, ms);
    void run().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
