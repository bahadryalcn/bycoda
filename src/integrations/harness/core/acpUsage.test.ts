import { expect, it } from "vitest";
import { acpUsageEvents } from "./acpUsage";

const policy = { usedFields: ["totalTokens"], topLevelFields: [] };
const metrics = (usage: object) =>
  acpUsageEvents({ usage }, policy).find((event) => event.type === "turn.metrics");

it("takes cached input out of an input count that includes it, as Grok reports it", () => {
  expect(
    metrics({ inputTokens: 1000, cachedReadTokens: 800, outputTokens: 50, totalTokens: 1050 }),
  ).toMatchObject({ inputTokens: 200, cacheReadTokens: 800, cacheHitPercent: 80 });
});

it("keeps an input count that already excludes the cache", () => {
  expect(
    metrics({ inputTokens: 200, cacheReadTokens: 800, outputTokens: 50, totalTokens: 1050 }),
  ).toMatchObject({ inputTokens: 200, cacheReadTokens: 800 });
});
