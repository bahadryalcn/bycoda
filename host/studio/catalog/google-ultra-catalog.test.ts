import { describe, expect, it } from "vitest";
import { STUDIO_SURFACE_IDS } from "../../../src/shared/model/host-contracts/studio";
import {
  GOOGLE_ULTRA_CATALOG,
  catalogEntryById,
  estimateFlowCredits,
  tierSummaryFor,
  validateFlowTierRequest,
} from "./google-ultra-catalog";

describe("google-ultra-catalog", () => {
  it("covers every StudioSurfaceId exactly once", () => {
    const ids = GOOGLE_ULTRA_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(STUDIO_SURFACE_IDS.length);
    for (const id of STUDIO_SURFACE_IDS) {
      expect(catalogEntryById(id)).toBeDefined();
    }
  });

  it("applies Google AI Ultra 50% Veo 3.1 Lite discount and Omni Flash per-second tiers", () => {
    expect(
      estimateFlowCredits({
        surface: "google.flow.video",
        tier: "google_ai_ultra",
        engine: "veo_3_1_lite",
      }),
    ).toBe(5);
    expect(
      estimateFlowCredits({
        surface: "google.flow.video",
        tier: "google_ai_pro",
        engine: "veo_3_1_lite",
      }),
    ).toBe(10);
    // 10s @ 360p = 10 credits; 15s @ 360p = 10 + 5*2 = 20 credits
    expect(
      estimateFlowCredits({
        surface: "google.flow.video",
        tier: "google_ai_ultra",
        engine: "omni_flash_1_2",
        durationSec: 10,
        resolution: "360p",
      }),
    ).toBe(10);
    expect(
      estimateFlowCredits({
        surface: "google.flow.video",
        tier: "google_ai_ultra",
        engine: "omni_flash_1_2",
        durationSec: 15,
        resolution: "360p",
      }),
    ).toBe(20);
    // 15s @ 720p = 30 + 5*6 = 60 credits
    expect(
      estimateFlowCredits({
        surface: "google.flow.video",
        tier: "google_ai_ultra",
        engine: "omni_flash_1_2",
        durationSec: 15,
        resolution: "720p",
      }),
    ).toBe(60);
    // 10s @ 4k = 30 + 10 = 40 credits
    expect(
      estimateFlowCredits({
        surface: "google.flow.video",
        tier: "google_ai_ultra",
        engine: "omni_flash_1_2",
        durationSec: 10,
        resolution: "4k",
      }),
    ).toBe(40);
  });

  it("enforces tier requirements for 4K upscale and extended Omni clips", () => {
    expect(validateFlowTierRequest({ tier: "google_ai_ultra", resolution: "4k" })).toBeNull();
    expect(validateFlowTierRequest({ tier: "google_ai_pro", resolution: "4k" })).toContain("Ultra");
    expect(validateFlowTierRequest({ tier: "free", durationSec: 12 })).toContain("11-15s");
    expect(validateFlowTierRequest({ tier: "google_ai_ultra", durationSec: 15 })).toBeNull();
  });

  it("exposes accurate Ultra tier summary metadata", () => {
    const ultra = tierSummaryFor("google_ai_ultra");
    expect(ultra.fourKUpscale).toBe(true);
    expect(ultra.veoLiteDiscountPercent).toBe(50);
    expect(ultra.dailyFlowCredits).toBe(50);
  });
});
