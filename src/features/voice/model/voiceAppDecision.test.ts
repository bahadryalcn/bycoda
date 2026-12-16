import { expect, it, vi } from "vitest";
import { chooseVoiceApp } from "./voiceAppDecision";

const apps = ["chrome.exe", "winword.exe", "Code.exe"];
function answer(value: string | boolean, confidence = 0.9) {
  return vi.fn(async () => ({ answers: { match: { value, confidence } } }));
}

it("sends only an app label and approved options to one bounded local source", async () => {
  const decide = answer("b");
  expect(await chooseVoiceApp("Microsoft Word", apps, decide)).toBe("winword.exe");
  expect(decide).toHaveBeenCalledWith({
    taskType: "generic",
    personalData: true,
    firstLocalOnly: true,
    timeoutMs: 200,
    state: { app: "Microsoft Word" },
    questions: {
      match: {
        type: "choice",
        instructions: expect.any(String),
        criteria: { a: apps[0], b: apps[1], c: apps[2], none: "No unique match" },
      },
    },
  });
});

it("requires an explicit positive decision for a single approved app", async () => {
  const decide = answer(true);
  const allowed = ["Code.exe"];
  expect(await chooseVoiceApp("Visual Studio Code", allowed, decide)).toBe("Code.exe");
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({
      state: { app: "Visual Studio Code", executable: "Code.exe" },
      questions: { match: expect.objectContaining({ type: "noul" }) },
    }),
  );
  for (const value of [false, "true", "a"])
    expect(await chooseVoiceApp("Visual Studio Code", allowed, answer(value))).toBeUndefined();
});

it("rejects ungrounded, ambiguous, missing and uncertain answers", async () => {
  expect(await chooseVoiceApp("XCode", apps, answer("c"))).toBeUndefined();
  expect(await chooseVoiceApp("Google Chrome", apps, answer("b"))).toBeUndefined();
  expect(await chooseVoiceApp("Google Chrome", apps, answer("a", 0.84))).toBeUndefined();
  expect(await chooseVoiceApp("Google Chrome", apps, answer("a", NaN))).toBeUndefined();
  expect(await chooseVoiceApp("Google Chrome", apps, answer("none"))).toBeUndefined();
  expect(await chooseVoiceApp("Google Chrome", apps, answer("toString"))).toBeUndefined();
  expect(
    await chooseVoiceApp("Google Chrome", [...apps, "chrome-beta.exe"], answer("a")),
  ).toBeUndefined();
  const skip = answer("a");
  await chooseVoiceApp("ChromeAlt.exe", apps, skip);
  await chooseVoiceApp("Chrome", [], skip);
  expect(skip).not.toHaveBeenCalled();
});

it("ignores unsupported hosts and late results", async () => {
  await expect(
    chooseVoiceApp("Google Chrome", apps, async () => {
      throw Error("offline");
    }),
  ).resolves.toBeUndefined();
  vi.useFakeTimers();
  try {
    const choice = chooseVoiceApp("Google Chrome", apps, () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(225);
    expect(await choice).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
