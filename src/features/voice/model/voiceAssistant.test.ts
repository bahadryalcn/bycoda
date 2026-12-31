import { expect, it } from "vitest";
import { parseVoiceAssistantDecision } from "./voiceAssistant";

it("accepts exact JSON decisions and rejects executable or extra output", () => {
  expect(parseVoiceAssistantDecision('{"type":"reply","text":" Hazır. "}')).toEqual({
    type: "reply",
    text: "Hazır.",
  });
  for (const output of [
    '```json\n{"type":"reply","text":"yes"}\n```',
    '{"type":"tool","name":"shell.run","args":{}}',
    '{"type":"tool","name":"app_context","args":{},"approve":true}',
    '{"type":"tool","name":"app_context","args":[]}',
    '{"type":"reply","text":""}',
  ])
    expect(() => parseVoiceAssistantDecision(output)).toThrow();
});

it("requires the talker's explicit silence tool", () => {
  expect(parseVoiceAssistantDecision('{"type":"tool","name":"stay_silent","args":{}}')).toEqual({
    type: "tool",
    name: "stay_silent",
    args: {},
  });
  expect(() => parseVoiceAssistantDecision('{"type":"no_reply"}')).toThrow();
});
