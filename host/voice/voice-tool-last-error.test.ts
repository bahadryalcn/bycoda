import { expect, it } from "vitest";
import {
  lastVoiceToolFailure,
  recordVoiceToolLog,
  recordVoiceToolOutcome,
  resetVoiceToolFailures,
} from "./voice-tool-last-error";

it("keeps the last failure code per tool and project, clears it on success and stays bounded", () => {
  resetVoiceToolFailures();
  recordVoiceToolOutcome("conversation", "a", "p1", "X");
  expect(lastVoiceToolFailure("conversation", "a", "p1")).toBe("X");
  expect(lastVoiceToolFailure("conversation", "a", "p2")).toBeUndefined();
  expect(lastVoiceToolFailure("conversation", "a")).toBeUndefined();
  recordVoiceToolOutcome("conversation", "a", "p1", undefined);
  expect(lastVoiceToolFailure("conversation", "a", "p1")).toBeUndefined();
  for (let index = 0; index < 250; index++)
    recordVoiceToolOutcome("conversation", `t${index}`, null, "E");
  expect(lastVoiceToolFailure("conversation", "t0")).toBeUndefined();
  expect(lastVoiceToolFailure("conversation", "t249")).toBe("E");
});

it("records a finished voice tool log the way the Host http path does", () => {
  resetVoiceToolFailures();
  const log = { family: "conversation", action: "tasks.get", projectId: "p1", outcome: "error" };
  recordVoiceToolLog(log, { code: "VOICE_TOOL_INVALID_PARAMS", error: "VoiceToolError" }, false);
  expect(lastVoiceToolFailure("conversation", "tasks.get", "p1")).toBe("VOICE_TOOL_INVALID_PARAMS");
  recordVoiceToolLog({ ...log, outcome: "error" }, { error: "TypeError" }, true);
  expect(lastVoiceToolFailure("conversation", "tasks.get", "p1")).toBe("VOICE_TOOL_INVALID_PARAMS");
  recordVoiceToolLog({ ...log, outcome: "response" }, undefined, false);
  expect(lastVoiceToolFailure("conversation", "tasks.get", "p1")).toBeUndefined();
  recordVoiceToolLog({ ...log, action: null }, undefined, false);
});
