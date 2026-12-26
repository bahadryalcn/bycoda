import { describe, expect, it } from "vitest";
import {
  createUsagePricing,
  isSupportedOpenRouterPriceId,
  normalizeModelId,
  rowCost,
  usageRate,
  type UsageRow,
} from "./usagePricing";

const SLOT = Math.floor(Date.UTC(2026, 11, 16, 12, 0, 0) / 1000);

function makeRow(overrides: Partial<UsageRow> = {}): UsageRow {
  return {
    slot: SLOT,
    model: "claude-sonnet-4-5",
    project: "/work/bycoda",
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    ...overrides,
  };
}

const perToken = (perMillion: number) => perMillion / 1_000_000;

describe("normalizeModelId", () => {
  it("strips single and nested provider prefixes with /, ., or :", () => {
    expect(normalizeModelId("openrouter/google/gemini-2.5-pro")).toBe("gemini-2.5-pro");
    expect(normalizeModelId("OpenRouter:Anthropic/Claude-Sonnet-4-5")).toBe("claude-sonnet-4-5");
    expect(normalizeModelId("anthropic.claude-opus-4-6")).toBe("claude-opus-4-6");
    expect(normalizeModelId("models/gemini-2.5-flash")).toBe("gemini-2.5-flash");
    expect(normalizeModelId("antigravity:gemini-4-hydrogen-xhigh")).toBe("gemini-4-hydrogen-xhigh");
    expect(normalizeModelId("x-ai/grok-4")).toBe("grok-4");
    expect(normalizeModelId("xai:grok-4-fast")).toBe("grok-4-fast");
    expect(normalizeModelId("deepseek/deepseek-r1")).toBe("deepseek-r1");
    expect(normalizeModelId("qwen/qwen3-coder")).toBe("qwen3-coder");
    expect(normalizeModelId("moonshotai/kimi-k2")).toBe("kimi-k2");
    expect(normalizeModelId("mistralai/mistral-large")).toBe("mistral-large");
    expect(normalizeModelId("minimax/minimax-m1")).toBe("minimax-m1");
    expect(normalizeModelId("z-ai/glm-4.5")).toBe("glm-4.5");
  });
});

