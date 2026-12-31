vi.mock("./voiceReplyModel", () => ({
  voiceReplyModel: async (session: any) => ({
    harness: session.harness,
    model: session.model,
    providerAccountId: session.providerAccountId,
    modelSettings: session.modelSettings ?? {},
  }),
}));
import { expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
const { run, warmup } = vi.hoisted(() => ({ run: vi.fn(), warmup: vi.fn(async () => {}) }));
vi.mock("../../../integrations/harness", () => ({
  canRunHarnessTextPrompt: () => true,
  runHarnessTextPrompt: run,
  warmupHarnessText: warmup,
}));
import { warmVoiceReply, SentenceStream } from "./voiceConversation";
import { talkLocally } from "./voiceLocalTalker";

const talk = (session: Session) =>
  talkLocally({
    session,
    transcript: "What is this module for?",
    history: [],
    signal: new AbortController().signal,
    language: "en",
    call: vi.fn(),
  });

it("uses an isolated signed-in provider request while the coding session remains busy", async () => {
  run.mockResolvedValue('{"type":"reply","text":"Still working."}');
  const session = {
    id: "a",
    title: "Alpha",
    cwd: "/project",
    harness: "grok",
    model: "grok-4.6",
    modelSettings: {},
    busy: true,
    blocks: [],
  } as unknown as Session;
  expect(await talk(session)).toEqual({ text: "Still working." });
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      harness: "grok",
      cwd: "/project",
      ephemeral: true,
      signal: expect.any(AbortSignal),
    }),
  );
  expect(session.busy).toBe(true);
});

it("shares only overlapping talker warmups", async () => {
  warmup.mockClear();
  const session = {
    id: "workspace",
    cwd: "/project",
    harness: "codex",
    model: "gpt-6-astra",
    modelSettings: { effort: "max", thinking: "true" },
  } as unknown as Session;
  await Promise.all([warmVoiceReply(session), warmVoiceReply(session)]);
  expect(warmup).toHaveBeenCalledOnce();
  expect(warmup).toHaveBeenCalledWith(
    "codex",
    "/project",
    expect.objectContaining({
      modelSettings: { effort: "low" },
    }),
  );
  await warmVoiceReply(session);
  expect(warmup).toHaveBeenCalledTimes(2);
});

it("replies with low effort on a process warmed with the same model and settings", async () => {
  run.mockResolvedValue('{"type":"reply","text":"Hazırım."}');
  const session = {
    id: "b",
    title: "Beta",
    cwd: "/project",
    harness: "grok",
    model: "grok-4.6",
    modelSettings: { effort: "max", thinking: "true", context: "1m" },
    blocks: [],
  } as unknown as Session;
  await warmVoiceReply(session);
  await talk(session);
  const settings = { effort: "low", context: "1m" };
  expect(warmup).toHaveBeenCalledWith(
    "grok",
    "/project",
    expect.objectContaining({ model: "grok-4.6", modelSettings: settings }),
  );
  const [, , warmed] = warmup.mock.calls.at(-1)! as unknown as [string, string, object];
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ ...warmed, cwd: "/project" }));
});

it("splits streamed text into sentences without breaking numbers, versions or abbreviations", () => {
  const stream = new SentenceStream();
  const out = [
    ...stream.push("Merhaba! Sürüm 3."),
    ...stream.push("5 hazır, vb. dosyalar da var. Örn. config.ts değ"),
    ...stream.push("işti… Is it done? Yes"),
  ];
  expect(out).toEqual([
    "Merhaba!",
    "Sürüm 3.5 hazır, vb. dosyalar da var.",
    "Örn. config.ts değişti…",
    "Is it done?",
  ]);
  expect(stream.end()).toEqual(["Yes"]);
});
