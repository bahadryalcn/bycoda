import { expect, it } from "vitest";
import {
  VoiceToolError,
  voiceToolFailure,
  voiceToolErrorDetails,
  voiceToolWireFailure,
  voiceToolResult,
} from "./voice-tool-error";
import { lastVoiceToolFailure, recordVoiceToolLog } from "./voice-tool-last-error";
import { serviceFailureCode } from "./diagnosis/failures";
import { readdirSync, readFileSync } from "node:fs";
import { personalAccountFailureSchema } from "../../src/shared/model/host-contracts/personal-accounts";
import { ConnectionFailure } from "../personal/errors";

const timeout = (preEffect: boolean) =>
  new VoiceToolError("DESKTOP_RELAY_TIMEOUT", "Desktop relay timed out.", preEffect);

it("only calls a refusal definitive for a read or proved non-delivery", () => {
  const failure = {
    code: "DESKTOP_RELAY_TIMEOUT",
    error: "Desktop relay timed out.",
    effect: "none",
    next: "retry_now",
  };
  expect(voiceToolFailure(timeout(true), false)).toMatchObject(failure);
  expect(voiceToolFailure(timeout(false), true)).toMatchObject(failure);
  expect(voiceToolFailure(timeout(false), false)).toBeUndefined();
  expect(voiceToolFailure(new Error("other"), true)?.code).toBe("VOICE_TOOL_FAILED");
});

it("retains a legacy recovery sentence and request ID, never retries uncertain writes", () => {
  const recovery = "Request file-1 is unconfirmed. Read its status before retrying.";
  expect(
    voiceToolErrorDetails(new Error("Host rejected request: [DESKTOP_RELAY_TIMEOUT] " + recovery)),
  ).toMatchObject({ code: "DESKTOP_RELAY_TIMEOUT", error: recovery, next: "check_status" });
  const error = Object.assign(timeout(false), { requestId: "file-1" });
  expect(voiceToolWireFailure(error, false, "mail.send")).toMatchObject({
    code: "DESKTOP_RELAY_TIMEOUT",
    effect: "unknown",
    delivery: "unknown",
    requestId: "file-1",
  });
});

it.each([
  ["ENOENT: stat '/Users/me/agent-desktop'", "DESKTOP_HELPER_MISSING"],
  ["The prepared helper is missing or its verification changed.", "DESKTOP_HELPER_CHANGED"],
  ["The desktop helper's checksum changed.", "DESKTOP_HELPER_CHECKSUM"],
  ["Desktop control is stopped or disabled.", "DESKTOP_INACTIVE"],
  ["Computer use is off", "DESKTOP_DISABLED"],
  ["Desktop control was stopped.", "DESKTOP_STOPPED"],
  ["Accessibility permission denied", "ACCESSIBILITY_DENIED"],
  ["Screen Recording access is denied", "SCREEN_RECORDING_DENIED"],
  ["Desktop presence is locked or unknown", "PRESENCE_UNKNOWN"],
  ["Desktop presence is locked.", "SCREEN_LOCKED"],
  ["The owner has not approved this app for computer use.", "APP_NOT_APPROVED"],
  ["The selected desktop window is unavailable or changed.", "WINDOW_GONE"],
  ["Host is busy", "HOST_BUSY"],
  ["Host timed out", "HOST_RPC_DEADLINE"],
  ["Connection lost", "CONNECTION_LOST"],
  ["Provider sign-in expired", "PROVIDER_SIGN_IN_EXPIRED"],
  ["Quota exceeded", "NO_QUOTA"],
  ["Choose an explicit project for this voice tool.", "PROJECT_REQUIRED"],
  ["Unknown voice tool", "VOICE_TOOL_UNKNOWN"],
  ["Invalid input", "VOICE_TOOL_INVALID_PARAMS"],
  ["EACCES: open /private/Accessibility denied", "FILE_UNAVAILABLE"],
  ["ENOENT: open /tmp/screen recording denied", "FILE_MISSING"],
  ["Room Inbox account source could not be verified.", "SOURCE_ACCOUNT_CHANGED"],
  ["Room Inbox authority changed.", "AUTHORITY_REVOKED"],
  ["Original Inbox source identity changed.", "TARGET_CHANGED"],
  [
    "The target project is not in the desktop's visible project list (removed, archived, in a locked group, or the desktop is offline).",
    "PROJECT_NOT_VISIBLE",
  ],
  [
    "Account-scoped voice disclosure is unavailable until the active voice generation can be revoked.",
    "ACCOUNT_DATA_NOT_BY_VOICE",
  ],
  ["Error", "VOICE_TOOL_FAILED"],
])("classifies %s without speaking paths or secrets", (text, code) => {
  const result = voiceToolErrorDetails(new Error(text + " Bearer secret-value C:\\private"), true);
  expect(result).toMatchObject({ code, effect: "none" });
  expect(JSON.stringify(result)).not.toMatch(/private|Users|secret-value/);
});

