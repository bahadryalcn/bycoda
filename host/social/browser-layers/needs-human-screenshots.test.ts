import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NeedsHumanQueue } from "./needs-human";
import {
  configureNeedsHumanScreenshots,
  NEEDS_HUMAN_SCREENSHOT_SEND_BYTES,
  readNeedsHumanScreenshot,
  sweepNeedsHumanScreenshots,
} from "./needs-human-screenshots";
import { browserLayerActions } from "./browser-layer-actions";
import { memorySettings } from "./test-support";
import type { SocialActionContext } from "../core/social-actions";
import type { SocialPrincipal } from "../social";

const owner: SocialPrincipal = { kind: "owner", actorId: "owner" } as SocialPrincipal;
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const HOUR = 60 * 60 * 1000;

let directory: string;

async function put(id: string, ageMs = 0): Promise<void> {
  const file = join(directory, "needs-human", `${id}.jpg`);
  await writeFile(file, "x");
  const at = new Date(Date.now() - ageMs);
  await utimes(file, at, at);
}

const files = async () => (await readdir(join(directory, "needs-human"))).sort();

describe("needs-human screenshots", () => {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "needs-human-"));
    await mkdir(join(directory, "needs-human"));
    configureNeedsHumanScreenshots(directory);
  });
  afterEach(async () => {
    configureNeedsHumanScreenshots(undefined);
    await rm(directory, { recursive: true, force: true });
  });

  it("deletes the picture when the item is resolved", async () => {
    await put(A);
    const queue = new NeedsHumanQueue(memorySettings());
    const item = await queue.open({
      accountId: "acc",
      kind: "captcha",
      url: "https://x.example",
      screenshotId: A,
    });
    await queue.resolve(item.id, owner);
    expect(await files()).toEqual([]);
  });

  it("drops the capture of a repeated detection and keeps the open item's picture", async () => {
    await put(A);
    await put(B);
    const queue = new NeedsHumanQueue(memorySettings());
    const base = { accountId: "acc", kind: "captcha" as const, url: "https://x.example" };
    await queue.open({ ...base, screenshotId: A });
    await queue.open({ ...base, screenshotId: B });
    expect(await files()).toEqual([`${A}.jpg`]);
  });

  it("sweeps only old pictures that no open item references", async () => {
    await put(A, 2 * HOUR);
    await put(B, 2 * HOUR);
    await put(C, 0);
    await sweepNeedsHumanScreenshots(new Set([A]), Date.now());
    expect(await files()).toEqual([`${A}.jpg`, `${C}.jpg`]);
  });

  it("ignores ids that are not screenshot names", async () => {
    await put(A);
    const queue = new NeedsHumanQueue(memorySettings());
    const item = await queue.open({
      accountId: "acc",
      kind: "captcha",
      url: "https://x.example",
      screenshotId: "../escape",
    });
    await queue.resolve(item.id, owner);
    expect(await files()).toEqual([`${A}.jpg`]);
  });

  it("shows the owner only the open item's picture, never to a session", async () => {
    await put(A);
    await put(B);
    const store = memorySettings();
    const queue = new NeedsHumanQueue(store);
    const item = await queue.open({
      accountId: "acc",
      kind: "captcha",
      url: "https://x.example",
      screenshotId: A,
    });
    const action = browserLayerActions["browser.needsHuman.screenshot"]!;
    const ctx = { store, principal: owner } as unknown as SocialActionContext;
    expect(action.ownerOnly).toBe(true);
    expect(await action.run(ctx, { id: item.id })).toEqual({
      image: Buffer.from("x").toString("base64"),
    });
    // B exists on disk but no open item references it.
    expect(await action.run(ctx, { id: B })).toEqual({});
    await queue.resolve(item.id, owner);
    expect(await action.run(ctx, { id: item.id })).toEqual({});
  });

  it("does not send a picture larger than one Host message can carry", async () => {
    await writeFile(
      join(directory, "needs-human", `${A}.jpg`),
      Buffer.alloc(NEEDS_HUMAN_SCREENSHOT_SEND_BYTES + 1),
    );
    expect(await readNeedsHumanScreenshot(A)).toBeUndefined();
    expect(await readNeedsHumanScreenshot("../escape")).toBeUndefined();
  });
});
