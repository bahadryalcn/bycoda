import { describe, expect, it } from "vitest";
import { HOST_RPC_METHODS } from "./methods";
import {
  DECISION_ASSIST_CAPABILITY,
  DECISION_ASSIST_KINDS,
  DECISION_ASSIST_MAX_CHOICES,
  DECISION_ASSIST_MAX_STATE_BYTES,
  DECISION_ASSIST_METHOD,
  DECISION_ASSIST_MIN_CHOICES,
  DECISION_ASSIST_RPC,
  DecisionAssistParamsSchema,
  DecisionAssistResultSchema,
  parseDecisionAssistParams,
} from "./decision-assist";

describe("decision.assist shared contract", () => {
  it("registers decision.assist in HOST_RPC_METHODS gated by decision.assist.v1", () => {
    expect(DECISION_ASSIST_METHOD).toBe("decision.assist");
    expect(DECISION_ASSIST_CAPABILITY).toBe("decision.assist.v1");
    expect(HOST_RPC_METHODS["decision.assist"].requiredCapability).toBe("decision.assist.v1");
    expect(HOST_RPC_METHODS["decision.assist"].paramsSchema).toBe(DecisionAssistParamsSchema);
    expect(HOST_RPC_METHODS["decision.assist"].resultSchema).toBe(DecisionAssistResultSchema);
    expect(Object.keys(DECISION_ASSIST_RPC)).toEqual(["decision.assist"]);
  });

  it("accepts all ten advisory kinds and exact size boundaries (16 KiB UTF-8, 2..32 ASCII choices)", () => {
    expect(DECISION_ASSIST_KINDS).toEqual([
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
    ]);
    for (const kind of DECISION_ASSIST_KINDS) {
      const parsed = parseDecisionAssistParams({
        kind,
        state: "bounded state",
        choices: { opt_a: "Option A", opt_b: "Option B" },
      });
      expect(parsed.kind).toBe(kind);
    }

    const maxChoices = Object.fromEntries(
      Array.from({ length: DECISION_ASSIST_MAX_CHOICES }, (_, index) => [
        `choice_${index}`,
        `Description ${index}`,
      ]),
    );
    const boundary = parseDecisionAssistParams({
      kind: "mcp",
      state: "a".repeat(DECISION_ASSIST_MAX_STATE_BYTES),
      choices: maxChoices,
    });
    expect(Object.keys(boundary.choices)).toHaveLength(DECISION_ASSIST_MAX_CHOICES);
  });

  it("rejects state exceeding 16 KiB UTF-8, choice counts outside 2..32, non-ASCII ids and extra fields", () => {
    const validChoices = { fast: "Fast model", strong: "Strong model" };

    expect(() =>
      parseDecisionAssistParams({
        kind: "model",
        state: "a".repeat(DECISION_ASSIST_MAX_STATE_BYTES + 1),
        choices: validChoices,
      }),
    ).toThrow();

    // Multi-byte UTF-8: 6,000 3-byte chars = 18,000 bytes > 16 KiB even though JS length < 16,384.
    expect(() =>
      parseDecisionAssistParams({
        kind: "model",
        state: "\u20ac".repeat(6_000),
        choices: validChoices,
      }),
    ).toThrow("DECISION_ASSIST_INVALID");

    expect(() =>
      parseDecisionAssistParams({
        kind: "error",
        state: "timeout",
        choices: { only_one: "Only choice" },
      }),
    ).toThrow(`${DECISION_ASSIST_MIN_CHOICES} to ${DECISION_ASSIST_MAX_CHOICES}`);

    const tooMany = Object.fromEntries(
      Array.from({ length: DECISION_ASSIST_MAX_CHOICES + 1 }, (_, index) => [
        `c${index}`,
        `Option ${index}`,
      ]),
    );
    expect(() =>
      parseDecisionAssistParams({ kind: "context", state: "query", choices: tooMany }),
    ).toThrow(`${DECISION_ASSIST_MIN_CHOICES} to ${DECISION_ASSIST_MAX_CHOICES}`);

    for (const badId of ["caf\u00e9", "with space", "-leading-dash", ""]) {
      expect(
        DecisionAssistParamsSchema.safeParse({
          kind: "git",
          state: "diff",
          choices: { valid: "ok", [badId]: "bad" },
        }).success,
        badId,
      ).toBe(false);
    }

    expect(
      DecisionAssistParamsSchema.safeParse({
        kind: "unknown",
        state: "x",
        choices: validChoices,
      }).success,
    ).toBe(false);

    expect(
      DecisionAssistParamsSchema.safeParse({
        kind: "model",
        state: "x",
        choices: validChoices,
        allowLocal: true,
      }).success,
    ).toBe(false);

    expect(() =>
      parseDecisionAssistParams({
        kind: "model",
        state: "   \n\t  ",
        choices: validChoices,
      }),
    ).toThrow("DECISION_ASSIST_INVALID");

    expect(() =>
      parseDecisionAssistParams({
        kind: "model",
        state: "context",
        choices: { fast: "   ", strong: "Strong model" },
      }),
    ).toThrow("DECISION_ASSIST_INVALID");
  });

  it("validates ok, unavailable and below_threshold result shapes strictly", () => {
    expect(
      DecisionAssistResultSchema.parse({ choice: "fast", confidence: 0.92, status: "ok" }),
    ).toEqual({ choice: "fast", confidence: 0.92, status: "ok" });
    expect(
      DecisionAssistResultSchema.parse({ choice: null, confidence: 0, status: "unavailable" }),
    ).toEqual({ choice: null, confidence: 0, status: "unavailable" });
    expect(
      DecisionAssistResultSchema.parse({ choice: null, confidence: 0, status: "below_threshold" }),
    ).toEqual({ choice: null, confidence: 0, status: "below_threshold" });

    expect(
      DecisionAssistResultSchema.safeParse({ choice: null, confidence: 1.5, status: "ok" }).success,
    ).toBe(false);
    expect(
      DecisionAssistResultSchema.safeParse({
        choice: "fast",
        confidence: 0.9,
        status: "ok",
        raw: {},
      }).success,
    ).toBe(false);
  });
});
