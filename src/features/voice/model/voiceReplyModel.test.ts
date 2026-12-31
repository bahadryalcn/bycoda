// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), request: vi.fn(), resolve: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../connections/public/connections", () => ({ remoteRequest: mocks.request }));
vi.mock("../../model-routing/public/choice", () => ({ resolveModelRouting: mocks.resolve }));
import { saveDraftTarget } from "../../connections/public/draftTarget";
import { voiceReplyModel } from "./voiceReplyModel";
import { voiceModelSettings } from "./voiceConversation";
const session: Session = {
  id: "voice-session",
  runtimeMode: "auto",
  title: "Voice",
  cwd: "/voice",
  blocks: [],
  harness: "codex",
  providerAccountId: "session-account",
  model: "profile-model",
  modelSettings: { effort: "high" },
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.invoke.mockResolvedValue([
    { id: "local", localHost: true, endpoint: "http://127.0.0.1:1234" },
  ]);
  mocks.request.mockResolvedValue({ capabilities: ["models.routing.v1"] });
});
it("only asks capable Hosts to rank the bound reply pool and scope it to the project", async () => {
  mocks.resolve.mockResolvedValue({ ok: false, reason: "notConfigured" });
  await voiceReplyModel(session, "fast");
  expect(mocks.resolve).toHaveBeenLastCalledWith("local", { role: "voice.reply" });
  mocks.request.mockResolvedValue({ capabilities: ["models.routing.v1", "voice.routing.v1"] });
  await voiceReplyModel(session, "deep");
  expect(mocks.resolve).toHaveBeenLastCalledWith("local", {
    role: "voice.reply",
    cwd: "/voice",
    voicePriority: "deep",
  });
});

it("resolves voice.reply on the local Host and retains account and low effort", async () => {
  const target = {
    harness: "claude",
    providerAccountId: "voice-account",
    model: "reply",
    modelSettings: { effort: "max", thinking: "true" },
  };
  mocks.resolve.mockResolvedValue({ ok: true, target });
  const picked = await voiceReplyModel(session);
  expect(picked).toEqual(target);
  expect(mocks.resolve).toHaveBeenCalledWith("local", { role: "voice.reply" });
  expect(voiceModelSettings(picked.modelSettings)).toEqual({ effort: "low" });
  expect(session.modelSettings).toEqual({ effort: "high" });
});
it.each(["notConfigured", "unsupported", "offline", "missingHost"])(
  "keeps focused identity on %s",
  async (condition) => {
    if (condition === "notConfigured")
      mocks.resolve.mockResolvedValue({ ok: false, reason: "notConfigured", skipped: [] });
    if (condition === "unsupported") mocks.request.mockResolvedValue({ capabilities: [] });
    if (condition === "offline") mocks.request.mockRejectedValue(new Error("offline"));
    if (condition === "missingHost") mocks.invoke.mockResolvedValue([]);
    expect(await voiceReplyModel(session)).toEqual({
      harness: "codex",
      providerAccountId: "session-account",
      model: "profile-model",
      modelSettings: { effort: "high" },
    });
  },
);
it("speaks with the model the composer shows before the first message", async () => {
  mocks.invoke.mockResolvedValue([]);
  const draft: Session = { ...session, id: "draft", harness: "opencode", model: "opencode:glm-5" };
  saveDraftTarget(draft.id, {
    harness: "opencode",
    model: "opencode:ollama/qwen3:8b",
    settings: { variant: "low" },
    mode: "auto",
  });
  expect(await voiceReplyModel(draft)).toMatchObject({
    harness: "opencode",
    model: "opencode:ollama/qwen3:8b",
    modelSettings: { variant: "low" },
  });
  const started = { ...draft, blocks: [{ id: "u", role: "user", text: "Hi" }] } as Session;
  expect(await voiceReplyModel(started)).toMatchObject({ model: "opencode:glm-5" });
});
it("never falls through to the focused model on noEligibleEntry", async () => {
  mocks.resolve.mockResolvedValue({
    ok: false,
    reason: "noEligibleEntry",
    skipped: [],
    nextResetAt: 9000,
  });
  await expect(voiceReplyModel(session)).rejects.toThrow("No eligible model");
});
