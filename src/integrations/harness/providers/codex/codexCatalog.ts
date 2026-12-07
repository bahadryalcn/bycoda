import { killChild } from "../../core/child";
import { humanizeModelId } from "../../../../shared/model/modelNameFromId";
import {
  createProviderRetirementLedger,
  withProviderRetirement,
} from "../../core/providerRetirement";
import { applyProbedCatalog } from "../../core/catalogProbe";
import { homeDir } from "../../../../platform/tauri/fs";
import { defaultHarnessAccount } from "../../core/auth";
import { PRODUCT_IDENTITY } from "../../../../shared/lib/productIdentity";
import {
  withAutoCompactSettings,
  type AgentModel,
  type ModelSetting,
  type ModelSettingChoice,
} from "../../../../features/sessions/model/models";
import {
  createChildProcessHandle,
  resolveCodexBinary,
  spawnChild,
  watchChild,
} from "../../core/child";
import { asRecord, stringField } from "./codexProtocol";
import { JsonRpcClient } from "../../core/jsonRpc";

const retirements = createProviderRetirementLedger("codex.catalog", killChild);

const PROBE_ID = "bycoda-codex-probe";
const DISCOVERY_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 12_000;

export class CodexCatalogSignedOut extends Error {
  constructor() {
    super("Codex CLI is not authenticated. Run `codex login` and try again.");
  }
}

const REASONING_LABELS: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
};

let inflight: Promise<void> | null = null;