describe("built-in usage rates", () => {
  it("prices OpenAI GPT-4.1, GPT-4o, and o-series families", () => {
    expect(usageRate("gpt-4.1-2025-04-14")).toEqual({ input: 2, output: 8, cacheRead: 0.5 });
    expect(usageRate("gpt-4.1-mini")).toEqual({ input: 0.4, output: 1.6, cacheRead: 0.1 });
    expect(usageRate("gpt-4.1-nano")).toEqual({ input: 0.1, output: 0.4, cacheRead: 0.025 });
    expect(usageRate("gpt-4o-2024-11-20")).toEqual({ input: 2.5, output: 10, cacheRead: 1.25 });
    expect(usageRate("gpt-4o-mini")).toEqual({ input: 0.15, output: 0.6, cacheRead: 0.075 });
    expect(usageRate("o3-pro")).toEqual({ input: 20, output: 80, cacheRead: 20 });
    expect(usageRate("o3-2025-04-16")).toEqual({ input: 2, output: 8, cacheRead: 0.5 });
    expect(usageRate("o3-mini")).toEqual({ input: 1.1, output: 4.4, cacheRead: 0.55 });
    expect(usageRate("o4-mini")).toEqual({ input: 1.1, output: 4.4, cacheRead: 0.275 });
  });

  it("prices Google Gemini, xAI Grok, and DeepSeek families across prefixes", () => {
    expect(usageRate("google/gemini-3.1-pro")).toEqual({ input: 2, output: 12, cacheRead: 0.2 });
    expect(usageRate("models/gemini-3-pro")).toEqual({ input: 2, output: 12, cacheRead: 0.2 });
    expect(usageRate("gemini-3-flash")).toEqual({ input: 0.5, output: 3, cacheRead: 0.05 });
    expect(usageRate("openrouter/google/gemini-2.5-pro-preview")).toEqual({
      input: 1.25,
      output: 10,
      cacheRead: 0.125,
    });
    expect(usageRate("gemini-2.5-flash-lite")).toEqual({
      input: 0.1,
      output: 0.4,
      cacheRead: 0.01,
    });
    expect(usageRate("gemini-2.5-flash")).toEqual({ input: 0.3, output: 2.5, cacheRead: 0.03 });
    expect(usageRate("gemini-2.0-flash")).toEqual({ input: 0.1, output: 0.4, cacheRead: 0.025 });

    expect(usageRate("x-ai/grok-4-fast-reasoning")).toEqual({
      input: 0.2,
      output: 0.5,
      cacheRead: 0.05,
    });
    expect(usageRate("xai:grok-4")).toEqual({ input: 3, output: 15, cacheRead: 0.75 });
    expect(usageRate("grok-3-mini")).toEqual({ input: 0.3, output: 0.5, cacheRead: 0.075 });
    expect(usageRate("grok-3")).toEqual({ input: 3, output: 15, cacheRead: 0.75 });
    expect(usageRate("grok-code-fast")).toEqual({ input: 0.2, output: 1.5, cacheRead: 0.02 });

    expect(usageRate("deepseek/deepseek-reasoner")).toEqual({
      input: 0.55,
      output: 2.19,
      cacheRead: 0.14,
    });
    expect(usageRate("deepseek-r1")).toEqual({ input: 0.55, output: 2.19, cacheRead: 0.14 });
    expect(usageRate("deepseek-chat")).toEqual({ input: 0.27, output: 1.1, cacheRead: 0.07 });
    expect(usageRate("deepseek-v3")).toEqual({ input: 0.27, output: 1.1, cacheRead: 0.07 });
  });

  it("preserves Anthropic 5m (1.25x) and 1h (2x) cache-write pricing and dated Gemini rates", () => {
    const claudeCost = rowCost(
      makeRow({
        model: "claude-sonnet-4-5-20250929",
        input: 1_000_000,
        output: 1_000_000,
        cacheRead: 1_000_000,
        cacheWrite5m: 1_000_000,
        cacheWrite1h: 1_000_000,
      }),
    );
    // Sonnet 4.5: $3 in, $15 out, $0.30 cache read, $3.75 5m write, $6 1h write.
    expect(claudeCost).toBeCloseTo(3 + 15 + 0.3 + 3.75 + 6, 6);

    const datedGemini = usageRate("antigravity:gemini-4-hydrogen-xhigh", SLOT);
    expect(datedGemini).toEqual({
      input: 1.5,
      output: 7.5,
      cacheRead: 0.075,
      cacheWrite5m: 1.5,
      cacheWrite1h: 1.5,
    });
  });
});

describe("models as recorded turns name them", () => {
  it("prices a model the same with and without its provider prefix", () => {
    const pricing = createUsagePricing([]);
    for (const [recorded, model] of [
      ["grok:grok-4.7", "grok-4.7-build"],
      ["codex:gpt-6.3-astra", "gpt-6.3-astra"],
      ["opencode:opencode/claude-opus-5-6", "claude-opus-5-6"],
      ["antigravity:gemini-pro-orchestrator-neon", "gemini-4-neon"],
      ["claude:opus", "claude-opus-5-6"],
      ["claude:fable-5.1", "claude-fable-5-1"],
    ]) {
      expect(pricing(recorded!, SLOT), recorded).not.toBeNull();
      expect(pricing(recorded!, SLOT), recorded).toEqual(pricing(model!, SLOT));
    }
  });

  it("counts OpenCode's free models as free instead of their paid sibling's price", () => {
    const pricing = createUsagePricing([
      { id: "deepseek/deepseek-v4.1-flash", input: perToken(0.05), output: perToken(0.24) },
    ]);
    expect(pricing("opencode/deepseek-v4.1-flash")).toMatchObject({ input: 0.05 });
    expect(pricing("opencode/deepseek-v4.1-flash-free")).toMatchObject({ input: 0, output: 0 });
  });
});