it("classifies a desktop stat failure before IPC, does not treat arbitrary file reads as helper errors", () => {
  const error = Object.assign(new Error("ENOENT: stat '/private/path'"), { code: "ENOENT" });
  expect(voiceToolWireFailure(error, true, "desktop.windows.list")).toMatchObject({
    error: expect.stringContaining("[voice:DESKTOP_HELPER_MISSING:none]"),
    next: "repair_available",
  });
  expect(voiceToolErrorDetails(error, true, "files.read").code).toBe("FILE_MISSING");
});

it.each(["APP_NOT_FOUND", "app_not_found"])("explains an unresolved launch (%s)", (errorCode) => {
  const operation = {
    ok: false,
    errorCode,
    delivery: "not_delivered",
    errorMessage: "No installed app is named private.",
  };
  const result = voiceToolResult({ operation }, "desktop.launch");
  expect(result).toMatchObject({
    failure: {
      code: "APP_NOT_FOUND",
      effect: "none",
      error: expect.stringMatching(/no installed app/i),
      fix: expect.stringContaining("desktop.apps.list"),
    },
  });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(
    voiceToolResult({ operation: { ...operation, delivery: "unknown" } }, "desktop.launch"),
  ).toMatchObject({ failure: { effect: "unknown", next: "check_status" } });
});

it("redacts failed desktop receipts and keeps partial delivery uncertain", () => {
  const operation = {
    ok: false,
    delivery: "delivered_unverified",
    errorCode: "window_not_found",
    errorMessage: "/private/token",
  };
  const result = voiceToolResult({ operation }, "desktop.act");
  expect(result).toMatchObject({
    failure: { code: "WINDOW_GONE", effect: "unknown", next: "check_status" },
  });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(
    voiceToolResult({ operation: { ...operation, delivery: "not_delivered" } }, "desktop.act"),
  ).toMatchObject({ failure: { effect: "none", next: "retry_now" } });
});

it("self-check records stable failure codes instead of Error and clears them only on success", () => {
  const log = { action: "mail.read", outcome: "error" };
  const read = () => lastVoiceToolFailure("conversation", log.action);
  recordVoiceToolLog(log, { error: "Error" }, false);
  expect(read()).toBe("VOICE_TOOL_FAILED");
  recordVoiceToolLog(log, undefined, true);
  expect(read()).toBe("CONNECTION_LOST");
  recordVoiceToolLog({ ...log, outcome: "completed" }, undefined, false);
  expect(read()).toBeUndefined();
});

const refusal = (code: string, message: string, preEffect = true) =>
  Object.assign(new Error(message), { code, preEffect });

it.each([
  ["mail.send", "declined", "INTENT_REFUSED"],
  ["home.control", "approval_denied", "INTENT_REFUSED"],
  ["mail.list", "account_missing", "ACCOUNT_MISSING"],
  ["home.control", "not_configured", "ACCOUNT_MISSING"],
  ["web.search", "not_signed_in", "ACCOUNT_MISSING"],
  ["calendar.events", "sign_in_needed", "PROVIDER_SIGN_IN_EXPIRED"],
  ["home.control", "unauthorized", "PROVIDER_SIGN_IN_EXPIRED"],
  ["mail.send", "access_expired", "AUTHORITY_REVOKED"],
  ["mail.send", "invalid_arguments", "VOICE_TOOL_INVALID_PARAMS"],
  ["mail.send", "request_id_conflict", "REQUEST_ID_CONFLICT"],
  ["mail.send", "review_too_large", "REVIEW_TOO_LARGE"],
  ["home.control", "approval_unavailable", "APPROVAL_UNAVAILABLE"],
  ["calendar.update", "conflict", "TARGET_CHANGED"],
  ["home.control", "state_changed", "TARGET_CHANGED"],
  ["home.control", "connection_changed", "TARGET_CHANGED"],
  ["home.control", "receipts_damaged", "HOME_CONNECTION_DAMAGED"],
  ["home.devices", "settings_damaged", "HOME_CONNECTION_DAMAGED"],
  ["home.devices", "credentials_unavailable", "HOME_TOKEN_UNREADABLE"],
  ["home.devices", "not_found", "HOME_ADDRESS_WRONG"],
  ["home.devices", "redirect_rejected", "HOME_ADDRESS_WRONG"],
  ["calendar.update", "read_only", "TARGET_READ_ONLY"],
  ["mail.list", "busy", "SERVICE_BUSY"],
  ["home.devices", "offline", "SERVICE_UNAVAILABLE"],
  ["home.devices", "timeout", "SERVICE_TIMEOUT"],
  ["mail.read", "unreadable", "CONTENT_UNREADABLE"],
  ["web.read", "page_not_found", "PAGE_NOT_FOUND"],
  ["web.read", "page_unavailable", "SERVICE_UNAVAILABLE"],
  ["web.read", "access_refused", "PAGE_ACCESS_REFUSED"],
  ["web.read", "blocked_address", "PAGE_ADDRESS_BLOCKED"],
  ["web.read", "too_large", "CONTENT_TOO_LARGE"],
  ["home.control", "aborted", "REQUEST_CANCELLED"],
  ["mail.send", "refused", "REQUEST_REJECTED"],
])("names the cause of a %s failure with code %s", (action, code, expected) => {
  const details = voiceToolErrorDetails(refusal(code, "secret-value C:\\private"), false, action);
  expect(details).toMatchObject({ code: expected, effect: "none" });
  expect(details.next).not.toBe("check_status");
  expect(JSON.stringify(details)).not.toMatch(/private|secret-value/);
});

