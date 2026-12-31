import { z } from "zod";
import { SessionProviderSchema, SessionRuntimeModeSchema } from "./session-commands";

export const ModelsListParamsSchema = z.strictObject({
  projectId: z.string().optional(),
  progressive: z.boolean().optional(),
  refresh: z.boolean().optional(),
  /** Asks for `transportLimits`; installed clients refuse a result key they do not know. */
  transportLimits: z.boolean().optional(),
});
export const MODEL_TRANSPORT_LIMITS_CAPABILITY = "models.transportLimits.v1";
export const CatalogModelSettingChoiceSchema = z.strictObject({
  value: z.string(),
  label: z.string(),
});
export const CatalogModelSettingSchema = z.strictObject({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["select", "toggle"]),
  value: z.string(),
  options: z.array(CatalogModelSettingChoiceSchema),
  description: z.string().optional(),
});
export const CatalogModelSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  // Legacy discovery adapters may identify the harness only by the catalog key.
  harness: SessionProviderSchema.optional(),
  nativeId: z.string().optional(),
  aliasTarget: z.string().optional(),
  provider: z.strictObject({ id: z.string(), name: z.string() }).optional(),
  settings: z.array(CatalogModelSettingSchema).optional(),
  fastVariant: z.strictObject({ id: z.string(), nativeId: z.string() }).optional(),
  contextWindow: z.number().optional(),
  free: z.boolean().optional(),
});
const account = z.strictObject({
  isDefault: z.boolean().optional(),
  id: z.string(),
  label: z.string(),
  duplicateOf: z.string().max(80).optional(),
  color: z.string().optional(),
  kind: z.enum(["personal", "work", "shared"]).optional(),
  derivedKind: z.enum(["personal", "work"]).optional(),
  status: z.enum(["ready", "signed-out", "unknown"]).optional(),
});
export const HostModelAccountsSchema = z.strictObject({
  codex: z.array(account).optional(),
  claude: z.array(account).optional(),
  grok: z.array(account).optional(),
  opencode: z.array(account).optional(),
  antigravity: z.array(account).optional(),
});
export const ModelsListResultSchema = z.strictObject({
  models: z.record(z.string(), z.array(CatalogModelSchema)),
  errors: z.record(z.string(), z.string()),
  pending: z.array(SessionProviderSchema).optional(),
  accounts: HostModelAccountsSchema.optional(),
  runtimeModeLimits: z
    .partialRecord(
      SessionProviderSchema,
      z.partialRecord(SessionRuntimeModeSchema, z.string().max(500)),
    )
    .optional(),
  /** What a provider's resolved transport refuses, besides `runtimeModeLimits`. */
  transportLimits: z
    .partialRecord(
      SessionProviderSchema,
      z.strictObject({
        /** Why a plan turn cannot run; absent when it can. */
        plan: z.string().max(500).optional(),
        /** Where a new session starts when its access mode is refused. */
        newSessionMode: SessionRuntimeModeSchema.optional(),
      }),
    )
    .optional(),
});
