import { z } from "zod";
import { IdentifierSchema, JsonObjectSchema } from "./schemas";

/**
 * Durable orchestration run state, one row per lead conversation in host.db. The Host stores the
 * object as given; the renderer owns its shape and migrates it on load.
 */
export const ORCHESTRATION_RUNS_SAVE_METHOD = "orchestration.runs.save";
export const ORCHESTRATION_RUNS_LOAD_METHOD = "orchestration.runs.load";
export const ORCHESTRATION_RUNS_CAPABILITY = "orchestration.runs.v1";

/** A run larger than this (serialized) is refused. */
export const ORCHESTRATION_RUN_MAX_BYTES = 4 * 1024 * 1024;

export const OrchestrationRunsSaveParamsSchema = z.strictObject({
  /** The lead conversation id (`run.leadId`). */
  runId: IdentifierSchema,
  state: JsonObjectSchema,
});
export const OrchestrationRunsLoadParamsSchema = z.strictObject({ runId: IdentifierSchema });

/** Save answers `{}`; load answers the saved object or `null`. */
export type OrchestrationRunsLoadResult = Record<string, unknown> | null;
