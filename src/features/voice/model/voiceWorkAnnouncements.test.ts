import { describe, expect, it } from "vitest";
import {
  VOICE_WORK_UPDATE_MAX_AGE_MS,
  HostNarrationDedupe,
  narrationUpdateEvent,
  parseFollowedNarration,
  settleHostNarration,
  voiceAnnouncementsOpen,
  voiceTurnEndedKeys,
  voiceWorkEnded,
  voiceWorkEndedUpdate,
  VoiceWorkUpdates,
} from "./voiceWorkAnnouncements";
import type { VoiceWorkEntry } from "./voiceWorkLedger";

const entry = (overrides: Partial<VoiceWorkEntry> = {}): VoiceWorkEntry => ({
  id: "w1",
  tool: "app_tool_call",
  action: "workspace.sessions.create",
  request: "build a game",
  startedAt: 1,
  status: "done",
  progress: "finished",
  sessionIds: ["s1"],
  jobIds: [],
  title: "Snake game",
  ...overrides,
});
it("separates progress, problems and completed followed jobs for spoken notices", () => {
  expect(narrationUpdateEvent("progress", "e", "job.running")).toBe("progress");
  expect(narrationUpdateEvent("progress", "e", "job.problem")).toBe("attention");
  expect(narrationUpdateEvent("progress", "e", "job.waiting")).toBe("attention");
  expect(narrationUpdateEvent("followed-work", "notification:tracked:job:one:done:t")).toBe(
    "completed",
  );
  expect(narrationUpdateEvent("followed-work", "notification:tracked:session:one:stalled:t")).toBe(
    "attention",
  );
  const stalled = voiceWorkEnded(entry({ progress: "stalled" }));
  expect(stalled.event).toBe("attention");
  expect(stalled.data).toContain('"result":"stalled"');
  expect(stalled.speech).toContain("Stalled");
});
describe("work ended wording", () => {
  it("says failed, not finished, for a failed session", () => {
    const failed = voiceWorkEnded(entry({ progress: "failed" }));
    expect(failed.data).toContain('"result":"failed"');
    expect(failed.speech).toMatch(/^Failed:/u);
    expect(failed.keys).toEqual(["s1:failed"]);
  });
  it("announces a session that needs the owner", () => {
    const waiting = voiceWorkEnded(entry({ progress: "waiting" }));
    expect(waiting.data).toContain("started needs input");
    expect(waiting.data).toContain('"result":"needs your input"');
    expect(waiting.speech).toMatch(/^Needs your input:/u);
    expect(waiting.id).toBe("w1:waiting");
    expect(waiting.keys).toEqual(["s1:waiting"]);
  });
  it("keeps a batch announcement independent of followed session receipts", () => {
    expect(
      voiceWorkEnded(entry({ progress: "failed", sessionIds: ["s1", "s2"] })).keys,
    ).toBeUndefined();
    expect(voiceWorkEnded(entry({ progress: "waiting", jobIds: ["j1"] })).keys).toBeUndefined();
  });
});

describe("settleHostNarration", () => {
  const id = (state: string, turn: string) => `notification:tracked:session:s1:${state}:${turn}`;
  const failedUpdate = () => voiceWorkEnded(entry({ progress: "failed" }));

  it("an unplayed, aborted or failed Host claim does not silence the ledger", () => {
    const dedupe = new HostNarrationDedupe();
    expect(settleHostNarration(dedupe, id("failed", "t1"), "unplayed")).toBe("unknown");
    expect(dedupe.hostCovers(failedUpdate().keys)).toBe(false);
  });

  it("a played Host event covers the ledger, and so does a queued no-receipt one", () => {
    const dedupe = new HostNarrationDedupe();
    expect(settleHostNarration(dedupe, id("failed", "t1"), "played")).toBe("delivered");
    expect(dedupe.hostCovers(failedUpdate().keys)).toBe(true);
    const queued = new HostNarrationDedupe();
    expect(settleHostNarration(queued, id("failed", "t1"), "queued")).toBe("unknown");
    expect(queued.hostCovers(failedUpdate().keys)).toBe(true);
  });

  it("settles delivered without speaking only for an event the desktop provably played", () => {
    const dedupe = new HostNarrationDedupe();
    expect(dedupe.desktopCovers(id("done", "t1"))).toBe(false);
    dedupe.desktopSpoke(["s1:done"]);
    expect(dedupe.desktopCovers(id("done", "t1"))).toBe(true);
    expect(settleHostNarration(dedupe, id("done", "t1"), "covered")).toBe("delivered");
  });

  it("a ledger update handed to a receipt-less provider silences the Host event, undelivered", () => {
    const dedupe = new HostNarrationDedupe();
    dedupe.desktopQueued(voiceWorkEnded(entry()).keys);
    expect(dedupe.desktopCovers(id("done", "t1"))).toBe(false);
    expect(dedupe.desktopHandedOff(id("done", "t1"))).toBe(true);
    expect(settleHostNarration(dedupe, id("done", "t1"), "handed")).toBe("unknown");
    dedupe.sessionRestarted("s1");
    expect(dedupe.desktopHandedOff(id("done", "t2"))).toBe(false);
  });

  it("the turn-ended line and the Host's done event of one session cover each other", () => {
    const host = new HostNarrationDedupe();
    settleHostNarration(host, id("done", "t1"), "played");
    expect(host.hostCovers(voiceTurnEndedKeys("s1"))).toBe(true);
    expect(host.hostCovers(voiceTurnEndedKeys("s2"))).toBe(false);
    const desktop = new HostNarrationDedupe();
    desktop.desktopQueued(voiceTurnEndedKeys("s1"));
    expect(desktop.desktopHandedOff(id("done", "t1"))).toBe(true);
    expect(desktop.desktopHandedOff(id("failed", "t1"))).toBe(false);
  });

  it("speaks the Host event of a second turn after the session ran again", () => {
    const dedupe = new HostNarrationDedupe();
    dedupe.desktopSpoke(["s1:done"]);
    dedupe.sessionRestarted("s1");
    expect(dedupe.desktopCovers(id("done", "t2"))).toBe(false);
    settleHostNarration(dedupe, id("done", "t1"), "played");
    dedupe.sessionRestarted("s1");
    expect(dedupe.hostCovers(["s1:done"])).toBe(false);
  });

  it("queued desktop speech that never played does not cover the Host event", () => {
    const dedupe = new HostNarrationDedupe();
    // The companion calls desktopSpoke only from a played receipt; a queued update leaves no mark.
    expect(dedupe.desktopCovers(id("failed", "t1"))).toBe(false);
  });
});

