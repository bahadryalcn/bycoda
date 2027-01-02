import { describe, expect, it, vi } from "vitest";
import { VoiceToolError, voiceToolErrorDetails } from "../voice/voice-tool-error";
import {
  ConversationDesktopControlTools,
  desktopConversationPrincipal,
  type ConversationDesktopControlPorts,
} from "./conversation-desktop-control-tools";
import { conversationToolCatalog, validateConversationTool } from "./conversation-tools";
import { createManagedToolCatalog } from "./tool-management";
import type {
  RuntimeLogPrincipal,
  RuntimeLogSubjectPrincipal,
} from "../execution/runtime-log-tools";
import type {
  DesktopControlResponse,
  DesktopPermissionMode,
} from "../../src/shared/model/host-contracts/desktop-control";
import { voiceThreadToolAllowed } from "../../src/shared/model/voiceToolScope";

const session: RuntimeLogPrincipal = {
  kind: "session",
  sessionId: "real-session",
  projectId: "project",
  provider: "codex",
  assistantThreadId: "thread",
};
const thread: RuntimeLogSubjectPrincipal = {
  kind: "assistant-thread",
  threadId: "thread",
  projectId: "project",
  provider: "assistant",
};
const act = {
  requestId: "operation-one",
  snapshotId: "snapshot-one",
  ref: "@snapshot-one:1",
  action: "set-value",
  text: "Owner exact text",
};
function fixture() {
  let now = 0;
  let mode: DesktopPermissionMode = "ask";
  const permission = vi.fn(async () => ({ mode }));
  // The Host's approved apps; full access covers every app there.
  const apps = new Set(["Editor", "Notepad"]);
  const appAllowed = vi.fn(async (app: string) => mode === "full" || apps.has(app));
  const allowApp = vi.fn(async (app: string) => void apps.add(app));
  const refusal = vi.fn(async (): Promise<VoiceToolError | undefined> => undefined);
  const presence = vi
    .fn<ConversationDesktopControlPorts["presence"]>()
    .mockResolvedValue({ supported: true, locked: false, ownerPresent: true });
  const approved = vi.fn<NonNullable<ConversationDesktopControlPorts["approveOperation"]>>(
    async (input) => ({ approved: true, operationHash: input.operationHash }),
  );
  const request = vi.fn<ConversationDesktopControlPorts["desktop"]["request"]>(
    async (input, _principal, authorized) => {
      if (authorized && !(await authorized()))
        throw new Error("Captured authority denied inside queue.");
      const value = input as { op: string };
      if (value.op === "snapshot")
        return {
          snapshot: {
            snapshotId: "snapshot-one",
            app: "Editor",
            windowId: "window-one",
            complete: true,
            treeJson: '{"ref_id":"@snapshot-one:1"}',
          },
        };
      if (value.op === "status")
        return {
          configuration: {
            enabled: true,
            binaryPath: "private/path",
            binarySha256: "secret-hash",
            allowedApps: ["Editor"],
            allowPhysicalInput: false,
            permissionMode: "ask",
            allowAllApps: false,
            driver: "agent-desktop",
            version: 1,
          },
          status: {
            enabled: true,
            installed: true,
            verified: true,
            stopped: false,
            active: false,
            upstreamRef: "pinned",
            protocol: "2.5",
            message: "Private helper path from filesystem error: private/path",
          },
        };
      return {
        operation: {
          requestId: act.requestId,
          state: "settled",
          ok: true,
          delivery: "delivered_unverified",
          retry: "unsafe",
        },
      } satisfies DesktopControlResponse;
    },
  );
  const actReceipt = vi.fn<ConversationDesktopControlPorts["desktop"]["actReceipt"]>(
    async () => undefined,
  );
  const tools = new ConversationDesktopControlTools({
    environmentId: "host",
    desktop: { request, actReceipt, permission, refusal, appAllowed, allowApp },
    presence,
    approveOperation: approved,
    now: () => now,
    // The shortcut denylist differs per system; these cases name Windows chords.
    platform: "win32",
  });
  const call = (
    action: string,
    input: unknown,
    principal = session as RuntimeLogSubjectPrincipal,
    authorized = async () => true,
  ) => tools.call(action, input, principal, "G:/project", authorized);
  const observe = (principal = session as RuntimeLogSubjectPrincipal) =>
    call("desktop.snapshot", { app: "Editor" }, principal);
  return {
    tools,
    call,
    observe,
    request,
    actReceipt,
    presence,
    approved,
    permission,
    refusal,
    allowApp,
    setMode(value: DesktopPermissionMode) {
      mode = value;
    },
    setNow(value: number) {
      now = value;
    },
  };
}

it("names computer use being off before it asks the owner to approve anything", async () => {
  const f = fixture();
  f.refusal.mockResolvedValue(new VoiceToolError("DESKTOP_DISABLED", "Computer use is off.", true));
  for (const app of ["Editor", "Calculator"])
    await expect(f.call("desktop.launch", { requestId: "launch", app })).rejects.toMatchObject({
      code: "DESKTOP_DISABLED",
    });
  expect(f.approved).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
});

function invalidInput(action: string, input: unknown) {
  try {
    validateConversationTool(action, input);
  } catch (error) {
    return voiceToolErrorDetails(error);
  }
  throw new Error("Expected tool validation to fail.");
}

