import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostStore } from "../../store";
import { AssistantRepository } from "../repository";
import { HostAssistant } from "../service";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
const admission = { environmentId: "host", deviceHash: "device", authorized: async () => true };

async function setup(profile: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "narration-followed-"));
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  let now = noon.getTime();
  const store = new HostStore(join(dir, "host.db"));
  const service = new HostAssistant(store, {
    now: () => now,
    listProjects: async () => [{ id: "project", path: "/p", name: "Dayı" }],
    withVoiceNarrationAuthorization: async (_input, _admission, effect) => effect(() => true),
  });
  cleanups.push(async () => {
    await service.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await service.ready;
  const request = (input: Parameters<HostAssistant["request"]>[0]) =>
    service.request(input, "owner", admission);
  const current = (await request({ op: "snapshot" })).snapshot!.profile;
  await request({
    op: "profile.update",
    expectedVersion: current.version,
    patch: {
      name: "Fixture",
      dailyTokenBudget: 100000,
      enabled: true,
      setupComplete: true,
      voiceNarration: false,
      proactiveSpeech: "never",
      language: "tr-TR",
      quietStart: 0,
      quietEnd: 0,
      ...profile,
    },
  });
  const repository = new AssistantRepository(store);
  const room = (await service.globalRoomBinding())!;
  const base = { threadId: room.id, generation: "generation" };
  const follow = (requestedBy: string | undefined, state = "done", id = "s1") => {
    const noticeId = `tracked:session:${id}:${state}`;
    return repository.put("runtime", {
      id: `notification:${noticeId}`,
      version: 0,
      createdAt: now,
      updatedAt: now,
      value: {
        id: noticeId,
        kind: `job.${state}`,
        title: "Session: Pac-Man",
        body: "Session is done.",
        createdAt: now,
        projectId: "project",
        projectIds: ["project"],
        ...(requestedBy
          ? { followed: { kind: "session", id, title: "Pac-Man", requestedBy } }
          : {}),
      },
    });
  };
  const pending = async () => {
    await repository.put("runtime", {
      id: "automaticPresence",
      version: 0,
      createdAt: now,
      updatedAt: now,
      value: { state: "present", since: now, updatedAt: now, supported: true },
    });
    return (await request({ op: "narration.pending", ...base })).narrationEvents ?? [];
  };
  const track = (kind: string, id: string) =>
    repository.put("runtime", {
      id: `tracked:${kind}:${id}`,
      version: 0,
      createdAt: now,
      updatedAt: now,
      value: { kind, id, projectId: "project", title: "Pac-Man", state: "done" },
    });
  return {
    request,
    base,
    follow,
    track,
    heard: (id: string) => service.narrationHeard(id),
    pending,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("speaks followed work in the owner's language with the title, even with narration off", async () => {
  const f = await setup();
  await f.track("session", "s1");
  await f.follow("assistant");
  expect(await f.pending()).toEqual([
    {
      eventId: "notification:tracked:session:s1:done",
      kind: "followed-work",
      text: "Dayı projesindeki Pac-Man oturumu bitti.",
      createdAt: expect.any(Number),
    },
  ]);
});

it("narrates owner-requested follows in English and leaves unfollowed rows silent", async () => {
  const f = await setup({ language: "en-US" });
  await f.track("session", "s1");
  await f.follow("owner", "waiting");
  await f.follow(undefined, "done", "s2");
  expect((await f.pending()).map((event) => event.text)).toEqual([
    "The session Pac-Man in the Dayı project needs your input.",
  ]);
});

it("keeps an undelivered followed event narratable for two hours, not five minutes", async () => {
  const f = await setup();
  await f.track("session", "s1");
  await f.follow("assistant");
  f.advance(60 * 60_000);
  expect(await f.pending()).toHaveLength(1);
  f.advance(61 * 60_000);
  expect(await f.pending()).toEqual([]);
});

it("stops narrating once the follow is gone or the event was claimed", async () => {
  const f = await setup();
  await f.follow("assistant");
  expect(await f.pending()).toEqual([]);
  await f.track("session", "s1");
  const [event] = await f.pending();
  const claimed = await f.request({ op: "narration.claim", ...f.base, eventId: event.eventId });
  expect(claimed.narrationClaimed).toBe(true);
  expect(await f.pending()).toEqual([]);
});

it("reports a claimed event as heard so the phone push can skip it", async () => {
  const f = await setup();
  await f.track("session", "s1");
  await f.follow("assistant");
  expect(await f.heard("tracked:session:s1:done")).toBe(false);
  await f.pending(); // asserts presence, which the claim authority checks
  await f.request({
    op: "narration.claim",
    ...f.base,
    eventId: "notification:tracked:session:s1:done",
  });
  expect(await f.heard("tracked:session:s1:done")).toBe(true);
  await f.pending(); // re-asserts presence, which the settlement authority checks
  await f.request({
    op: "narration.settle",
    ...f.base,
    eventId: "notification:tracked:session:s1:done",
    state: "unknown",
  });
  expect(await f.heard("tracked:session:s1:done")).toBe(false);
});

it("counts a delivered event as heard for good, and a claim that never settles only briefly", async () => {
  const f = await setup();
  await f.track("session", "s1");
  await f.follow("assistant");
  await f.follow("assistant", "failed", "s2");
  await f.track("session", "s2");
  await f.pending();
  for (const state of ["done", "failed"])
    await f.request({
      op: "narration.claim",
      ...f.base,
      eventId: `notification:tracked:session:${state === "done" ? "s1" : "s2"}:${state}`,
    });
  await f.request({
    op: "narration.settle",
    ...f.base,
    eventId: "notification:tracked:session:s1:done",
    state: "delivered",
  });
  expect(await f.heard("tracked:session:s2:failed")).toBe(true);
  f.advance(91_000);
  expect(await f.heard("tracked:session:s2:failed")).toBe(false);
  expect(await f.heard("tracked:session:s1:done")).toBe(true);
});
