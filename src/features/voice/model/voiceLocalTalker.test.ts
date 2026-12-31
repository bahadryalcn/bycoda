import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";

const run = vi.hoisted(() => vi.fn());
vi.mock("../../../integrations/harness", () => ({
  runHarnessTextPrompt: run,
  canRunHarnessTextPrompt: () => true,
  warmupHarnessText: vi.fn(),
}));
vi.mock("../../../platform/tauri/fs", () => ({ homeDir: vi.fn(async () => "/home/owner") }));
vi.mock("./voiceReplyModel", () => ({
  voiceReplyModel: async (session: any) => ({
    harness: session.harness,
    model: session.model,
    modelSettings: {},
  }),
}));
import { noticeText, spokenPieces, talkLocally, type LocalTalk } from "./voiceLocalTalker";
import { TalkerReply, type VoiceNotice } from "./voiceTalkerReply";

const talk = (call: LocalTalk["call"], signal = new AbortController().signal) =>
  talkLocally({
    session: {
      id: "s",
      cwd: "/p",
      harness: "grok",
      model: "grok-4.6",
      blocks: [],
    } as unknown as Session,
    transcript: "Close the browser",
    history: [],
    signal,
    language: "en",
    call,
  });
const tool = (name: string, args = {}) => JSON.stringify({ type: "tool", name, args });

beforeEach(() => {
  run.mockReset();
});

it("says the assistant's answer as it is, without another model call", async () => {
  run.mockResolvedValueOnce(tool("ask_assistant", { request: "Close the browser" }));
  const telling = { heard: vi.fn(), unheard: vi.fn() };
  const call = vi.fn(
    async () =>
      new TalkerReply(
        { status: "completed", reply: "The browser is closed." },
        { telling, plain: { status: "completed", text: "The browser is closed." } },
      ),
  );
  expect(await talk(call)).toEqual({ text: "The browser is closed.", telling });
  expect(call).toHaveBeenCalledExactlyOnceWith("ask_assistant", { request: "Close the browser" });
  expect(run).toHaveBeenCalledTimes(1);
});

it("gives a short sign when the work goes on, and never claims a result", async () => {
  run.mockResolvedValueOnce(tool("ask_assistant", { request: "Close the browser" }));
  const said = await talk(async () => new TalkerReply({ status: "working", taskId: "t" }));
  expect(said).toMatchObject({ text: expect.any(String) });
  expect(said).not.toHaveProperty("telling");
  expect(run).toHaveBeenCalledTimes(1);
});

it("says in the owner's language that an answer is hidden, is missing or a stop is in doubt", async () => {
  const telling = { heard: vi.fn(), unheard: vi.fn() };
  const notice = (more: Partial<VoiceNotice>): VoiceNotice => ({
    kind: "result",
    text: "data for a model",
    telling,
    ...more,
  });
  const gap = (kind: "hidden" | "no_reply") =>
    notice({ plain: { status: "completed", text: "English data", gap: kind } });
  const texts = ["en", "tr"].flatMap((language) =>
    [gap("hidden"), gap("no_reply"), notice({ kind: "stop" })].map((item) =>
      noticeText(item, language),
    ),
  );
  expect(new Set(texts).size).toBe(6);
  for (const text of texts) expect(text).not.toMatch(/English data|data for a model|^$/);

  run.mockResolvedValueOnce(tool("ask_assistant", { request: "What did the build say?" }));
  const plain = { status: "completed", text: "English data", gap: "hidden" as const };
  expect(
    await talk(async () => new TalkerReply({ status: "completed" }, { telling, plain })),
  ).toEqual({ text: texts[0], telling });
});

it("stays silent only when its own rules allow it", async () => {
  run.mockResolvedValue(tool("stay_silent"));
  expect(await talk(async () => new TalkerReply({ status: "silent" }, { quiet: true }))).toEqual({
    quiet: true,
  });
  run.mockReset();
  run
    .mockResolvedValueOnce(tool("stay_silent"))
    .mockResolvedValueOnce('{"type":"reply","text":"Which one?"}');
  expect(await talk(async () => new TalkerReply({ status: "refused", error: "Answer." }))).toEqual({
    text: "Which one?",
  });
  expect(run.mock.calls[1][0].prompt).toContain("refused");
});

it("cannot call anything but the voice's own functions", async () => {
  run.mockResolvedValueOnce(tool("app_tool_call", { action: "git.push" }));
  const call = vi.fn();
  expect(await talk(call)).toMatchObject({ text: expect.any(String) });
  expect(call).not.toHaveBeenCalled();
});

it("ends without words when a newer turn replaces it", async () => {
  const newer = new AbortController();
  run.mockImplementationOnce(async () => {
    newer.abort();
    return '{"type":"reply","text":"Too late."}';
  });
  await expect(talk(vi.fn(), newer.signal)).rejects.toThrow();
});

it("splits a long answer into pieces the local voice can confirm, and loses no words", () => {
  const long = `${"A sentence about the build. ".repeat(60)}${"word ".repeat(300)}`;
  const pieces = spokenPieces(long);
  expect(pieces.length).toBeGreaterThan(3);
  expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThanOrEqual(700);
  const words = (text: string) => text.split(/\s+/).filter(Boolean);
  expect(words(pieces.join(" "))).toEqual(words(long));
});