describe("desktop conversation tool authority", () => {
  it("distinguishes owner refusal and admission failures from lost acknowledgement", async () => {
    const f = fixture();
    const press = () =>
      f
        .call("desktop.pointer", {
          target: "screen",
          action: "press",
          keys: "enter",
          requestId: "press",
        })
        .catch((error) => voiceToolErrorDetails(error));
    f.approved.mockResolvedValueOnce({ approved: false });
    expect(await press()).toMatchObject({ code: "INTENT_REFUSED", effect: "none" });
    f.approved.mockRejectedValueOnce(new Error("private dialog detail"));
    expect(await press()).toMatchObject({ code: "APPROVAL_UNAVAILABLE", effect: "none" });
    f.permission.mockRejectedValueOnce(new Error("private settings detail"));
    expect(await press()).toMatchObject({ effect: "none" });
    f.presence.mockRejectedValueOnce(new Error("private presence detail"));
    expect(await press()).toMatchObject({ code: "PRESENCE_UNKNOWN", effect: "none" });
    expect(f.request).not.toHaveBeenCalled();
    f.request.mockRejectedValueOnce(new Error("private delivery detail"));
    expect(await press()).toMatchObject({ effect: "unknown" });
  });

  it("gives the operator concrete validation hints without input values or provider text", async () => {
    const f = fixture();
    const failure = (input: unknown) =>
      f.call("desktop.ocr", input).catch((error) => voiceToolErrorDetails(error));
    expect(await failure({ scope: "window" })).toMatchObject({
      code: "VOICE_TOOL_INVALID_PARAMS",
      effect: "none",
      error: expect.stringContaining("windowId"),
    });
    const schema = await failure({ monitor: "private-value" });
    expect(schema).toMatchObject({
      code: "VOICE_TOOL_INVALID_PARAMS",
      effect: "none",
      error: expect.stringMatching(/monitor.*number/i),
    });
    expect(JSON.stringify(schema)).not.toContain("private-value");
    expect(f.request).not.toHaveBeenCalled();
    for (const input of [{ monitor: 90 }, { privateField: "private-value" }]) {
      const result = invalidInput("desktop.ocr", input);
      expect(result).toMatchObject({
        code: "VOICE_TOOL_INVALID_PARAMS",
        effect: "none",
        error: expect.stringContaining("monitor"),
      });
      expect(JSON.stringify(result)).not.toContain("private");
    }
    const forged = {
      code: "VOICE_TOOL_INVALID_PARAMS",
      preEffect: true,
      message: "Invalid numeric field private-value.",
      name: "ZodError",
      issues: [{ path: ["private-value"] }],
    };
    expect(JSON.stringify(voiceToolErrorDetails(forged))).not.toContain("private-value");
  });

  it("keeps dynamic map keys out of validation hints even when local diagnostics name them", () => {
    const error = invalidInput("secrets.run", {
      command: "echo",
      env: { PRIVATE_FIELD: "private value" },
    });
    expect(error).toMatchObject({
      code: "VOICE_TOOL_INVALID_PARAMS",
      error: expect.stringContaining("secrets.run.env[entry]"),
    });
    expect(JSON.stringify(error)).not.toMatch(/private/i);
  });

  it("retires the acted-on snapshot and trusts the host's fresh one", async () => {
    const f = fixture();
    await f.observe();
    f.request.mockImplementationOnce(async () => ({
      operation: {
        requestId: act.requestId,
        state: "settled",
        ok: true,
        delivery: "delivered_unverified",
        retry: "unsafe",
      },
      refsExpired: true,
      next: {
        snapshotId: "snapshot-two",
        app: "Editor",
        windowId: "window-one",
        complete: true,
        treeJson: '{"ref_id":"@snapshot-two:1"}',
      },
    }));
    const response = await f.call("desktop.act", act);
    expect(response.refsExpired).toBe(true);
    const reconciled = { ...response.operation!, delivery: "delivered_verified" as const };
    f.actReceipt.mockResolvedValueOnce(reconciled);
    expect(await f.call("desktop.act", act)).toEqual({
      operation: reconciled,
      refsExpired: true,
    });
    expect(f.approved).toHaveBeenCalledOnce();
    await expect(f.call("desktop.act", { ...act, requestId: "again" })).rejects.toThrow(
      "fresh desktop snapshot",
    );
    await f.call("desktop.act", {
      ...act,
      requestId: "next-step",
      snapshotId: "snapshot-two",
      ref: "@snapshot-two:1",
    });
    expect(f.approved.mock.calls.at(-1)![0].operation).toMatchObject({
      snapshotId: "snapshot-two",
    });
  });
  it("launches with exact typed app approval without invented snapshot/window/ref identifiers", async () => {
    const f = fixture();
    await f.call("desktop.launch", { requestId: "launch-one", app: "Notepad" });
    expect(f.approved.mock.calls[0][0].operation).toEqual({
      kind: "launch",
      requestId: "launch-one",
      app: "Notepad",
    });
    expect(f.approved.mock.calls[0][0].operationHash).toBe(
      "f13425b74660e9303b9f74aa4957d4fdf0d73d52d781814f7994ad9f108259d4",
    );
    expect(f.request.mock.calls[0][0]).toEqual({
      op: "launch",
      requestId: "launch-one",
      app: "Notepad",
    });
    expect(await f.request.mock.calls[0][3]!()).toBe(false);
    expect(await f.request.mock.calls[0][4]!()).toBe(false);
    const managed = createManagedToolCatalog(
      "conversation",
      conversationToolCatalog().filter((tool) =>
        ["desktop.launch", "desktop.clipboard"].includes(tool.action),
      ),
    );
    expect(managed).toHaveLength(2);
    expect(
      managed.every(
        (tool) =>
          tool.supported &&
          tool.retry.mode === "same-request" &&
          tool.authorization.legacyScope === "write",
      ),
    ).toBe(true);
  });
  it("asks for each launch of an approved app only in ask mode, even when the owner is away", async () => {
    const f = fixture();
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    await f.call("desktop.launch", { requestId: "away", app: "Editor" }, thread);
    expect(f.approved).toHaveBeenCalledOnce();
    expect(f.request).toHaveBeenCalledOnce();
    const full = fixture();
    full.setMode("full");
    full.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    await full.call("desktop.launch", { requestId: "away", app: "Editor" }, thread);
    expect(full.approved).not.toHaveBeenCalled();
    expect(await full.request.mock.calls[0][2]!()).toBe(true);
  });
  it("asks once for a new app in ask mode, remembers it and continues", async () => {
    const f = fixture();
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    await f.call("desktop.windows.list", { app: "Chrome" }, thread);
    expect(f.approved).toHaveBeenCalledOnce();
    expect(f.approved.mock.calls[0][0]).toMatchObject({
      operation: { kind: "app", app: "Chrome" },
      operationHash: "8f81a60c784c9df5cffff8f4a63f5cb216ad79c2065cfcfe383b3fc95d9d1655",
      principal: thread,
    });
    expect(f.allowApp).toHaveBeenCalledExactlyOnceWith("Chrome");
    expect(f.request).toHaveBeenCalledOnce();
    await f.call("desktop.windows.list", { app: "Chrome" }, thread);
    expect(f.approved).toHaveBeenCalledOnce();
    expect(f.request).toHaveBeenCalledTimes(2);
  });
  it("reviews the first launch separately and shares app approval between parallel reads", async () => {
    const f = fixture();
    await f.call("desktop.launch", { requestId: "new", app: "Chrome" }, thread);
    expect(f.approved.mock.calls.map(([input]) => input.operation)).toEqual([
      { kind: "app", app: "Chrome" },
      { kind: "launch", requestId: "new", app: "Chrome" },
    ]);
    expect(await f.request.mock.calls[0][2]!()).toBe(true);
    const parallel = fixture();
    await Promise.all([
      parallel.call("desktop.windows.list", { app: "Mail" }, thread),
      parallel.call("desktop.windows.list", { app: "Mail" }, thread),
    ]);
    expect(parallel.approved).toHaveBeenCalledOnce();
    expect(parallel.request).toHaveBeenCalledTimes(2);
  });
  it("uses any app in full access without asking or remembering it", async () => {
    const f = fixture();
    f.setMode("full");
    await f.call("desktop.windows.list", { app: "Chrome" }, thread);
    expect(f.approved).not.toHaveBeenCalled();
    expect(f.allowApp).not.toHaveBeenCalled();
    expect(f.request).toHaveBeenCalledOnce();
  });
  it("never opens a dialog for an early voice step and refuses it outside full access", async () => {
    const steps = [
      ["desktop.launch", { requestId: "voice-early-1", app: "Editor" }],
      ["desktop.launch", { requestId: "voice-early-2", app: "Chrome" }],
      [
        "desktop.window",
        { requestId: "voice-early-3", app: "Editor", windowId: "w1", action: "focus" },
      ],
    ] as const;
    for (const [action, input] of steps) {
      const ask = fixture();
      await expect(ask.call(action, input, thread)).rejects.toMatchObject({
        code: "APP_NOT_APPROVED",
        preEffect: true,
      });
      expect(ask.approved).not.toHaveBeenCalled();
      expect(ask.request).not.toHaveBeenCalled();
      const full = fixture();
      full.setMode("full");
      await full.call(action, input, thread);
      expect(full.approved).not.toHaveBeenCalled();
      expect(full.request).toHaveBeenCalledOnce();
    }
  });
  it("refuses an early voice step when full access ends before its approval check", async () => {
    // Lowered after the first check: a new app at its access check, a known one at the gate.
    for (const app of ["Chrome", "Editor"]) {
      const f = fixture();
      f.permission.mockResolvedValueOnce({ mode: "full" });
      await expect(
        f.call("desktop.launch", { requestId: "voice-early-1", app }, thread),
      ).rejects.toMatchObject({ code: "APP_NOT_APPROVED" });
      expect(f.approved).not.toHaveBeenCalled();
      expect(f.request).not.toHaveBeenCalled();
    }
  });
  it("requires separate exact launch approval when joining a pending app approval", async () => {
    const f = fixture();
    await Promise.all([
      f.call("desktop.windows.list", { app: "Mail" }, thread),
      f.call("desktop.launch", { requestId: "launch-mail", app: "Mail" }, thread),
    ]);
    expect(f.approved.mock.calls.map(([input]) => input.operation)).toEqual([
      { kind: "app", app: "Mail" },
      { kind: "launch", requestId: "launch-mail", app: "Mail" },
    ]);
  });
  it("does not remember an app after the requesting authority is revoked", async () => {
    const f = fixture();
    let authorized = true;
    f.approved.mockImplementationOnce(async (input) => {
      authorized = false;
      return { approved: true, operationHash: input.operationHash };
    });
    await expect(
      f.call("desktop.windows.list", { app: "Mail" }, thread, async () => authorized),
    ).rejects.toThrow("authority was revoked");
    expect(f.allowApp).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });
  it("dispatches nothing for a new app the owner refused, a locked desktop or an option-like name", async () => {
    const denied = fixture();
    denied.approved.mockResolvedValue({ approved: false });
    await expect(denied.call("desktop.windows.list", { app: "Chrome" }, thread)).rejects.toThrow(
      "did not approve",
    );
    const locked = fixture();
    locked.presence.mockResolvedValue({ supported: true, locked: true, ownerPresent: false });
    await expect(
      locked.call("desktop.windows.list", { app: "Chrome" }, thread),
    ).rejects.toMatchObject({ code: "SCREEN_LOCKED", preEffect: true });
    const option = fixture();
    await expect(option.call("desktop.windows.list", { app: "-flag" }, thread)).rejects.toThrow(
      "plain",
    );
    for (const f of [denied, locked, option]) {
      expect(f.allowApp).not.toHaveBeenCalled();
      expect(f.request).not.toHaveBeenCalled();
    }
    expect(locked.approved).not.toHaveBeenCalled();
    expect(option.approved).not.toHaveBeenCalled();
  });
  it.each(["get", "set", "clear"])(
    "requires present owner and exact native review for thread clipboard %s",
    async (action) => {
      const input = { requestId: action, action, ...(action === "set" ? { text: "exact" } : {}) };
      for (const ownerPresent of [false, undefined]) {
        const f = fixture();
        f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent });
        await expect(f.call("desktop.clipboard", input)).rejects.toThrow("owner to be present");
        expect(f.approved).not.toHaveBeenCalled();
        expect(f.request).not.toHaveBeenCalled();
      }
      const f = fixture();
      await f.call("desktop.clipboard", input, thread);
      expect(f.approved).toHaveBeenCalledOnce();
      expect(f.approved.mock.calls[0][0].principal).toEqual(thread);
      expect(f.request).toHaveBeenCalledOnce();
      expect(await f.request.mock.calls[0][4]!()).toBe(true);
      const denied = fixture();
      denied.approved.mockResolvedValue({ approved: false });
      await expect(denied.call("desktop.clipboard", input, thread)).rejects.toThrow("not approved");
      expect(denied.request).not.toHaveBeenCalled();
    },
  );
  it("binds clipboard text/hash/global target and grants only internal sensitive authority for this request", async () => {
    const f = fixture();
    await f.call("desktop.clipboard", {
      requestId: "clipboard-one",
      action: "set",
      text: 'Ayşe: "tam metin"\nikinci satır',
    });
    expect(f.approved.mock.calls[0][0].operation).toEqual({
      kind: "clipboard",
      requestId: "clipboard-one",
      target: "global-clipboard",
      action: "set",
      text: 'Ayşe: "tam metin"\nikinci satır',
    });
    expect(f.approved.mock.calls[0][0].operationHash).toBe(
      "606539e22b382156f830663a0aedd7b3e08d7c078a6f472f392dbab940c7b423",
    );
    expect(await f.request.mock.calls[0][3]!()).toBe(false);
    expect(await f.request.mock.calls[0][4]!()).toBe(true);
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    expect(await f.request.mock.calls[0][4]!()).toBe(false);
    await expect(
      f.call("desktop.clipboard", { requestId: "next", action: "get" }),
    ).rejects.toThrow();
  });
  it("shows copied files and a whole pointer gesture in the approval", async () => {
    const f = fixture();
    await f.call("desktop.clipboard", {
      requestId: "files",
      action: "set-files",
      paths: [process.platform === "win32" ? "C:\\Work\\a.pdf" : "/Work/a.pdf"],
    });
    expect(f.approved.mock.calls[0][0].operation).toMatchObject({
      action: "set-files",
      paths: [expect.stringContaining("a.pdf")],
    });
    // The approval names the whole gesture; the app hashes the same field order.
    await f.call("desktop.pointer", {
      requestId: "draw",
      target: "screen",
      action: "drag",
      x: 0.1,
      y: 0.2,
      toX: 0.8,
      toY: 0.9,
      via: [{ x: 0.3, y: 0.4 }],
      button: "middle",
      holdMs: 600,
      modifiers: ["shift", "win"],
    });
    expect(JSON.stringify(f.approved.mock.calls[1][0].operation)).toBe(
      '{"kind":"pointer","requestId":"draw","target":"screen","action":"drag","x":"0.1000","y":"0.2000","toX":"0.8000","toY":"0.9000","modifiers":["shift","win"],"holdMs":600,"button":"middle","via":"0.3000,0.4000"}',
    );
    await expect(
      f.call("desktop.pointer", {
        requestId: "ignored",
        target: "screen",
        action: "type",
        text: "x",
        holdMs: 100,
      }),
    ).rejects.toThrow("holdMs");
    expect(f.approved).toHaveBeenCalledTimes(2);
  });
  it("never accepts model clipboard approval, alternate channels or a changed payload after real review", async () => {
    const f = fixture();
    for (const input of [
      { requestId: "get", action: "get", approved: true },
      { requestId: "get", action: "get", text: "extra" },
      { requestId: "set", action: "set" },
      { requestId: "file", action: "set", text: "x", file: "private" },
      { requestId: "launch", app: "Editor", args: ["unsafe"] },
    ])
      await expect(
        f.call("app" in input ? "desktop.launch" : "desktop.clipboard", input),
      ).rejects.toThrow();
    expect(f.approved).not.toHaveBeenCalled();
    const input = { requestId: "immutable", action: "set", text: "captured" };
    f.approved.mockImplementationOnce(async (approval) => {
      input.text = "mutated";
      return { approved: true, operationHash: approval.operationHash };
    });
    await f.call("desktop.clipboard", input);
    expect(f.request.mock.calls[0][0]).toMatchObject({ text: "captured" });
  });
  it("does not reuse denied/revoked clipboard approval across queued work", async () => {
    const f = fixture();
    f.approved.mockResolvedValueOnce({ approved: false });
    await expect(
      f.call("desktop.clipboard", { requestId: "denied", action: "get" }),
    ).rejects.toThrow("not approved");
    expect(f.request).not.toHaveBeenCalled();
    let active = true;
    f.approved.mockImplementationOnce(async (approval) => {
      active = false;
      return { approved: true, operationHash: approval.operationHash };
    });
    await expect(
      f.call(
        "desktop.clipboard",
        { requestId: "revoked", action: "get" },
        session,
        async () => active,
      ),
    ).rejects.toThrow("revoked");
    expect(f.request).not.toHaveBeenCalled();
  });
  it("routes named ref commands through the same exact native approval without model action overrides", async () => {
    const f = fixture();
    await f.observe();
    await f.call("desktop.setValue", {
      requestId: "named-value",
      snapshotId: act.snapshotId,
      ref: act.ref,
      text: "reviewed text",
    });
    expect(f.approved.mock.calls[0][0].operation).toMatchObject({
      action: "set-value",
      text: "reviewed text",
      snapshotId: act.snapshotId,
      ref: act.ref,
      headed: false,
    });
    expect(f.request.mock.calls[1][0]).toEqual({
      op: "act",
      action: "set-value",
      requestId: "named-value",
      snapshotId: act.snapshotId,
      ref: act.ref,
      text: "reviewed text",
    });
    await expect(
      f.call("desktop.click", {
        requestId: "override",
        snapshotId: act.snapshotId,
        ref: act.ref,
        action: "press",
      }),
    ).rejects.toThrow("override");
    expect(() =>
      validateConversationTool("desktop.press", {
        requestId: "press",
        snapshotId: act.snapshotId,
        ref: act.ref,
        text: "Ctrl+S",
        headed: false,
      }),
    ).toThrow();
    expect(voiceThreadToolAllowed("conversation", "desktop.click")).toBe(true);
  });
  it("discovers only strict bounded tools, with observations marked read-only", () => {
    for (const action of [
      "desktop.status",
      "desktop.snapshot",
      "desktop.windows.list",
      "desktop.find",
      "desktop.screenshot",
      "desktop.wait",
      "desktop.act",
    ]) {
      const item = conversationToolCatalog().find((tool) => tool.action === action)!;
      expect(item).toBeDefined();
      expect(item.annotations.readOnlyHint).toBe(action !== "desktop.act");
    }
    validateConversationTool("desktop.act", act);
    expect(() => validateConversationTool("desktop.act", { ...act, approved: true })).toThrow();
    expect(() =>
      validateConversationTool("desktop.act", { ...act, text: "x".repeat(10001) }),
    ).toThrow();
    expect(voiceThreadToolAllowed("conversation", "desktop.snapshot")).toBe(true);
    expect(voiceThreadToolAllowed("conversation", "desktop.act")).toBe(true);
    expect(voiceThreadToolAllowed("conversation", "desktop.wait")).toBe(true);
    const managed = createManagedToolCatalog(
      "conversation",
      conversationToolCatalog().filter((tool) => tool.action.startsWith("desktop.")),
    );
    expect(managed.every((tool) => tool.supported)).toBe(true);
    expect(managed.find((tool) => tool.action === "desktop.screenshot")).toMatchObject({
      effects: ["read", "presentation"],
      presentation: "image",
      authorization: { legacyScope: "read" },
    });
    const effect = managed.find((tool) => tool.action === "desktop.act")!;
    expect(effect.effects).toEqual(["presentation", "execution", "external-write"]);
    expect(effect.authorization).toEqual({
      legacyScope: "write",
      requirement: "existing-host-gates",
    });
    expect(effect.retry).toMatchObject({
      mode: "same-request",
      persistence: "operation-contract",
      identityFields: ["requestId"],
    });
    expect(effect.readback).toEqual([
      "conversation:desktop.snapshot",
      "conversation:desktop.status",
    ]);
    expect(effect.cancellation).toEqual([]); // Stop is direct-owner only, never a model tool.
  });
  it("uses stable thread identity across fresh request grants and actual focused sessions", () => {
    expect(desktopConversationPrincipal("host", session)).toEqual(
      desktopConversationPrincipal("host", thread),
    );
    expect(
      desktopConversationPrincipal("host", { ...session, sessionId: "different-focus" }),
    ).toEqual(desktopConversationPrincipal("host", thread));
    expect(desktopConversationPrincipal("other-host", thread)).not.toEqual(
      desktopConversationPrincipal("host", thread),
    );
    expect(
      desktopConversationPrincipal("host", { ...thread, projectId: "different-project" }),
    ).not.toEqual(desktopConversationPrincipal("host", thread));
    expect(
      desktopConversationPrincipal("host", { ...session, assistantThreadId: undefined }),
    ).not.toEqual(desktopConversationPrincipal("host", thread));
  });
  it("runs a Global assistant thread without a project and asks with that thread's identity", async () => {
    const f = fixture();
    const global = { kind: "assistant-thread", threadId: "thread", environmentId: "host" } as const;
    const authorized = async () => true;
    await f.tools.call("desktop.snapshot", { app: "Editor" }, global, undefined, authorized);
    await f.tools.call("desktop.act", act, global, undefined, authorized);
    expect(f.approved.mock.calls[0][0]).toMatchObject({ principal: global, cwd: undefined });
    expect(f.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ op: "act", ref: act.ref }),
      desktopConversationPrincipal("host", global),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );
    // Its snapshots belong to the Global thread, not to the same thread id inside a project.
    expect(desktopConversationPrincipal("host", global)).not.toEqual(
      desktopConversationPrincipal("host", thread),
    );
  });
  it("gives voice and Room tools no way to change the permission mode", async () => {
    const f = fixture();
    const configuration = {
      enabled: true,
      binaryPath: "x",
      binarySha256: "",
      allowedApps: [],
      allowPhysicalInput: true,
      permissionMode: "full",
      allowAllApps: true,
    };
    const args = { expectedVersion: 0, configuration };
    await expect(f.call("desktop.configure", args, thread)).rejects.toThrow("Unknown desktop");
    await expect(f.call("desktop.status", { op: "configure", ...args }, thread)).rejects.toThrow();
    await expect(f.call("desktop.status", { permissionMode: "full" }, thread)).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
  });
  it("returns readiness and approved apps without leaking owner configuration", async () => {
    const f = fixture();
    const result = await f.call("desktop.status", {}, thread);
    expect(result).toMatchObject({ allowedApps: ["Editor"], status: { verified: true } });
    expect(result.allowEarlyStart).toBe(false);
    expect(result).not.toHaveProperty("configuration");
    expect(JSON.stringify(result)).not.toContain("private/path");
    expect(f.presence).not.toHaveBeenCalled();
    expect(f.approved).not.toHaveBeenCalled();
  });
  it("rejects revoked snapshot reads before any native dispatch", async () => {
    const f = fixture();
    await expect(
      f.call("desktop.snapshot", { app: "Editor" }, thread, async () => false),
    ).rejects.toThrow("revoked");
    expect(f.request).not.toHaveBeenCalled();
  });
  it.each(["desktop.configure", "desktop.stop", "desktop.resume"])(
    "rejects owner-only %s before adapter dispatch",
    async (action) => {
      const f = fixture();
      await expect(f.call(action, {})).rejects.toThrow("Unknown desktop");
      expect(f.request).not.toHaveBeenCalled();
    },
  );
  it.each([
    { ...act, approved: true },
    { ...act, op: "configure" },
    { ...act, app: "Injected" },
    { ...act, principal: { kind: "owner" } },
  ])("rejects injected authority or target fields", async (args) => {
    const f = fixture();
    await expect(f.call("desktop.act", args)).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
  });
  it("binds approval to trusted observed target and canonical exact operation", async () => {
    const f = fixture();
    await f.observe(thread);
    await f.call("desktop.act", act);
    const input = f.approved.mock.calls[0][0];
    expect(input).toMatchObject({
      principal: session,
      cwd: "G:/project",
      operation: { ...act, app: "Editor", windowId: "window-one", headed: false },
    });
    expect(input.operationHash).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(input.operation)).toEqual([
      "requestId",
      "snapshotId",
      "app",
      "windowId",
      "ref",
      "action",
      "text",
      "headed",
    ]);
    expect(f.request.mock.calls[0][1]).toEqual(f.request.mock.calls[1][1]);
    expect(f.request.mock.calls[1][1].kind).toBe("assistant");
    expect(f.request.mock.calls[1][0]).toEqual({ op: "act", ...act });
  });
  it.each([{ approved: false }, { approved: true, operationHash: "wrong" }, null])(
    "refuses missing/denied/changed native approval",
    async (result) => {
      const f = fixture();
      await f.observe();
      f.approved.mockResolvedValue(result);
      await expect(f.call("desktop.act", act)).rejects.toThrow("not approved");
      expect(f.request).toHaveBeenCalledTimes(1);
    },
  );
  it("requires exact native approval for owner-present thread input without fabricating a session", async () => {
    const f = fixture();
    await f.observe(thread);
    await f.call("desktop.act", act, thread);
    expect(f.approved).toHaveBeenCalledOnce();
    expect(f.approved.mock.calls[0][0].principal).toEqual(thread);
    expect(f.request).toHaveBeenCalledTimes(2);
  });
  it("asks for away headless thread input in ask mode but not in full access", async () => {
    for (const mode of ["ask", "full"] as const) {
      const f = fixture();
      f.setMode(mode);
      await f.observe(thread);
      f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
      await f.call("desktop.act", act, thread);
      expect(f.approved).toHaveBeenCalledTimes(mode === "ask" ? 1 : 0);
      expect(f.request).toHaveBeenCalledTimes(2);
      expect(f.request.mock.calls[1][1]).toEqual(desktopConversationPrincipal("host", thread));
    }
  });
  it("does not treat unknown presence as unattended authorization", async () => {
    const f = fixture();
    await f.observe(thread);
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: undefined });
    await f.call("desktop.act", act, thread);
    expect(f.approved).toHaveBeenCalledOnce();
    expect(f.approved.mock.calls[0][0].principal).toEqual(thread);
  });
  it.each([
    [{ supported: false, locked: true, ownerPresent: false }, "PRESENCE_UNKNOWN"],
    [{ supported: true, locked: true, ownerPresent: false }, "SCREEN_LOCKED"],
  ] as const)("rejects %o before approval or input as %s", async (presence, code) => {
    const f = fixture();
    await f.observe();
    f.presence.mockResolvedValue(presence);
    await expect(f.call("desktop.act", act)).rejects.toMatchObject({ code, preEffect: true });
    expect(f.approved).not.toHaveBeenCalled();
    expect(f.request).toHaveBeenCalledTimes(1);
  });
  it("keeps physical input separately gated even when away", async () => {
    const f = fixture();
    await f.observe(thread);
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    await expect(f.call("desktop.act", { ...act, headed: true }, thread)).rejects.toThrow(
      "owner to be present",
    );
    expect(f.request).toHaveBeenCalledTimes(1);
  });
  it("passes physical input authority only for the exact approved headed operation", async () => {
    const f = fixture();
    await f.observe();
    await f.call("desktop.act", { ...act, headed: true });
    const physicalAuthorized = f.request.mock.calls[1][3]!;
    expect(await physicalAuthorized()).toBe(true);
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    expect(await physicalAuthorized()).toBe(false);
    expect(f.approved.mock.calls[0][0].operation.headed).toBe(true);
  });
  it("never grants physical authority for a headless action with owner approval", async () => {
    const f = fixture();
    await f.observe();
    await f.call("desktop.act", act);
    expect(await f.request.mock.calls[1][3]!()).toBe(false);
  });
  it("rejects expired and different-conversation observations", async () => {
    const f = fixture();
    await f.observe();
    await expect(
      f.call("desktop.act", act, { ...thread, threadId: "other-thread" }),
    ).rejects.toThrow("fresh desktop snapshot");
    f.setNow(300001);
    await expect(f.call("desktop.act", act)).rejects.toThrow("fresh desktop snapshot");
    expect(f.approved).not.toHaveBeenCalled();
  });
  it("checks revocation after approval and does not dispatch the input", async () => {
    const f = fixture();
    await f.observe();
    let active = true;
    f.approved.mockImplementation(async (input) => {
      active = false;
      return { approved: true, operationHash: input.operationHash };
    });
    await expect(f.call("desktop.act", act, session, async () => active)).rejects.toThrow(
      "revoked",
    );
    expect(f.request).toHaveBeenCalledTimes(1);
  });
  it("passes a live authority check into queued native dispatch", async () => {
    const f = fixture();
    await f.observe(thread);
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    let active = true;
    f.request.mockImplementationOnce(async (_input, _principal, authorized) => {
      active = false;
      expect(await authorized!()).toBe(false);
      throw new Error("Queued authority revoked");
    });
    await expect(f.call("desktop.act", act, thread, async () => active)).rejects.toThrow(
      "Queued authority revoked",
    );
  });
  it("re-reads the mode before dispatch so a lowered mode refuses unapproved input", async () => {
    const f = fixture();
    await f.observe(thread);
    f.permission.mockResolvedValueOnce({ mode: "full" });
    await expect(f.call("desktop.act", act, thread)).rejects.toThrow(
      "permission or owner presence",
    );
    expect(f.request).toHaveBeenCalledTimes(1);
  });
  it("lets full access run physical input and clipboard without presence or a dialog, but never when locked", async () => {
    const f = fixture();
    f.setMode("full");
    await f.observe(thread);
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    await f.call("desktop.act", { ...act, headed: true }, thread);
    await f.call("desktop.clipboard", { requestId: "c", action: "get" }, thread);
    expect(f.approved).not.toHaveBeenCalled();
    expect(await f.request.mock.calls[1][3]!()).toBe(true);
    expect(await f.request.mock.calls[2][4]!()).toBe(true);
    f.presence.mockResolvedValue({ supported: true, locked: true, ownerPresent: false });
    const locked = f.call("desktop.clipboard", { requestId: "d", action: "get" }, thread);
    await expect(locked).rejects.toMatchObject({ code: "SCREEN_LOCKED", preEffect: true });
  });
  it("ask mode asks for headed input and clipboard and needs presence for them", async () => {
    const f = fixture();
    await f.observe(thread);
    await f.call("desktop.act", { ...act, headed: true }, thread);
    expect(f.approved).toHaveBeenCalledOnce();
    f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
    const away = f.call("desktop.clipboard", { requestId: "c", action: "get" }, thread);
    await expect(away).rejects.toThrow("owner to be present");
  });
  describe("human input actions use the act gate", () => {
    const base = { requestId: "h1", snapshotId: "snapshot-one", ref: "@snapshot-one:1" };
    const physical = [
      { ...base, action: "hover", headed: true },
      { ...base, action: "drag", toRef: "@snapshot-one:2", headed: true },
      { ...base, action: "focus-window", headed: true },
    ];
    const scroll = { ...base, action: "scroll", direction: "down", amount: 4 };
    it.each(physical)("$action asks in ask mode and needs the owner present", async (input) => {
      const f = fixture();
      await f.observe(thread);
      f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
      await expect(f.call("desktop.act", input, thread)).rejects.toThrow("owner to be present");
      expect(f.approved).not.toHaveBeenCalled();
      f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: true });
      await f.call("desktop.act", input, thread);
      expect(f.approved).toHaveBeenCalledOnce();
      expect(f.approved.mock.calls[0][0].operation).toMatchObject({
        action: input.action,
        ...(input.action === "drag" ? { toRef: "@snapshot-one:2" } : {}),
      });
    });
    it.each(physical)(
      "$action runs in full access without a dialog or presence, never locked",
      async (input) => {
        const f = fixture();
        f.setMode("full");
        await f.observe(thread);
        f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
        await f.call("desktop.act", input, thread);
        expect(f.approved).not.toHaveBeenCalled();
        f.presence.mockResolvedValue({ supported: true, locked: true, ownerPresent: false });
        await expect(
          f.call("desktop.act", { ...input, requestId: "h2" }, thread),
        ).rejects.toMatchObject({ code: "SCREEN_LOCKED" });
      },
    );
    it("scroll follows the headless gate: asked in ask mode only, approval names direction and amount", async () => {
      const ask = fixture();
      await ask.observe(thread);
      await ask.call("desktop.act", scroll, thread);
      expect(ask.approved.mock.calls[0][0].operation).toMatchObject({
        action: "scroll",
        direction: "down",
        amount: 4,
        headed: false,
      });
      const f = fixture();
      f.setMode("full");
      await f.observe(thread);
      f.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
      await f.call("desktop.act", scroll, thread);
      expect(f.approved).not.toHaveBeenCalled();
    });
    it("refuses Alt+F4 and Win+L but lets Ctrl+Win+Left through the shortcut denylist", async () => {
      const f = fixture();
      f.setMode("full");
      await f.observe(thread);
      for (const text of ["Alt+F4", "Win+L"])
        await expect(
          f.call("desktop.act", { ...base, action: "press", text, headed: true }, thread),
        ).rejects.toThrow("unavailable");
      await f.call(
        "desktop.act",
        { ...base, requestId: "h3", action: "press", text: "Ctrl+Win+Left", headed: true },
        thread,
      );
    });
    it("gates ByPilot window, pointer, open and full-screen screenshot with canonical approval digests", async () => {
      const ask = fixture();
      await ask.call(
        "desktop.window",
        { requestId: "win-1", app: "Chrome", windowId: "w1", action: "snap", position: "left" },
        thread,
      );
      expect(ask.approved.mock.calls[0][0].operation).toEqual({
        kind: "app",
        app: "Chrome",
      });
      expect(ask.approved.mock.calls[1][0].operation).toEqual({
        kind: "window",
        requestId: "win-1",
        app: "Chrome",
        windowId: "w1",
        action: "snap",
        position: "left",
      });
      await ask.call(
        "desktop.pointer",
        {
          requestId: "ptr-1",
          target: "screen",
          monitor: 0,
          action: "click",
          x: 0.5,
          y: 0.25,
        },
        thread,
      );
      expect(ask.approved.mock.calls[2][0].operation).toEqual({
        kind: "pointer",
        requestId: "ptr-1",
        target: "screen",
        monitor: 0,
        action: "click",
        x: "0.5000",
        y: "0.2500",
      });
      await ask.call(
        "desktop.open",
        { requestId: "open-1", target: "https://example.com" },
        thread,
      );
      expect(ask.approved.mock.calls[3][0].operation).toEqual({
        kind: "open",
        requestId: "open-1",
        target: "https://example.com",
      });
      await expect(
        ask.call(
          "desktop.pointer",
          { requestId: "ptr-bad", target: "screen", action: "press", keys: "Win+L" },
          thread,
        ),
      ).rejects.toThrow("unavailable");
      await ask.call("desktop.windows.list", {}, thread);
      await ask.call("desktop.screenshot", { scope: "screen", monitor: 0 }, thread);
      const full = fixture();
      full.setMode("full");
      full.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
      await full.call(
        "desktop.window",
        { requestId: "win-close", app: "Chrome", windowId: "w1", action: "close" },
        thread,
      );
      expect(full.approved).not.toHaveBeenCalled();
    });

    it("asks once before reading a whole monitor in ask mode, never in full access", async () => {
      for (const [action, input, operation] of [
        ["desktop.ocr", { monitor: 1, query: "Save" }, { kind: "ocr", monitor: 1, query: "Save" }],
        [
          "desktop.waitFor",
          { kind: "text", query: "Done", timeoutMs: 2000 },
          { kind: "ocr", query: "Done", waitMs: 2000 },
        ],
      ] as const) {
        const ask = fixture();
        ask.presence.mockResolvedValue({ supported: true, locked: false, ownerPresent: false });
        await ask.call(action, input, thread);
        expect(ask.approved.mock.calls.map((call) => call[0].operation)).toEqual([operation]);
        const sensitive = ask.request.mock.calls[0][4];
        expect(await sensitive?.()).toBe(true);
        ask.approved.mockResolvedValueOnce({ approved: false });
        await expect(ask.call(action, input, thread)).rejects.toThrow("not approved");
        expect(ask.request).toHaveBeenCalledTimes(1);
        const full = fixture();
        full.setMode("full");
        await full.call(action, input, thread);
        expect(full.approved).not.toHaveBeenCalled();
      }
      const window = fixture();
      await window.call("desktop.ocr", { scope: "window", app: "Editor", windowId: "w1" }, thread);
      expect(window.approved).not.toHaveBeenCalled();
    });

    it("gates ByPilot power-pack operations: OCR, apps, files, monitors, system, waitFor, paste and move-to-monitor", async () => {
      const ask = fixture();
      await ask.call("desktop.apps.list", { query: "code", limit: 20 }, thread);
      await ask.call("desktop.files.find", { query: "report", limit: 10 }, thread);
      await ask.call("desktop.monitors.list", {}, thread);
      await ask.call("desktop.system", { action: "status" }, thread);
      await ask.call("desktop.waitFor", { kind: "window", title: "Done", timeoutMs: 2000 }, thread);
      expect(ask.approved).not.toHaveBeenCalled();

      await ask.call(
        "desktop.window",
        {
          requestId: "win-mon",
          app: "Chrome",
          windowId: "w1",
          action: "move-to-monitor",
          monitor: 1,
          position: "right",
        },
        thread,
      );
      expect(ask.approved.mock.calls[0][0].operation).toEqual({ kind: "app", app: "Chrome" });
      expect(ask.approved.mock.calls[1][0].operation).toEqual({
        kind: "window",
        requestId: "win-mon",
        app: "Chrome",
        windowId: "w1",
        action: "move-to-monitor",
        position: "right",
        monitor: 1,
      });

      await ask.call(
        "desktop.pointer",
        {
          requestId: "ptr-paste",
          target: "screen",
          action: "paste",
          text: "Merhaba dünya",
          x: 0.4,
          y: 0.6,
        },
        thread,
      );
      expect(ask.approved.mock.calls[2][0].operation).toEqual({
        kind: "pointer",
        requestId: "ptr-paste",
        target: "screen",
        action: "paste",
        x: "0.4000",
        y: "0.6000",
        text: "Merhaba dünya",
      });

      await ask.call(
        "desktop.system",
        { requestId: "sys-vol", action: "set-volume", level: 45 },
        thread,
      );
      expect(ask.approved.mock.calls[3][0].operation).toEqual({
        kind: "system",
        requestId: "sys-vol",
        action: "set-volume",
        level: 45,
      });

      await ask.call(
        "desktop.system",
        { requestId: "sys-mute", action: "set-mute", muted: true },
        thread,
      );
      expect(ask.approved.mock.calls[4][0].operation).toEqual({
        kind: "system",
        requestId: "sys-mute",
        action: "set-mute",
        muted: true,
      });

      await expect(
        ask.call("desktop.system", { action: "set-volume", level: 50 }, thread),
      ).rejects.toThrow("requestId");
      for (const bad of [
        { action: "set-volume", muted: true },
        { action: "set-wifi" },
        { action: "restart", level: 1 },
      ])
        await expect(
          ask.call("desktop.system", { requestId: "bad-sys", ...bad }, thread),
        ).rejects.toThrow("System " + bad.action);
      expect(ask.approved).toHaveBeenCalledTimes(5);
      await expect(
        ask.call(
          "desktop.pointer",
          { requestId: "bad-paste", target: "screen", action: "paste", text: "" },
          thread,
        ),
      ).rejects.toThrow("plain text");
      await expect(
        ask.call(
          "desktop.window",
          { requestId: "bad-mon", app: "Chrome", windowId: "w1", action: "move-to-monitor" },
          thread,
        ),
      ).rejects.toThrow("monitor");
      await expect(
        ask.call("desktop.ocr", { scope: "window", app: "Chrome" }, thread),
      ).rejects.toThrow("windowId");
      await expect(
        ask.call("desktop.waitFor", { kind: "window", timeoutMs: 1000 }, thread),
      ).rejects.toThrow("app or title");
    });
  });
});
