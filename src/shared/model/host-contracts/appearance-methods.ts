import type { z } from "zod";
import type { HostRpcMethodDefinition } from "./methods";
import {
  AppearanceBackgroundSuggestionsParamsSchema,
  AppearanceBackgroundSuggestionsResultSchema,
  AppearanceJobCancelResultSchema,
  AppearanceJobDismissResultSchema,
  AppearanceJobListParamsSchema,
  AppearanceJobListResultSchema,
  AppearanceJobParamsSchema,
  AppearanceJobResultSchema,
  AppearanceJobSchema,
  AppearanceJobStartParamsSchema,
} from "./appearance";

type Definition = (paramsSchema: z.ZodType, resultSchema: z.ZodType) => HostRpcMethodDefinition;

/**
 * Appearance Host commands. Themes, images, scenes and motion presets are Host jobs: starting one
 * answers at once, and its status and result are read later. Only the short gradient suggestion
 * still answers in its own call. The caller passes its method builders in.
 */
export function appearanceMethods(control: Definition, read: Definition) {
  return {
    "appearance.jobs.start": control(AppearanceJobStartParamsSchema, AppearanceJobSchema),
    "appearance.jobs.list": read(AppearanceJobListParamsSchema, AppearanceJobListResultSchema),
    "appearance.jobs.result": read(AppearanceJobParamsSchema, AppearanceJobResultSchema),
    "appearance.jobs.cancel": control(AppearanceJobParamsSchema, AppearanceJobCancelResultSchema),
    "appearance.jobs.dismiss": control(AppearanceJobParamsSchema, AppearanceJobDismissResultSchema),
    "appearance.backgroundSuggestions": {
      ...control(
        AppearanceBackgroundSuggestionsParamsSchema,
        AppearanceBackgroundSuggestionsResultSchema,
      ),
      responseTimeoutMs: 100_000,
    },
  };
}
