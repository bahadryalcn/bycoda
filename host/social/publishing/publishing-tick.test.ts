import { afterEach, expect, it, vi } from "vitest";
import type { SocialJob } from "../../../src/features/social/model/social";
import { fixture, runCleanups } from "../social-test-support";
import { runPublishingBackground } from "./publishing-background";

vi.mock("./publishing-background", () => ({ runPublishingBackground: vi.fn() }));
afterEach(runCleanups);

it("sends due posts while a slow publishing pass runs, and never runs two passes at once", async () => {
  let finish!: () => void;
  vi.mocked(runPublishingBackground).mockImplementation(
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  const s = await fixture();
  const account = await s.account();
  const post = async () =>
    await s.call<SocialJob[]>("campaigns.schedule", { id: (await s.campaign([account])).id });
  await post();
  await s.enable();
  const first = s.social.tick();
  await vi.waitFor(() => expect(s.send).toHaveBeenCalledTimes(1));
  s.clock.value += 60_000;
  await post();
  const second = s.social.tick();
  await vi.waitFor(() => expect(s.send).toHaveBeenCalledTimes(2));
  await second;
  expect(runPublishingBackground).toHaveBeenCalledTimes(1);
  finish();
  await first;
  const third = s.social.tick();
  await vi.waitFor(() => expect(runPublishingBackground).toHaveBeenCalledTimes(2));
  finish();
  await third;
});