describe("HostNarrationDedupe", () => {
  const eventId = (state: string, turn = "") =>
    `notification:tracked:session:s1:${state}${turn ? `:${turn}` : ""}`;

  it("parses followed-session narration ids", () => {
    expect(parseFollowedNarration(eventId("failed", "t9"))).toEqual({
      sessionId: "s1",
      state: "failed",
      key: "s1:failed",
    });
    expect(parseFollowedNarration(eventId("waiting"))?.key).toBe("s1:waiting");
    expect(parseFollowedNarration("notification:tracked:job:j1:done")).toBeUndefined();
    expect(parseFollowedNarration("notification:reminder:x")).toBeUndefined();
  });

  it("keeps the ledger quiet when the Host narrated the same session and state", () => {
    const dedupe = new HostNarrationDedupe();
    dedupe.hostSpoke(eventId("failed", "t1"));
    expect(dedupe.hostCovers(voiceWorkEnded(entry({ progress: "failed" })).keys)).toBe(true);
    expect(dedupe.hostCovers(voiceWorkEnded(entry({ progress: "finished" })).keys)).toBe(false);
    expect(dedupe.hostCovers(undefined)).toBe(false);
  });

  it("tells the Host narration the desktop already announced it", () => {
    const dedupe = new HostNarrationDedupe();
    dedupe.desktopSpoke(voiceWorkEnded(entry({ progress: "waiting" })).keys);
    expect(dedupe.desktopCovers(eventId("waiting", "t2"))).toBe(true);
    expect(dedupe.desktopCovers(eventId("done"))).toBe(false);
  });

  it("forgets a mark after the update age so a later turn is announced", () => {
    let now = 0;
    const dedupe = new HostNarrationDedupe(() => now);
    dedupe.hostSpoke(eventId("done"));
    now = VOICE_WORK_UPDATE_MAX_AGE_MS + 1;
    expect(dedupe.hostCovers(["s1:done"])).toBe(false);
  });
});

const open = {
  status: "live",
  presence: "active",
  muted: false,
  speakerMuted: false,
  holdAnnouncements: false,
  phase: "listening",
  playback: false,
};

describe("voiceAnnouncementsOpen", () => {
  it("opens only for a present, listening, unmuted live call that is not held", () => {
    expect(voiceAnnouncementsOpen(open)).toBe(true);
    expect(voiceAnnouncementsOpen({ ...open, playback: undefined })).toBe(true);
    for (const closed of [
      { status: "reconnecting" },
      { presence: "idle" },
      { muted: true },
      { speakerMuted: true },
      { holdAnnouncements: true },
      { phase: "replying" },
      { playback: true },
    ])
      expect(voiceAnnouncementsOpen({ ...open, ...closed })).toBe(false);
  });
});

describe("updates", () => {
  it("quote the work as data with its ids and outcome", () => {
    const text = voiceWorkEndedUpdate(entry());
    expect(text).toMatch(/one short sentence/);
    expect(text).toContain('"work":"Snake game"');
    expect(text).toContain('"result":"finished"');
    expect(text).toContain('"sessionIds":["s1"]');
    expect(voiceWorkEndedUpdate(entry({ progress: "failed" }))).toContain('"result":"failed"');
  });

  it("use the action when there is no title", () => {
    expect(voiceWorkEnded(entry({ title: undefined })).data).toContain(
      '"work":"workspace.sessions.create"',
    );
  });
});

describe("VoiceWorkUpdates", () => {
  const update = (id: string) => ({ id, data: id, speech: id });

  it("holds updates until taken, replacing repeats and keeping the newest four", () => {
    const queue = new VoiceWorkUpdates(() => 0);
    queue.add([update("a"), update("b")]);
    queue.add([update("a")]);
    expect(queue.take().map((item) => item.id)).toEqual(["b", "a"]);
    expect(queue.size).toBe(0);
    queue.add(["1", "2", "3", "4", "5"].map(update));
    expect(queue.take().map((item) => item.id)).toEqual(["2", "3", "4", "5"]);
  });

  it("drops stale news instead of speaking it late", () => {
    let now = 0;
    const queue = new VoiceWorkUpdates(() => now);
    queue.add([update("old")]);
    now = VOICE_WORK_UPDATE_MAX_AGE_MS + 1;
    queue.add([update("new")]);
    expect(queue.take().map((item) => item.id)).toEqual(["new"]);
  });

  it("puts back undelivered updates ahead of newer ones", () => {
    const queue = new VoiceWorkUpdates(() => 0);
    queue.add([update("later")]);
    queue.restore([update("first")]);
    expect(queue.take().map((item) => item.id)).toEqual(["first", "later"]);
  });
});
