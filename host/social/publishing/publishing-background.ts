import type { SocialAudienceStore } from "../store/social-audience-store";
import type { SocialServiceApi } from "../core/social-service-api";
import { runBoostRules } from "./boosts";
import { runDueFeeds } from "./feeds";
import { sampleDueMetrics } from "./metrics";

export type PublishingBackgroundContext = {
  service: SocialServiceApi;
  store: SocialAudienceStore;
  now: () => number;
  /** This Host. Accounts that run on another executor are skipped. */
  executorId: string;
  /** False once the service stops or restarts; long passes check it between items. */
  current: () => boolean;
};

const PASSES = [
  ["feeds", runDueFeeds],
  ["metrics", sampleDueMetrics],
  // Rules read the newest samples, so they run after the sampling pass.
  ["follow-up rules", runBoostRules],
] as const;

/** Runs beside dispatch. Every pass keeps its own due time, and one failure never stops another. */
export async function runPublishingBackground(ctx: PublishingBackgroundContext): Promise<void> {
  for (const [name, run] of PASSES) {
    if (!ctx.current()) return;
    await run(ctx).catch((error: unknown) =>
      console.error(`Social ${name} pass failed; retrying later:`, error),
    );
  }
}
