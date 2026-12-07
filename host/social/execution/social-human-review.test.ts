import { afterEach, describe, expect, it } from "vitest";
import type { SocialJob } from "../../../src/features/social/model/social";
import { SocialPlatformError } from "../../../src/integrations/social/adapter";
import { NeedsHumanQueue } from "../browser-layers/needs-human";
import { memorySettings } from "../browser-layers/test-support";
import { UnexpectedScreen } from "../browser-layers/types";
import { fixture, owner, runCleanups } from "../social-test-support";
import type { SocialAudienceStore } from "../store/social-audience-store";
import { holdForHuman, requeueJobForHuman } from "./social-human-review";

afterEach(runCleanups);

const summary = {
  url: "https://x.example/layout",
  title: "Changed",
  buttons: [],
  fields: [],
  headings: [],
  errors: [],
};

function job(overrides: Partial<SocialJob> = {}): SocialJob {
  return {
    id: "job-1",
    accountId: "acc",
    kind: "reply",
    status: "running",
    attempts: 1,
    scheduledAt: 1,
    ...overrides,
  } as SocialJob;
}

function service() {
  const settings = memorySettings();
  return {
    settings,
    s: { audience: settings as unknown as SocialAudienceStore, now: () => 50 },
  };
}

describe("holdForHuman", () => {
  it("moves an unexpected screen to review and records a needs-human item without a retry", async () => {
    const { s, settings } = service();
    const target = job();
    expect(await holdForHuman(s, target, "acc", new UnexpectedScreen(summary))).toBe(true);
    expect(target).toMatchObject({ status: "review", reviewReason: "unexpected_screen" });
    const items = await new NeedsHumanQueue(settings).list();
    expect(items).toMatchObject([
      { accountId: "acc", kind: "unexpected", url: summary.url, jobId: "job-1" },
    ]);
  });

  it("keeps the screenshot identity of a needs-human page", async () => {
    const { s, settings } = service();
    const target = job();
    const error = new SocialPlatformError("needs_human", undefined, {
      url: "https://x.example/checkpoint",
      screenshotId: "shot-1",
    });
    expect(await holdForHuman(s, target, "acc", error)).toBe(true);
    expect(target).toMatchObject({ status: "review", reviewReason: "needs_human" });
    expect(await new NeedsHumanQueue(settings).list()).toMatchObject([
      { kind: "verification", screenshotId: "shot-1" },
    ]);
  });

  it("reuses the item the layered driver opened for the same job", async () => {
    const { s, settings } = service();
    await new NeedsHumanQueue(settings).open({
      accountId: "acc",
      kind: "captcha",
      url: "https://x.example/c",
      jobId: "job-1",
    });
    const error = new SocialPlatformError("needs_human", undefined, { url: "https://x.example/c" });
    expect(await holdForHuman(s, job(), "acc", error)).toBe(true);
    expect(await new NeedsHumanQueue(settings).list()).toMatchObject([{ kind: "captcha" }]);
  });

  it("leaves every other error to the caller", async () => {
    const { s, settings } = service();
    const target = job();
    expect(await holdForHuman(s, target, "acc", new SocialPlatformError("rate_limit", 100))).toBe(
      false,
    );
    expect(target.status).toBe("running");
    expect(await new NeedsHumanQueue(settings).list()).toEqual([]);
  });
});

describe("requeueJobForHuman", () => {
  it("returns a job waiting for a person to the queue once", () => {
    const waiting = job({ status: "review", reviewReason: "needs_human", error: "verify" });
    const queued = requeueJobForHuman(waiting, 90);
    expect(queued).toMatchObject({ status: "queued", scheduledAt: 90 });
    expect(queued.reviewReason).toBeUndefined();
    expect(queued.error).toBeUndefined();
    expect(() => requeueJobForHuman(queued, 91)).toThrow("not waiting for a person");
  });

  it("refuses a review job that waits for the owner approval instead", () => {
    expect(() =>
      requeueJobForHuman(job({ status: "review", reviewReason: "awaiting_approval" }), 90),
    ).toThrow("not waiting for a person");
  });
});