it.each([
  ["sign_in_expired", "PROVIDER_SIGN_IN_EXPIRED"],
  ["wrong_credentials", "CREDENTIALS_REJECTED"],
  ["consent_missing", "ACCESS_NOT_GRANTED"],
  ["admin_consent_required", "ADMIN_APPROVAL_NEEDED"],
  ["discovery_failed", "CALENDAR_NOT_FOUND"],
  ["unavailable", "SERVICE_UNAVAILABLE"],
] as const)(
  "names %s of a mail or calendar account, not only a needed sign-in",
  (code, expected) => {
    const error = new ConnectionFailure({ stage: "calendar", code });
    expect(voiceToolErrorDetails(error, false, "calendar.events")).toMatchObject({
      code: expected,
      effect: "none",
    });
  },
);

it("maps every code of the smart home and the mail and calendar packages", () => {
  const sources = (folder: string) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => readFileSync(`${folder}/${file}`, "utf8"));
  const union = (text: string, name: string) =>
    [...(new RegExp(`type ${name} =([^;]*);`).exec(text)?.[1] ?? "").matchAll(/"(\w+)"/g)].map(
      (match) => match[1]!,
    );
  const home = sources("host/smart-home").join("\n");
  const personal = sources("host/personal").join("\n");
  const thrown = [...home.matchAll(/new SmartHomeToolError\(\s*([^\s,]+)/g)].map(
    (match) => match[1]!,
  );
  // A code that is not a literal could not be checked here. tool-error.ts passes on known ones.
  expect(thrown.filter((code) => !code.startsWith('"'))).toEqual(["code"]);
  const homeCodes = [
    ...thrown.filter((code) => code !== "code").map((code) => code.slice(1, -1)),
    ...union(home, "SmartHomeClientErrorCode"),
    "smart_home_failed",
  ];
  const personalCodes = [
    ...union(personal, "PersonalErrorCode"),
    ...personalAccountFailureSchema.shape.code.options,
    ...[...personal.matchAll(/new GrantError\("(\w+)"\)/g)].map((match) => match[1]!),
  ];
  expect(homeCodes).toEqual(expect.arrayContaining(["receipts_damaged", "redirect_rejected"]));
  expect(personalCodes).toEqual(
    expect.arrayContaining(["declined", "admin_consent_required", "different_account"]),
  );
  expect(homeCodes.filter((code) => !serviceFailureCode(code, "home.control"))).toEqual([]);
  expect(personalCodes.filter((code) => !serviceFailureCode(code, "mail.send"))).toEqual([]);
});

it("keeps a dispatched service failure uncertain whatever its code says", () => {
  for (const error of [
    refusal("declined", "x", false),
    Object.assign(new Error("x"), { code: "offline" }),
  ])
    expect(voiceToolErrorDetails(error, false, "home.control")).toMatchObject({
      effect: "unknown",
      next: "check_status",
    });
});

it("does not read a service code into another tool's error", () => {
  const error = Object.assign(new Error("Connection lost"), { code: "conflict" });
  expect(voiceToolErrorDetails(error, true, "git.status").code).toBe("CONNECTION_LOST");
});

it("reads invalid input as invalid input, not as an unknown failure", () => {
  const error = Object.assign(new Error('[{"code":"invalid_type"}]'), { name: "ZodError" });
  expect(voiceToolErrorDetails(error, true, "home.state").code).toBe("VOICE_TOOL_INVALID_PARAMS");
});
