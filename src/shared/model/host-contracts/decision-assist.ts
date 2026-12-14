import { z } from "zod";
import type { HostRpcMethodDefinition } from "./methods";
import { IdentifierSchema } from "./schemas";

/** Host owner-RPC method for advisory Bycoda decisions backed by configured remote HTTPS APIs. */
export const DECISION_ASSIST_METHOD = "decision.assist" as const;

/** Advertised by Hosts that serve `decision.assist` over owner RPC. */
export const DECISION_ASSIST_CAPABILITY = "decision.assist.v1" as const;

/** Closed set of advisory decision features served by `decision.assist`. */
export const DECISION_ASSIST_KINDS = [
  "model",
  "session",
  "error",
  "loop",
  "completion",
  "context",
  "mcp",
  "notification",
  "git",
  "visual",
] as const;
export type DecisionAssistKind = (typeof DECISION_ASSIST_KINDS)[number];

/** Max UTF-8 byte length for `decision.assist` state payloads (16 KiB). */
export const DECISION_ASSIST_MAX_STATE_BYTES = 16 * 1024;
export const DECISION_ASSIST_MIN_CHOICES = 2;
export const DECISION_ASSIST_MAX_CHOICES = 32;
export const DECISION_ASSIST_MAX_CHOICE_TEXT = 500;

export const DecisionAssistKindSchema = z.enum(DECISION_ASSIST_KINDS);
export const DecisionAssistStatusSchema = z.enum(["ok", "unavailable", "below_threshold"]);
export type DecisionAssistStatus = z.output<typeof DecisionAssistStatusSchema>;

/**
 * Wire schema for `decision.assist` params. Wire schemas cannot carry custom refinements, so UTF-8
 * byte-length (<= 16 KiB) and choice-count (2..32) checks are enforced by `parseDecisionAssistParams`.
 */
export const DecisionAssistParamsSchema = z.strictObject({
  kind: DecisionAssistKindSchema,
  state: z.string().min(1).max(DECISION_ASSIST_MAX_STATE_BYTES),
  choices: z.record(IdentifierSchema, z.string().min(1).max(DECISION_ASSIST_MAX_CHOICE_TEXT)),
});
export type DecisionAssistParams = z.output<typeof DecisionAssistParamsSchema>;

export const DecisionAssistResultSchema = z.strictObject({
  choice: IdentifierSchema.nullable(),
  confidence: z.number().min(0).max(1),
  status: DecisionAssistStatusSchema,
});
export type DecisionAssistResult = z.output<typeof DecisionAssistResultSchema>;

const utf8Encoder = new TextEncoder();

/** Parses and validates `decision.assist` params including UTF-8 byte budget and choice count. */
export function parseDecisionAssistParams(raw: unknown): DecisionAssistParams {
  const parsed = DecisionAssistParamsSchema.parse(raw);
  if (!parsed.state.trim()) {
    throw new Error("DECISION_ASSIST_INVALID: state must not be blank.");
  }
  if (utf8Encoder.encode(parsed.state).byteLength > DECISION_ASSIST_MAX_STATE_BYTES) {
    throw new Error(
      `DECISION_ASSIST_INVALID: state exceeds ${DECISION_ASSIST_MAX_STATE_BYTES} bytes.`,
    );
  }
  const entries = Object.entries(parsed.choices);
  if (
    entries.length < DECISION_ASSIST_MIN_CHOICES ||
    entries.length > DECISION_ASSIST_MAX_CHOICES
  ) {
    throw new Error(
      `DECISION_ASSIST_INVALID: choices must contain ${DECISION_ASSIST_MIN_CHOICES} to ${DECISION_ASSIST_MAX_CHOICES} ASCII id entries.`,
    );
  }
  for (const [, label] of entries) {
    if (!label.trim()) {
      throw new Error("DECISION_ASSIST_INVALID: choice descriptions must not be blank.");
    }
  }
  return parsed;
}

/** Method inventory for `decision.assist`. Served through owner RPC; not advertised on WS. */
export const DECISION_ASSIST_RPC = {
  [DECISION_ASSIST_METHOD]: {
    params: DecisionAssistParamsSchema,
    result: DecisionAssistResultSchema,
    query: false,
  },
} as const;

export type DecisionAssistMethod = keyof typeof DECISION_ASSIST_RPC;

/** Owner-RPC inventory for `decision.assist`; caller supplies the workflow builder from `methods.ts`. */
export function decisionAssistMethods(
  workflow: (
    requiredCapability: string,
    params: z.ZodType,
    result: z.ZodType,
    query?: boolean,
  ) => HostRpcMethodDefinition,
) {
  const schema = DECISION_ASSIST_RPC[DECISION_ASSIST_METHOD];
  return {
    [DECISION_ASSIST_METHOD]: {
      ...workflow(DECISION_ASSIST_CAPABILITY, schema.params, schema.result, schema.query),
      // Allows up to two bounded remote HTTPS API calls (e.g. 17..32 choice runoff) within Host budget.
      responseTimeoutMs: 30_000,
    },
  };
}
