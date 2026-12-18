import { afterEach, describe, expect, it, vi } from "vitest";
import { aggregateCost, loadPricing, parseOpenRouterPrices } from "./cost-report";
import type { LogRequest } from "./cost-scan";

const NOW = Date.parse("2026-11-09T12:00:00Z");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("parseOpenRouterPrices", () => {
  it("parses supported multi-provider namespaces and preserves cache pricing fields", () => {
    const models = parseOpenRouterPrices({
      data: [
        {
          id: "anthropic/claude-opus-5.5",
          pricing: {
            prompt: "0.000004",
            completion: "0.00002",
            input_cache_read: "0.0000002",
            input_cache_write: "0.000005",
            input_cache_write_1h: "0.000008",
          },
        },
        {
          id: "openai/gpt-4.1",
          pricing: { prompt: "0.000002", completion: "0.000008", input_cache_read: "0.0000005" },
        },
        {
          id: "google/gemini-2.5-pro",
          pricing: {
            prompt: "0.00000125",
            completion: "0.00001",
            input_cache_read: "0.000000125",
            input_cache_write: "0.0000015",
          },
        },
        {
          id: "x-ai/grok-4",
          pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.00000075" },
        },
        {
          id: "deepseek/deepseek-r1",
          pricing: {
            prompt: "0.00000055",
            completion: "0.00000219",
            input_cache_read: "0.00000014",
          },
        },
        { id: "qwen/qwen3-coder", pricing: { prompt: "0.0000002", completion: "0.0000008" } },
        { id: "moonshotai/kimi-k2", pricing: { prompt: "0.0000006", completion: "0.0000025" } },
        { id: "mistralai/mistral-large", pricing: { prompt: "0.000002", completion: "0.000006" } },
        { id: "minimax/minimax-m1", pricing: { prompt: "0.0000004", completion: "0.0000022" } },
        { id: "z-ai/glm-4.5", pricing: { prompt: "0.0000006", completion: "0.0000022" } },
        // Filtered out: variants, unsupported namespaces, and negative/unknown prices.
        { id: "google/gemini-2.5-pro:free", pricing: { prompt: "0", completion: "0" } },
        {
          id: "meta-llama/llama-4-maverick",
          pricing: { prompt: "0.0000002", completion: "0.0000006" },
        },
        { id: "openai/auto", pricing: { prompt: "-1", completion: "-1" } },
      ],
    });

    expect(models.map((m) => m.id)).toEqual([
      "anthropic/claude-opus-5.5",
      "openai/gpt-4.1",
      "google/gemini-2.5-pro",
      "x-ai/grok-4",
      "deepseek/deepseek-r1",
      "qwen/qwen3-coder",
      "moonshotai/kimi-k2",
      "mistralai/mistral-large",
      "minimax/minimax-m1",
      "z-ai/glm-4.5",
    ]);
    expect(models[0]).toMatchObject({
      cacheRead: 0.0000002,
      cacheWrite: 0.000005,
      cacheWrite1h: 0.000008,
    });
    expect(models[2]).toMatchObject({
      cacheRead: 0.000000125,
      cacheWrite: 0.0000015,
    });
  });

  it("loads multi-provider list prices and prices non-OpenAI/Anthropic models in aggregateCost", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: "qwen/qwen3-coder",
                pricing: { prompt: "0.0000005", completion: "0.000002" },
              },
              {
                id: "google/gemini-2.5-pro",
                pricing: {
                  prompt: "0.00000125",
                  completion: "0.00001",
                  input_cache_read: "0.000000125",
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const loaded = await loadPricing(NOW);
    expect(loaded.source).toBe("list-prices");

    const req = (model: string): LogRequest => ({
      ts: NOW / 1000 - 60,
      model,
      project: "/work/bycoda",
      input: 1_000_000,
      output: 1_000_000,
      cacheRead: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
    });

    const report = aggregateCost(
      [
        { provider: "claude", request: req("qwen/qwen3-coder") },
        { provider: "codex", request: req("google/gemini-2.5-pro") },
      ],
      NOW,
      { days: 1, utcOffsetMinutes: 0 },
      loaded.pricing,
      { environmentId: "env", pricing: loaded.source, filesScanned: 1, truncated: false },
    );

    expect(report.coverage.unpricedModels).toEqual([]);
    // qwen3-coder: $0.50 + $2.00 = $2.50; gemini-2.5-pro: $1.25 + $10.00 = $11.25 -> $13.75 total.
    expect(report.totals.costUsd).toBeCloseTo(13.75, 6);
  });
});
