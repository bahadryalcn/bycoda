import { existsSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { createByPilotWindows } from "./bypilot-windows";
import { createByPilotMacos } from "./bypilot-macos";
import {
  interruptVoiceDesktop,
  registerVoiceDesktop,
  withVoiceDesktop,
} from "./desktop-voice-interruption";

it("does not register a disconnected request after the owner check", () => {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const source = { threadId: "room", action: "desktop.pointer", requestId: "disconnected" };
  const signal = AbortSignal.abort(new Error("disconnected"));
  expect(() => registerVoiceDesktop("host", "device", source, response, signal)).toThrow(
    "disconnected",
  );
  expect(interruptVoiceDesktop("host", "device", source)).toEqual({ matched: false });
});

it.each(["win32", "darwin"])(
  "retires only the interrupted %s input permit and keeps the partial receipt",
  async (platform) => {
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    const source = {
      projectId: "project",
      sessionId: "session",
      action: "desktop.workflow",
      requestId: "workflow-" + platform,
    };
    registerVoiceDesktop("host", "device", source, response);
    const entered = Promise.withResolvers<string>();
    const complete = Promise.withResolvers<void>();
    async function run(directory?: string) {
      if (!directory) return { ok: true, verified: true };
      entered.resolve(directory);
      await complete.promise;
      return {
        ok: false,
        verified: false,
        delivery: "delivered_unverified",
        code: "owner_takeover",
      };
    }
    const pilot =
      platform === "win32"
        ? createByPilotWindows({
            executor: async (request) =>
              run(request.op === "pointerAction" ? request.inputPermit : undefined),
          })
        : createByPilotMacos({
            exec: async (_file, _args, options) => {
              const payload = JSON.parse(options?.env?.BYPILOT_PAYLOAD ?? "{}");
              return { stdout: JSON.stringify(await run(payload.inputPermit)) };
            },
          });
    const type = () => pilot.pointerAction({ target: "screen", action: "type", text: "captured" });
    const active = withVoiceDesktop(response, type);
    const path = await entered.promise;
    expect(existsSync(path)).toBe(true);
    expect(interruptVoiceDesktop("host", "device", { ...source, sessionId: "other" })).toEqual({
      matched: false,
    });
    expect(existsSync(path)).toBe(true);
    expect(interruptVoiceDesktop("host", "device", source)).toEqual({ matched: true });
    await vi.waitFor(() => expect(existsSync(path)).toBe(false));
    complete.resolve();
    expect(await active).toMatchObject({
      delivery: "delivered_unverified",
      code: "owner_takeover",
    });
    response.emit("close");
    expect(interruptVoiceDesktop("host", "device", source)).toEqual({ matched: false });
    expect((await type()).ok).toBe(true);
    pilot.close();
  },
);

it.each(["win32", "darwin"])(
  "lets the owner's Stop reach a running %s input that did not come from voice",
  async (platform) => {
    const stop = new AbortController();
    let permit: string | undefined;
    let held: boolean | undefined;
    let removed = false;
    async function run(directory?: string) {
      permit = directory;
      held = !!directory && existsSync(directory);
      stop.abort();
      if (directory) await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
      removed = true;
      return { ok: true, verified: false, delivery: "delivered_unverified" };
    }
    const pilot =
      platform === "win32"
        ? createByPilotWindows({
            platform: "win32",
            executor: async (request) => run((request as { inputPermit?: string }).inputPermit),
          })
        : createByPilotMacos({
            exec: async (_file, _args, options) => ({
              stdout: JSON.stringify(
                await run(JSON.parse(options?.env?.BYPILOT_PAYLOAD ?? "{}").inputPermit),
              ),
            }),
          });
    const authority = { signal: stop.signal, authorize: async () => true };
    await pilot.pointerAction({ target: "screen", action: "type", text: "long" }, authority);
    expect(permit).toBeTruthy();
    expect(held).toBe(true);
    expect(removed).toBe(true);
    pilot.close();
  },
);

it.each(["win32", "darwin"])(
  "dispatches nothing on %s once the command was already stopped",
  async (platform) => {
    const executor = vi.fn(async () => ({ ok: true }));
    const exec = vi.fn(async () => ({ stdout: '{"ok":true}' }));
    const file = async () => ({ isFile: () => true, isDirectory: () => false });
    const pilot =
      platform === "win32"
        ? createByPilotWindows({ platform: "win32", executor, statPath: file })
        : createByPilotMacos({ exec, statPath: file });
    const signal = AbortSignal.abort();
    const authority = { signal, authorize: async () => true };
    for (const run of [
      () => pilot.pointerAction({ target: "screen", action: "type", text: "x" }, authority),
      () => pilot.windowAction({ windowId: "42", action: "minimize" }, authority),
      () => pilot.openTarget({ target: "https://example.com" }, authority),
      () => pilot.systemAction({ action: "set-volume", level: 5 }, authority),
    ])
      await expect(run()).rejects.toThrow();
    expect(executor).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    pilot.close();
  },
);

it("does not keep a permit when input fails or close a different authenticated Host", async () => {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const source = { threadId: "room", action: "desktop.pointer", requestId: "failing" };
  const signal = registerVoiceDesktop("host", "device", source, response);
  let path: string | undefined;
  const pilot = createByPilotWindows({
    executor: async (request) => {
      if (request.op === "pointerAction") path = request.inputPermit;
      throw new Error("disconnected");
    },
  });
  await expect(
    withVoiceDesktop(response, () =>
      pilot.pointerAction({
        target: "screen",
        action: "type",
        text: "test",
      }),
    ),
  ).rejects.toThrow("disconnected");
  expect(path).toBeTruthy();
  expect(existsSync(path!)).toBe(false);
  interruptVoiceDesktop("other", "device", source);
  expect(signal.aborted).toBe(false);
  response.emit("close");
  pilot.close();
});
