// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { acceptedVoiceLanguage, VoiceSpokenLanguageWrites } from "./voiceSpokenLanguage";
import type { AssistantRequest } from "../host-contracts/assistant";
afterEach(() => localStorage.clear());
it("uses only ASR metadata and ignores missing or unsupported language codes", () => {
  expect(acceptedVoiceLanguage("tr")).toBe("tr-TR");
  expect(acceptedVoiceLanguage("English")).toBe("en-US");
  expect(acceptedVoiceLanguage("de_DE")).toBe("de-DE");
  for (const value of [undefined, "", "auto", "it-IT", "Bonjour", "Sözümü kesme lütfen"])
    expect(acceptedVoiceLanguage(value)).toBeUndefined();
});
it("keeps the original language/id/accepted timestamp when a metadata save is retried after reload", async () => {
  const request = vi.fn(async (_input: AssistantRequest) => ({ ok: true }));
  request.mockRejectedValueOnce(new Error("Lost acknowledgement"));
  const first = new VoiceSpokenLanguageWrites(request);
  await expect(first.record("tr", 1234)).rejects.toThrow();
  const payload = request.mock.calls[0][0];
  expect(payload).toMatchObject({
    op: "voice.language.record",
    language: "tr-TR",
    observedAt: 1234,
  });
  expect(JSON.stringify(payload)).not.toContain("Sözümü");
  await new VoiceSpokenLanguageWrites(request).retry();
  expect(request.mock.calls[1][0]).toEqual(payload);
});
