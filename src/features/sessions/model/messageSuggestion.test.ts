import { beforeEach, expect, it, vi } from "vitest";
import { generateMessageSuggestion } from "./messageSuggestion";
import { cleanSuggestion, suggestionPrompt } from "./messageSuggestionText";
import type { Block } from "./session";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), run: vi.fn(), automatic: vi.fn() }));
vi.mock("../../model-routing/public/helpers", () => ({ resolveHelperModel: mocks.resolve }));
vi.mock("../../../integrations/harness", () => ({
  runHarnessTextPrompt: mocks.run,
  canRunHarnessTextPrompt: () => true,
}));
vi.mock("./titlePreferences", () => ({ defaultTitleChoice: mocks.automatic }));
vi.mock("./models", () => ({ isModelEnabled: () => true, modelBelongsToHarness: () => true }));

const blocks: Block[] = [
  { id: "previous", role: "user", text: "old conversation" },
  { id: "user", role: "user", text: "Testleri çalıştır" },
  { id: "reason", role: "reasoning", text: "hidden reasoning" },
  { id: "tool", role: "tool", text: "tool output" },
  { id: "answer", role: "assistant", text: "Bir test başarısız." },
];
const target = {
  harness: "codex",
  model: "quick",
  modelSettings: { effort: "low" },
  providerAccountId: "chosen",
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolve.mockResolvedValue(target);
  mocks.run.mockResolvedValue("“Hatayı düzeltir misin?”");
});

it("uses the helper account and only the last visible exchange in an isolated request", async () => {
  const signal = new AbortController().signal;
  expect(await generateMessageSuggestion(blocks, "claude", signal)).toBe("Hatayı düzeltir misin?");
  expect(mocks.resolve).toHaveBeenCalledWith("text.promptSuggestion", expect.anything());
  expect(mocks.run).toHaveBeenCalledWith(
    expect.objectContaining({ ...target, ephemeral: true, cwd: "~", signal }),
  );
  expect(mocks.automatic).not.toHaveBeenCalled();
  const prompt = mocks.run.mock.calls[0][0].prompt;
  expect(prompt).toContain("Testleri çalıştır");
  expect(prompt).toContain("Bir test başarısız.");
  expect(prompt).not.toMatch(/old conversation|hidden reasoning|tool output/);
});
it("does not start a provider after cancellation or unavailable routing", async () => {
  const controller = new AbortController();
  mocks.resolve.mockResolvedValueOnce(undefined);
  await generateMessageSuggestion(blocks, "claude", controller.signal);
  const next = generateMessageSuggestion(blocks, "claude", controller.signal);
  controller.abort();
  await next;
  expect(mocks.run).not.toHaveBeenCalled();
});
it("ignores unfinished or unsolicited turns and rejects commands and multiline output", () => {
  expect(suggestionPrompt([...blocks, { id: "u", role: "user", text: "new" }])).toBeUndefined();
  expect(
    suggestionPrompt([...blocks, { id: "a", role: "assistant", text: "partial", streaming: true }]),
  ).toBeUndefined();
  for (const raw of ["NONE", "/run test", "@agent", "1\n2", "x".repeat(141)])
    expect(cleanSuggestion(raw)).toBeUndefined();
});

it("uses only the visible reply when the request is on an older page", () => {
  const prompt = suggestionPrompt(blocks.slice(2));
  expect(prompt).toContain("Bir test başarısız.");
  expect(prompt).not.toMatch(/hidden reasoning|tool output|Testleri çalıştır/);
  expect(suggestionPrompt(blocks.slice(2, 4))).toBeUndefined();
});
it("tries the default lightweight helper when the session has no lightweight model", async () => {
  mocks.resolve.mockImplementation((_role, options) => options.automatic());
  mocks.automatic.mockReturnValueOnce(undefined).mockReturnValueOnce(target);
  await generateMessageSuggestion(blocks, "antigravity", new AbortController().signal);
  expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining(target));
});
