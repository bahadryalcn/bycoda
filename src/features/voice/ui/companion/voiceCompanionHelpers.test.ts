import { describe, expect, it } from "vitest";
import { appendVoiceChatTurn, nextVoiceChatTurns } from "./useVoiceChatTurns";
import { voiceJobsNeedReview } from "./voiceJobAutoStart";
import type { VoiceJobDraft } from "../../model/voiceJobs";

describe("appendVoiceChatTurn", () => {
  it("adds owner and assistant lines as separate bubbles", () => {
    const turns = appendVoiceChatTurn(
      appendVoiceChatTurn([], "owner", "Open the tests"),
      "assistant",
      "Done.",
    );
    expect(turns.map((turn) => [turn.role, turn.text])).toEqual([
      ["owner", "Open the tests"],
      ["assistant", "Done."],
    ]);
  });

  it("grows a streamed reply in place instead of adding a bubble per update", () => {
    let turns = appendVoiceChatTurn([], "assistant", "The tests");
    turns = appendVoiceChatTurn(turns, "assistant", "The tests are passing.");
    expect(turns).toHaveLength(1);
    expect(turns[0]!.text).toBe("The tests are passing.");
  });

  it("ignores blank text and an exact repeat of the last line", () => {
    const first = appendVoiceChatTurn([], "owner", "Hello");
    expect(appendVoiceChatTurn(first, "owner", "   ")).toHaveLength(1);
    expect(appendVoiceChatTurn(first, "owner", "Hello")).toHaveLength(1);
  });

  it("keeps only the most recent lines", () => {
    let turns: ReturnType<typeof appendVoiceChatTurn> = [];
    for (let index = 0; index < 40; index++)
      turns = appendVoiceChatTurn(turns, index % 2 ? "owner" : "assistant", `line ${index}`);
    expect(turns).toHaveLength(16);
    expect(turns.at(-1)!.text).toBe("line 39");
  });
});