describe("browser.needsHuman.resolve end-to-end", () => {
  it("requeues a held job back to queued, resolves sibling items for the same job, and lets the dispatcher publish it", async () => {
    const s = await fixture();
    const account = await s.account();
    const campaign = await s.campaign([account]);
    const [scheduled] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
    await s.call("execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" });

    let attempts = 0;
    s.send.mockImplementation(async (_account, target) => {
      attempts++;
      if (attempts === 1) {
        // Mirror BrowserLayerDriver.humanRequired opening a captcha item before throwing needs_human.
        await new NeedsHumanQueue(s.social.audience, () => s.clock.value).open({
          accountId: account.id,
          kind: "captcha",
          url: "https://x.example/challenge",
          jobId: target.id,
          screenshotId: "shot-captcha",
        });
        throw new SocialPlatformError("needs_human", undefined, {
          url: "https://x.example/challenge",
          screenshotId: "shot-captcha",
        });
      }
      return {
        platformId: `post-${target.id}`,
        url: `https://x.example/p/${target.id}`,
      };
    });

    await s.social.tick();

    const held = await s.call<SocialJob>("jobs.status", { id: scheduled!.id });
    expect(held).toMatchObject({ status: "review", reviewReason: "needs_human" });

    // Add an unrelated open item without a jobId so we verify sibling resolution stays scoped to the job.
    const unrelated = await new NeedsHumanQueue(s.social.audience, () => s.clock.value).open({
      accountId: account.id,
      kind: "login",
      url: "https://x.example/login",
    });
    // The hold reuses the driver's item for the job, so open a second (sibling) item for it here.
    await new NeedsHumanQueue(s.social.audience, () => s.clock.value).open({
      accountId: account.id,
      kind: "unexpected",
      url: "https://x.example/challenge",
      jobId: scheduled!.id,
    });

    const before = await s.call<{ items: Array<{ id: string; jobId?: string; reason: string }> }>(
      "browser.needsHuman.list",
    );
    const jobItems = before.items.filter((item) => item.jobId === scheduled!.id);
    expect(jobItems).toHaveLength(2);

    // Non-owner principals remain refused and cannot resolve or requeue the job.
    const sess = await s.session();
    await expect(
      s.call("browser.needsHuman.resolve", { id: jobItems[0]!.id }, sess.principal),
    ).rejects.toThrow(/owner/i);
    expect(await s.call<SocialJob>("jobs.status", { id: scheduled!.id })).toMatchObject({
      status: "review",
      reviewReason: "needs_human",
    });

    // Owner presses "I'm done" on one item: sibling item resolves too and job returns to queued.
    s.clock.value += 5_000;
    await s.call("browser.needsHuman.resolve", { id: jobItems[0]!.id }, owner);

    const after = await s.call<{ items: Array<{ id: string; jobId?: string }> }>(
      "browser.needsHuman.list",
    );
    expect(after.items.map((item) => item.id)).toEqual([unrelated.id]);

    const requeued = await s.call<SocialJob>("jobs.status", { id: scheduled!.id });
    expect(requeued).toMatchObject({ status: "queued", scheduledAt: s.clock.value });
    expect(requeued.reviewReason).toBeUndefined();
    expect(requeued.error).toBeUndefined();

    // Dispatcher runs the requeued job on the next tick and publishes it.
    await s.social.tick();
    const published = await s.call<SocialJob>("jobs.status", { id: scheduled!.id });
    expect(published).toMatchObject({
      status: "succeeded",
      platformId: `post-${scheduled!.id}`,
    });
    expect(attempts).toBe(2);

    // Resolving the already-resolved sibling item is idempotent and does not disturb the published job.
    await expect(
      s.call("browser.needsHuman.resolve", { id: jobItems[1]!.id }, owner),
    ).resolves.toEqual({});
    expect((await s.call<SocialJob>("jobs.status", { id: scheduled!.id })).status).toBe(
      "succeeded",
    );
  });

  it("requeues a job held for an unexpected screen when resolved", async () => {
    const s = await fixture();
    const account = await s.account();
    const campaign = await s.campaign([account]);
    const [scheduled] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
    await s.call("execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" });

    s.send.mockRejectedValueOnce(new UnexpectedScreen(summary));
    await s.social.tick();

    expect(await s.call<SocialJob>("jobs.status", { id: scheduled!.id })).toMatchObject({
      status: "review",
      reviewReason: "unexpected_screen",
    });
    const listed = await s.call<{ items: Array<{ id: string; jobId?: string }> }>(
      "browser.needsHuman.list",
    );
    expect(listed.items).toHaveLength(1);

    await s.call("browser.needsHuman.resolve", { id: listed.items[0]!.id }, owner);

    expect(await s.call<SocialJob>("jobs.status", { id: scheduled!.id })).toMatchObject({
      status: "queued",
    });
    expect((await s.call<{ items: unknown[] }>("browser.needsHuman.list")).items).toHaveLength(0);
  });

  it("resolves cleanly when the item has no jobId or its job is no longer in human review", async () => {
    const s = await fixture();
    const account = await s.account();
    const campaign = await s.campaign([account]);
    const [scheduled] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
    const queue = new NeedsHumanQueue(s.social.audience, () => s.clock.value);

    const noJob = await queue.open({
      accountId: account.id,
      kind: "login",
      url: "https://x.example/login",
    });
    const alreadyQueued = await queue.open({
      accountId: account.id,
      kind: "verification",
      url: "https://x.example/verify",
      jobId: scheduled!.id,
    });
    const missingJob = await queue.open({
      accountId: account.id,
      kind: "captcha",
      url: "https://x.example/captcha",
      jobId: "nonexistent-job-id",
    });
    const approvalJob: SocialJob = {
      ...scheduled!,
      id: "awaiting-approval-job",
      dedupeKey: "awaiting-approval-job",
      status: "review",
      reviewReason: "awaiting_approval",
    };
    await s.social.writeJob(approvalJob);
    const awaitingApproval = await queue.open({
      accountId: account.id,
      kind: "verification",
      url: "https://x.example/verify",
      jobId: approvalJob.id,
    });

    await expect(s.call("browser.needsHuman.resolve", { id: noJob.id }, owner)).resolves.toEqual(
      {},
    );
    await expect(
      s.call("browser.needsHuman.resolve", { id: alreadyQueued.id }, owner),
    ).resolves.toEqual({});
    await expect(
      s.call("browser.needsHuman.resolve", { id: missingJob.id }, owner),
    ).resolves.toEqual({});
    await expect(
      s.call("browser.needsHuman.resolve", { id: awaitingApproval.id }, owner),
    ).resolves.toEqual({});

    expect((await s.call<{ items: unknown[] }>("browser.needsHuman.list")).items).toHaveLength(0);
    expect((await s.call<SocialJob>("jobs.status", { id: scheduled!.id })).status).toBe("queued");
    expect(await s.call<SocialJob>("jobs.status", { id: approvalJob.id })).toMatchObject({
      status: "review",
      reviewReason: "awaiting_approval",
    });
  });
});
