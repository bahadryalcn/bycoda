import { expect, it } from "vitest";
import { voiceErrorReason, voiceFailureReply } from "./voiceAssistantNotices";

const advice = "The operation outcome is unknown; refresh state before retrying.";

it("never shows or says a connection code or its advice", () => {
  expect(
    voiceErrorReason(`RPC_WS_REMOTE: The previous reply has an uncertain outcome. ${advice}`),
  ).toBe("The previous reply has an uncertain outcome");
  expect(voiceErrorReason(new Error("Host rejected request: [RPC_TIMEOUT] Too slow."))).toBe(
    "Too slow",
  );
  const unnamed = `RPC_WS_REMOTE: The Host operation could not be confirmed. Refresh its state before retrying. ${advice}`;
  for (const language of ["en", "tr"])
    expect(voiceFailureReply(unnamed, language)).not.toMatch(/RPC|Host|refresh|outcome/i);
  // The reply is worded from the reason another part already read.
  expect(voiceFailureReply(voiceErrorReason(unnamed), "tr")).toBe(voiceFailureReply(unnamed, "tr"));
  const server = "Unexpected server error. Check server logs for details.";
  const held = `RPC_WS_REMOTE: The previous reply has an uncertain outcome. Read History before sending another request. ${advice}`;
  for (const language of ["en", "tr"])
    expect(voiceFailureReply(held, language)).toBe(voiceFailureReply(unnamed, language));
  const untrusted =
    "RPC_WS_REMOTE: Host rejected request: NATIVE_ADMISSION_UNENROLLED: this desktop installation is not enrolled on this Host.";
  for (const language of ["en", "tr"])
    expect(voiceFailureReply(untrusted, language)).not.toMatch(/NATIVE|enroll|RPC/);
  for (const language of ["en", "tr"])
    expect(voiceFailureReply(server, language)).not.toMatch(/server|logs/i);
  // After a Host restart the app is still allowed; it only has to confirm again.
  const unconfirmed = "Host rejected request: [RPC_WS_RETRYABLE] NATIVE_VISIBILITY_UNQUALIFIED: no";
  for (const language of ["en", "tr"]) {
    expect(voiceFailureReply(unconfirmed, language)).not.toMatch(/NATIVE|RPC|Host/);
    expect(voiceFailureReply(unconfirmed, language)).not.toBe(
      voiceFailureReply(untrusted, language),
    );
  }
});