describe("nextVoiceChatTurns", () => {
  const lines = (turns: ReturnType<typeof nextVoiceChatTurns>) =>
    turns.map((turn) => [turn.role, turn.text]);

  it("turns the faded line into the final one in place, and removes a rejected one", () => {
    const partial = (text: string, id = "one") => ({
      id,
      source: "microphone" as const,
      text,
      final: false,
    });
    const idle = { transcript: "", message: "Hello.", visible: true, ownerTurn: 0 };
    const started = nextVoiceChatTurns([], {}, idle);
    const first = { ...idle, partial: partial("Open") };
    let turns = nextVoiceChatTurns(started, idle, first);
    const { id } = turns[1]!;
    expect(turns[1]).toMatchObject({ role: "owner", text: "Open", utterance: "one" });
    const second = { ...idle, partial: partial("Open the test") };
    turns = nextVoiceChatTurns(turns, first, second);
    expect(turns[1]).toMatchObject({ id, text: "Open the test", utterance: "one" });
    const final = { ...idle, transcript: "Open the tests.", ownerTurn: 1 };
    turns = nextVoiceChatTurns(turns, second, final);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toEqual({ id, role: "owner", text: "Open the tests." });

    const noise = { ...final, partial: partial("uh", "two") };
    turns = nextVoiceChatTurns(turns, final, noise);
    expect(turns).toHaveLength(3);
    turns = nextVoiceChatTurns(turns, noise, final);
    expect(lines(turns)).toEqual([
      ["assistant", "Hello."],
      ["owner", "Open the tests."],
    ]);
  });

  it("shows the same words spoken again as a new owner line", () => {
    let seen = { transcript: "", message: "", visible: true, ownerTurn: 0 };
    let turns: ReturnType<typeof nextVoiceChatTurns> = [];
    for (const now of [
      { ...seen, transcript: "Selam Arif.", ownerTurn: 1 },
      { ...seen, transcript: "Selam Arif.", ownerTurn: 1, message: "Selam Bahadır! Nasılsın?" },
      // Same text, so only the turn counter tells the two utterances apart.
      { ...seen, transcript: "Selam Arif.", ownerTurn: 2, message: "Selam Bahadır! Nasılsın?" },
      { ...seen, transcript: "Selam Arif.", ownerTurn: 2, message: "Selam Bahadır! Buradayım." },
    ]) {
      turns = nextVoiceChatTurns(turns, seen, now);
      seen = now;
    }
    expect(lines(turns)).toEqual([
      ["owner", "Selam Arif."],
      ["assistant", "Selam Bahadır! Nasılsın?"],
      ["owner", "Selam Arif."],
      ["assistant", "Selam Bahadır! Buradayım."],
    ]);
  });

  it("adds a repeated owner line even before any reply, and clears lines when hidden", () => {
    const first = { transcript: "Bekle", message: "", visible: true, ownerTurn: 1 };
    let turns = nextVoiceChatTurns([], {}, first);
    turns = nextVoiceChatTurns(turns, first, { ...first, ownerTurn: 2 });
    expect(lines(turns)).toEqual([
      ["owner", "Bekle"],
      ["owner", "Bekle"],
    ]);
    expect(nextVoiceChatTurns(turns, first, { ...first, visible: false })).toEqual([]);
  });

  it("keeps one line for a reply that goes on after the owner speaks", () => {
    const asked = { transcript: "Open the shop", message: "", visible: true, ownerTurn: 1 };
    const started = { ...asked, message: "I opened" };
    const interrupted = { ...started, transcript: "Thanks", ownerTurn: 2 };
    const finished = { ...interrupted, message: "I opened the shop." };
    let turns = nextVoiceChatTurns([], {}, asked);
    turns = nextVoiceChatTurns(turns, asked, started);
    turns = nextVoiceChatTurns(turns, started, interrupted);
    const id = turns[1]!.id;
    turns = nextVoiceChatTurns(turns, interrupted, finished);
    expect(lines(turns)).toEqual([
      ["owner", "Open the shop"],
      ["assistant", "I opened the shop."],
      ["owner", "Thanks"],
    ]);
    expect(turns[1]!.id).toBe(id);
  });

  it("keeps one line per response when the owner's speech clears it in between", () => {
    let seen: Parameters<typeof nextVoiceChatTurns>[2] = {
      transcript: "Open the shop",
      message: "I opened",
      visible: true,
      ownerTurn: 1,
      replyId: "r1",
    };
    let turns = nextVoiceChatTurns([], {}, seen);
    const id = turns[1]!.id;
    for (const change of [
      { message: "" },
      { partial: { id: "u", source: "microphone" as const, text: "Tha", final: false } },
      { partial: undefined, transcript: "Thanks", ownerTurn: 2 },
      { message: "I opened the shop." },
      // The next response starts with the same letter and is still its own line.
      { message: "I", replyId: "r2" },
      { message: "I can help." },
    ]) {
      const now = { ...seen, ...change };
      turns = nextVoiceChatTurns(turns, seen, now);
      seen = now;
    }
    expect(lines(turns)).toEqual([
      ["owner", "Open the shop"],
      ["assistant", "I opened the shop."],
      ["owner", "Thanks"],
      ["assistant", "I can help."],
    ]);
    expect(turns[1]!.id).toBe(id);
  });
});

describe("voiceJobsNeedReview", () => {
  const ready = {
    id: "1",
    kind: "project",
    title: "Title",
    request: "Request",
    projectId: "pa",
    projectIds: ["pa"],
  } as unknown as VoiceJobDraft;
  const capabilities = { quickNotes: false, quickAutomations: false };
  const isReady = (row: VoiceJobDraft) => row.title.trim().length > 0;

  it("starts ready jobs directly when review is off or unset", () => {
    expect(voiceJobsNeedReview([ready], capabilities, false, isReady)).toBe(false);
    expect(voiceJobsNeedReview([ready], capabilities, undefined, isReady)).toBe(false);
  });

  it("keeps the review when the owner asked for it", () => {
    expect(voiceJobsNeedReview([ready], capabilities, true, isReady)).toBe(true);
  });

  it("falls back to the review when a draft is incomplete", () => {
    const blank = { ...ready, title: "" } as VoiceJobDraft;
    expect(voiceJobsNeedReview([blank], capabilities, false, isReady)).toBe(true);
  });
});