describe("multi-provider OpenRouter pricing", () => {
  it("accepts supported provider namespaces and rejects variants or unknown namespaces", () => {
    for (const id of [
      "anthropic/claude-sonnet-4.6",
      "openai/gpt-4.1",
      "google/gemini-2.5-pro",
      "x-ai/grok-4",
      "deepseek/deepseek-r1",
      "qwen/qwen3-coder",
      "moonshotai/kimi-k2",
      "mistralai/mistral-large",
      "minimax/minimax-m1",
      "z-ai/glm-4.5",
    ]) {
      expect(isSupportedOpenRouterPriceId(id)).toBe(true);
    }
    expect(isSupportedOpenRouterPriceId("anthropic/claude-sonnet-4.6:thinking")).toBe(false);
    expect(isSupportedOpenRouterPriceId("google/gemini-2.5-pro:free")).toBe(false);
    expect(isSupportedOpenRouterPriceId("meta-llama/llama-4-maverick")).toBe(false);
  });

  it("ingests all supported OpenRouter namespaces including cacheRead and cacheWrite tiers", () => {
    const pricing = createUsagePricing([
      {
        id: "anthropic/claude-sonnet-4.6",
        input: perToken(3.2),
        output: perToken(16),
        cacheRead: perToken(0.32),
        cacheWrite: perToken(4),
        cacheWrite1h: perToken(6.4),
      },
      {
        id: "google/gemini-2.5-pro",
        input: perToken(1.5),
        output: perToken(11),
        cacheWrite: perToken(1.8),
        cacheWrite1h: perToken(2.2),
      },
      {
        id: "x-ai/grok-4",
        input: perToken(3.1),
        output: perToken(15.5),
        cacheRead: perToken(0.7),
      },
      {
        id: "deepseek/deepseek-r1",
        input: perToken(0.5),
        output: perToken(2),
        cacheRead: perToken(0.1),
      },
      { id: "qwen/qwen3-coder", input: perToken(0.2), output: perToken(0.8) },
      { id: "moonshotai/kimi-k2", input: perToken(0.6), output: perToken(2.5) },
      { id: "mistralai/mistral-large", input: perToken(2), output: perToken(6) },
      { id: "minimax/minimax-m1", input: perToken(0.4), output: perToken(2.2) },
      { id: "z-ai/glm-4.5", input: perToken(0.6), output: perToken(2.2) },
      { id: "meta-llama/llama-4-maverick", input: perToken(0.2), output: perToken(0.6) },
    ]);

    expect(pricing("claude-sonnet-4-6")).toEqual({
      input: 3.2,
      output: 16,
      cacheRead: 0.32,
      cacheWrite5m: 4,
      cacheWrite1h: 6.4,
    });

    // Missing cacheRead falls back to built-in gemini-2.5-pro cacheRead ($0.125),
    // while listed cacheWrite / cacheWrite1h are preserved.
    const gemini = pricing("openrouter/google/gemini-2.5-pro");
    expect(gemini?.input).toBeCloseTo(1.5, 6);
    expect(gemini?.output).toBeCloseTo(11, 6);
    expect(gemini?.cacheRead).toBeCloseTo(0.125, 6);
    expect(gemini?.cacheWrite5m).toBeCloseTo(1.8, 6);
    expect(gemini?.cacheWrite1h).toBeCloseTo(2.2, 6);

    expect(pricing("xai:grok-4")).toMatchObject({ input: 3.1, output: 15.5, cacheRead: 0.7 });
    expect(pricing("deepseek-r1")).toMatchObject({ input: 0.5, output: 2, cacheRead: 0.1 });
    expect(pricing("qwen3-coder")).toMatchObject({ input: 0.2, output: 0.8, cacheRead: 0.2 });
    expect(pricing("kimi-k2")).toMatchObject({ input: 0.6, output: 2.5 });
    expect(pricing("mistral-large")).toMatchObject({ input: 2, output: 6 });
    expect(pricing("minimax-m1")).toMatchObject({ input: 0.4, output: 2.2 });
    expect(pricing("glm-4.5")).toMatchObject({ input: 0.6, output: 2.2 });
    expect(pricing("llama-4-maverick")).toBeNull();
  });
});
