import { expect, it } from "vitest";
import { SOCIAL_PLATFORMS } from "../../features/social/model/social";
import { createSocialAdapters } from "./platformAdapters";
import { REPOST_PLATFORMS } from "./post-metrics";

it("offers a repost exactly where the adapter can send one", () => {
  const adapters = createSocialAdapters();
  expect(SOCIAL_PLATFORMS.filter((platform) => adapters[platform].repostOwnPost)).toEqual(
    REPOST_PLATFORMS,
  );
});
