import { describe, expect, it, vi } from "vitest";
import type { SocialActionContext } from "../core/social-actions";
import {
  JobNotWaitingForHumanError,
  SocialJobNotFoundError,
} from "../execution/social-human-review";
import { browserLayerActions } from "./browser-layer-actions";
import { NeedsHumanQueue } from "./needs-human";
import { RecipeHealing } from "./healing";
import { memorySettings } from "./test-support";

function context(store = memorySettings(), kind: "owner" | "session" = "owner") {
  const requeueForHuman = vi.fn(async (_principal: unknown, jobId: string) => ({
    id: jobId,
    status: "queued",
  }));
  const service = {
    account: async (id: string) => ({ id, platform: "instagram" }),
    requeueForHuman,
  };
  return {
    store,
    requeueForHuman,
    ctx: {
      service,
      store,
      now: () => 1,
      principal: { kind, actorId: kind },
      operationId: "op",
    } as unknown as SocialActionContext,
  };
}

describe("browser layer actions", () => {
  it("lists waiting items in the client shape without the page URL", async () => {
    const { store, ctx } = context();
    await new NeedsHumanQueue(
      store,
      () => 3,
      () => "n1",
    ).open({
      accountId: "acc",
      kind: "suspicious_login",
      url: "https://x.example/checkpoint?token=secret",
      screenshotId: "shot",
    });
    const result = (await browserLayerActions["browser.needsHuman.list"]!.run(ctx, {})) as {
      items: Record<string, unknown>[];
    };
    expect(result.items).toEqual([
      {
        id: "n1",
        accountId: "acc",
        platform: "instagram",
        reason: "challenge",
        at: 3,
        screenshotRef: "shot",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("refuses an approval from a non-owner principal", async () => {
    const { store, ctx } = context(memorySettings(), "session");
    await new RecipeHealing(
      store,
      () => 1,
      () => "s1",
    ).suggest({
      accountId: "acc",
      platform: "x",
      step: "send",
      selector: "html > body:nth-child(2)",
      source: "decision",
    });
    await expect(
      browserLayerActions["browser.recipeSuggestions.approve"]!.run(ctx, { id: "s1" }),
    ).rejects.toThrow("Only the owner");
  });

  it("rejects an invalid identifier before touching the store", async () => {
    const { ctx } = context();
    await expect(
      browserLayerActions["browser.needsHuman.resolve"]!.run(ctx, { id: "" }),
    ).rejects.toThrow("Identifier is invalid");
  });

  it("requeues the job and clears sibling open items when resolving a waiting item", async () => {
    const { store, ctx, requeueForHuman } = context();
    let next = 0;
    const queue = new NeedsHumanQueue(
      store,
      () => 2,
      () => `n${++next}`,
    );
    await queue.open({
      accountId: "acc",
      kind: "captcha",
      url: "https://x.example/captcha",
      jobId: "job-1",
    });
    await queue.open({
      accountId: "acc",
      kind: "verification",
      url: "https://x.example/verify",
      jobId: "job-1",
    });

    await expect(
      browserLayerActions["browser.needsHuman.resolve"]!.run(ctx, { id: "n1" }),
    ).resolves.toEqual({});

    expect(requeueForHuman).toHaveBeenCalledTimes(1);
    expect(requeueForHuman).toHaveBeenCalledWith(ctx.principal, "job-1");
    expect(await queue.list()).toEqual([]);
  });

  it("skips requeue when jobId is absent or the job is already out of human review, but propagates unexpected errors", async () => {
    const { store, ctx, requeueForHuman } = context();
    let next = 0;
    const queue = new NeedsHumanQueue(
      store,
      () => 2,
      () => `n${++next}`,
    );
    await queue.open({ accountId: "acc", kind: "login", url: "https://x.example/login" });
    await queue.open({
      accountId: "acc",
      kind: "verification",
      url: "https://x.example/verify",
      jobId: "already-queued",
    });
    await queue.open({
      accountId: "acc",
      kind: "captcha",
      url: "https://x.example/captcha",
      jobId: "deleted-job",
    });
    await queue.open({
      accountId: "acc",
      kind: "captcha",
      url: "https://x.example/captcha",
      jobId: "db-error-job",
    });

    await expect(
      browserLayerActions["browser.needsHuman.resolve"]!.run(ctx, { id: "n1" }),
    ).resolves.toEqual({});
    expect(requeueForHuman).not.toHaveBeenCalled();

    requeueForHuman.mockRejectedValueOnce(new JobNotWaitingForHumanError());
    await expect(
      browserLayerActions["browser.needsHuman.resolve"]!.run(ctx, { id: "n2" }),
    ).resolves.toEqual({});

    requeueForHuman.mockRejectedValueOnce(new SocialJobNotFoundError());
    await expect(
      browserLayerActions["browser.needsHuman.resolve"]!.run(ctx, { id: "n3" }),
    ).resolves.toEqual({});

    requeueForHuman.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(
      browserLayerActions["browser.needsHuman.resolve"]!.run(ctx, { id: "n4" }),
    ).rejects.toThrow("database unavailable");
  });

  it("refuses resolution from a non-owner principal without calling requeueForHuman", async () => {
    const { store, ctx, requeueForHuman } = context(memorySettings(), "session");
    await new NeedsHumanQueue(
      store,
      () => 2,
      () => "n1",
    ).open({
      accountId: "acc",
      kind: "captcha",
      url: "https://x.example/captcha",
      jobId: "job-1",
    });

    await expect(
      browserLayerActions["browser.needsHuman.resolve"]!.run(ctx, { id: "n1" }),
    ).rejects.toThrow("Only the owner");
    expect(requeueForHuman).not.toHaveBeenCalled();
  });
});
