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