/** `accountId` is the default account the window named; the Host cannot read the window's list. */
export function refreshCodexCatalog(accountId?: string): Promise<void> {
  if (inflight) return inflight;
  inflight = discoverCodexModels(undefined, accountId)
    .then((models) => applyProbedCatalog("codex", models))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function discoverCodexModels(
  workingDirectory?: string,
  accountId?: string,
): Promise<AgentModel[]> {
  const { path } = await resolveCodexBinary();
  const cwd = workingDirectory ?? (await homeDir());
  const probeId = `${PROBE_ID}-${crypto.randomUUID()}`;
  const probeProcess = retirements.admit(
    createChildProcessHandle(probeId, undefined, "management"),
    "codex.catalog",
  );
  const rpc = new JsonRpcClient(
    probeProcess,
    {
      onRequest: (id) => {
        void rpc.respond(id, {}).catch(() => undefined);
      },
    },
    { includeJsonrpc: false, label: "codex-probe" },
  );

  const stop = () => {
    rpc.close();
    return retirements.retire([probeProcess]);
  };

  watchChild(
    probeProcess,
    (line) => rpc.pushLine(line),
    () => rpc.close(new Error("Codex probe exited")),
  );

  return withProviderRetirement(
    async () => {
      // The catalog depends on the signed-in account; probe the session account.
      const account = accountId
        ? { provider: "codex" as const, id: accountId }
        : defaultHarnessAccount("codex");
      await spawnChild(probeProcess, path, ["app-server"], cwd, account, "codex");
      return await withTimeout(
        DISCOVERY_TIMEOUT_MS,
        async () => {
          await rpc.request(
            "initialize",
            {
              clientInfo: {
                name: "bycoda",
                title: PRODUCT_IDENTITY.displayName,
                version: "0.1.0",
              },
              capabilities: { experimentalApi: true },
            },
            REQUEST_TIMEOUT_MS,
          );
          await rpc.notify("initialized", undefined);

          const account = await rpc
            .request<{
              account?: unknown;
              requiresOpenaiAuth?: boolean;
            }>("account/read", {}, REQUEST_TIMEOUT_MS)
            .catch(() => null);

          if (account && !account.account && account.requiresOpenaiAuth) {
            throw new CodexCatalogSignedOut();
          }

          return await listAllModels(rpc);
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

async function listAllModels(rpc: JsonRpcClient): Promise<AgentModel[]> {
  const models: AgentModel[] = [];
  const rows: unknown[] = [];
  let cursor: string | null | undefined;
  do {
    const response = await rpc.request<{
      data?: unknown[];
      nextCursor?: string | null;
    }>("model/list", cursor ? { cursor } : {}, REQUEST_TIMEOUT_MS);
    const page = Array.isArray(response.data) ? response.data : [];
    rows.push(...page);
    for (const row of page) {
      const model = parseModel(row);
      if (model) models.push(model);
    }
    cursor = response.nextCursor ?? null;
  } while (cursor);

  return orderDefaultFirst(uniqueByNative(models), rows);
}

export function parseCodexModelList(data: unknown[]): AgentModel[] {
  return orderDefaultFirst(
    uniqueByNative(
      data.flatMap((row) => {
        const model = parseModel(row);
        return model ? [model] : [];
      }),
    ),
    data,
  );
}

function parseModel(raw: unknown): AgentModel | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (rec.hidden === true) return null;
  const nativeId = stringField(rec, "model") ?? stringField(rec, "slug") ?? stringField(rec, "id");
  if (!nativeId) return null;
  const name = formatDisplayName(
    stringField(rec, "displayName") ?? stringField(rec, "name") ?? humanizeModelId(nativeId),
  );
  const settings = parseModelSettings(rec);
  const contextWindow = [rec.contextWindow, rec.context_window].find(
    (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0,
  );
  return withAutoCompactSettings({
    id: `codex:${nativeId}`,
    harness: "codex",
    name,
    nativeId,
    ...(contextWindow ? { contextWindow } : {}),
    ...(settings.length > 0 ? { settings } : {}),
  });
}

/** Known speed tier names; a tier the catalog adds later reads as its id in sentence case. */
const TIER_LABELS: Record<string, string> = {
  fast: "Fast",
  priority: "Fast",
  ultrafast: "Ultrafast",
  flex: "Flex",
};

function tierLabel(id: string): string {
  return TIER_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1).replace(/[-_]/g, " ");
}

function parseModelSettings(rec: Record<string, unknown>): ModelSetting[] {
  const settings: ModelSetting[] = [];
  const efforts = Array.isArray(rec.supportedReasoningEfforts) ? rec.supportedReasoningEfforts : [];
  const effortOptions: ModelSettingChoice[] = [];
  let defaultEffort: string | undefined;
  for (const entry of efforts) {
    if (typeof entry === "string") {
      effortOptions.push({
        value: entry,
        label: REASONING_LABELS[entry] ?? entry,
      });
      continue;
    }
    const row = asRecord(entry);
    const value = stringField(row, "reasoningEffort") ?? stringField(row, "id");
    if (!value) continue;
    effortOptions.push({
      value,
      label: REASONING_LABELS[value] ?? stringField(row, "label") ?? value,
    });
  }
  const defaultRaw = stringField(rec, "defaultReasoningEffort");
  if (defaultRaw) defaultEffort = defaultRaw;
  if (effortOptions.length > 0) {
    settings.push({
      id: "reasoningEffort",
      label: "Reasoning",
      kind: "select",
      value: defaultEffort ?? effortOptions[0].value,
      options: effortOptions,
    });
  }

  const tiersRaw =
    (Array.isArray(rec.serviceTiers) && rec.serviceTiers.length > 0
      ? rec.serviceTiers
      : Array.isArray(rec.additionalSpeedTiers)
        ? rec.additionalSpeedTiers
        : []) ?? [];
  const tierOptions: ModelSettingChoice[] = [{ value: "default", label: "Standard" }];
  for (const entry of tiersRaw) {
    const row = typeof entry === "string" ? undefined : asRecord(entry);
    const id = typeof entry === "string" ? entry : stringField(row, "id");
    if (!id || id === "default" || tierOptions.some((option) => option.value === id)) continue;
    tierOptions.push({ value: id, label: stringField(row, "name") ?? tierLabel(id) });
  }
  if (tierOptions.length > 1) {
    const defaultTier = stringField(rec, "defaultServiceTier") ?? "default";
    settings.push({
      id: "serviceTier",
      label: "Service tier",
      kind: "select",
      value: tierOptions.some((o) => o.value === defaultTier) ? defaultTier : "default",
      options: tierOptions,
    });
  }

  return settings;
}

function formatDisplayName(name: string): string {
  return name.replace(/^gpt/i, "GPT").replace(/-([a-z])/g, (_, c: string) => `-${c.toUpperCase()}`);
}

function orderDefaultFirst(models: AgentModel[], rows: unknown[] = []): AgentModel[] {
  if (models.length <= 1) return models;
  const defaultNative = rows.map((row) => asRecord(row)).find((rec) => rec?.isDefault === true);
  const nativeId =
    stringField(defaultNative, "model") ??
    stringField(defaultNative, "slug") ??
    stringField(defaultNative, "id");
  if (!nativeId) return models;
  const index = models.findIndex((model) => model.nativeId === nativeId);
  if (index <= 0) return models;
  return [models[index], ...models.slice(0, index), ...models.slice(index + 1)];
}

function uniqueByNative(models: AgentModel[]): AgentModel[] {
  const seen = new Set<string>();
  return models.filter((model) => {
    if (!model.nativeId || seen.has(model.nativeId)) return false;
    seen.add(model.nativeId);
    return true;
  });
}

async function withTimeout<T>(
  ms: number,
  work: () => Promise<T>,
  onTimeout: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = work();
  try {
    return await Promise.race([
      pending,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          onTimeout();
          reject(new Error("Codex model discovery timed out"));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    void pending.catch(() => undefined);
  }
}
