import { z } from "zod";

/**
 * Provider defaults a machine's new conversations start with, owned by that machine's Host.
 *
 * Like another coding tool's server settings, these belong to the machine, not to the device looking at it:
 * a conversation started on a machine (from its own desktop, another desktop or a phone) takes
 * that machine's defaults. Device preferences (the last model chosen, picker visibility) stay on
 * each device. The machine's own desktop keeps a working copy and mirrors it here; another
 * device reads it, and may save a change that the owning desktop then takes in.
 *
 * Project keys are the Host's own path keys (`pathKey` of its local folder) or `group:<id>` for a
 * project group; `groupChains` gives each project its groups nearest first, so a reader resolves
 * inheritance without the desktop's group store.
 */
export const HOST_PROVIDER_DEFAULTS = "provider.defaults.v1";

export const PROVIDER_DEFAULTS_CONFLICT_CODE = "PROVIDER_DEFAULTS_CONFLICT";
export const PROVIDER_DEFAULTS_CONFLICT_MESSAGE =
  "Provider defaults changed; reload before saving.";

const id = z.string().min(1).max(200);
const value = z.string().max(2_000);
const harness = z.string().min(1).max(40);
const pathKeyText = z.string().min(1).max(4_096);

export const ProviderDefaultsRuntimeModeSchema = z.enum([
  "supervised",
  "auto-accept-edits",
  "auto",
  "full-access",
]);

export const ProviderSessionDefaultsSchema = z.strictObject({
  effort: value.optional(),
  runtimeMode: ProviderDefaultsRuntimeModeSchema.optional(),
  extras: z.record(id, value).optional(),
});

export const AccountSessionDefaultsSchema = z.strictObject({
  model: value.optional(),
  effort: value.optional(),
  runtimeMode: ProviderDefaultsRuntimeModeSchema.optional(),
  extras: z.record(id, value).optional(),
});

export const ProjectProviderSettingsSchema = z.strictObject({
  defaultHarness: harness.optional(),
  defaultModel: value.optional(),
  defaultAccount: id.optional(),
  accounts: z.record(harness, id).optional(),
  models: z.record(harness, value).optional(),
  defaults: z.record(harness, ProviderSessionDefaultsSchema).optional(),
  hidden: z.array(harness).max(64).optional(),
});

/** The Host refuses a save with more project or group entries than this. */
export const MAX_PROVIDER_DEFAULTS_PROJECTS = 5_000;

export const MachineProviderDefaultsSchema = z.strictObject({
  /** Default model per provider when no project chooses one. */
  defaultModels: z.record(harness, value),
  /** Global effort, mode and extras per provider. */
  global: z.record(harness, ProviderSessionDefaultsSchema),
  /** Per-account overrides: provider → account id → defaults. */
  accounts: z.record(harness, z.record(id, AccountSessionDefaultsSchema)),
  /** Project (`pathKey`) and group (`group:<id>`) settings. */
  projects: z.record(pathKeyText, ProjectProviderSettingsSchema),
  /** Project `pathKey` → its group ids, nearest first. */
  groupChains: z.record(pathKeyText, z.array(id).max(32)),
});

export type MachineProviderDefaults = z.infer<typeof MachineProviderDefaultsSchema>;
export type MachineProjectProviderSettings = z.infer<typeof ProjectProviderSettingsSchema>;
export type MachineProviderSessionDefaults = z.infer<typeof ProviderSessionDefaultsSchema>;

export const EMPTY_MACHINE_PROVIDER_DEFAULTS: MachineProviderDefaults = {
  defaultModels: {},
  global: {},
  accounts: {},
  projects: {},
  groupChains: {},
};

export const ProviderDefaultsStateSchema = z.strictObject({
  /** 0 until a desktop or device first saves; a save must name the version it read. */
  version: z.number().int().nonnegative(),
  document: MachineProviderDefaultsSchema,
  /** Which client saved last, so the owning desktop can tell another device's change. */
  savedBy: z.string().max(200).optional(),
});
export type ProviderDefaultsState = z.infer<typeof ProviderDefaultsStateSchema>;

export const ProviderDefaultsGetParamsSchema = z.strictObject({});
export const ProviderDefaultsGetResultSchema = z.strictObject({
  state: ProviderDefaultsStateSchema,
});
export const ProviderDefaultsSaveParamsSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative(),
  document: MachineProviderDefaultsSchema,
  savedBy: z.string().min(1).max(200),
});
export const ProviderDefaultsSaveResultSchema = ProviderDefaultsGetResultSchema;
