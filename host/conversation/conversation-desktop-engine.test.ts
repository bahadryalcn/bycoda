import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopPermissionMode } from "../../src/shared/model/host-contracts/desktop-control";
import {
  ByPilotWindowsWorker,
  createByPilotWindows,
  type ByPilotExecutor,
} from "../desktop/bypilot-windows";
import { HostDesktopControl } from "../desktop/desktop-control-host";
import { HostStore } from "../store";
import {
  ConversationDesktopControlTools,
  type ConversationDesktopControlPorts,
} from "./conversation-desktop-control-tools";

const cleanups: (() => Promise<void>)[] = [];
// Reading the installed apps is no part of the operations these tests count.
vi.spyOn(ByPilotWindowsWorker.prototype, "installedApps").mockResolvedValue([]);
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const thread = {
  kind: "assistant-thread",
  threadId: "t",
  projectId: "p",
  provider: "assistant",
} as const;

/** The real gateway, Host and Windows engine; only the native worker behind them is a stand-in. */
async function setup(mode: DesktopPermissionMode) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-gateway-"));
  const binaryPath = join(dir, "agent-desktop.exe");
  writeFileSync(binaryPath, "fixture, never executable");
  const binarySha256 = createHash("sha256").update("fixture, never executable").digest("hex");
  const store = new HostStore(join(dir, "host.db"));
  await store.ready;
  let locked = false;
  const executor = vi.fn<ByPilotExecutor>(async (request) => {
    if (request.op === "systemAction" && request.input.action === "lock") locked = true;
    return {
      ok: true,
      verified: true,
      delivery: "delivered_verified",
      ...(request.op === "systemAction" && request.input.enabled !== undefined
        ? { system: { wifiEnabled: request.input.enabled } }
        : {}),
    };
  });
  const presence = async () => ({ supported: true, locked, ownerPresent: true });
  const desktop = new HostDesktopControl(store, {
    platform: "win32",
    presence,
    byPilot: createByPilotWindows({ executor }),
  });
  await desktop.ready;
  cleanups.push(async () => {
    await desktop.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await desktop.request(
    {
      op: "configure",
      expectedVersion: 0,
      configuration: {
        enabled: true,
        binaryPath,
        binarySha256,
        allowedApps: ["WINWORD"],
        allowPhysicalInput: true,
        permissionMode: mode,
      },
    },
    { kind: "owner", id: "owner" },
  );
  const approve = vi.fn<NonNullable<ConversationDesktopControlPorts["approveOperation"]>>(
    async ({ operationHash }) => ({ approved: true, operationHash }),
  );
  const tools = new ConversationDesktopControlTools({
    environmentId: "host",
    platform: "win32",
    desktop,
    presence,
    approveOperation: approve,
  });
  const call = (action: string, input: unknown) =>
    tools.call(action, input, thread, "C:/project", async () => true);
  return { call, approve, executor, desktop };
}

const write = {
  requestId: "write-1",
  target: "window",
  action: "write",
  app: "WINWORD",
  windowId: "42",
  pid: 7,
  expectedTitle: "Draft - Word",
  writeMode: "replace-all",
  text: "Türkiye\nsecond line",
};

it("carries a document write with its exact window and mode through approval to the engine once", async () => {
  const f = await setup("ask");
  const { requestId: _requestId, ...native } = write;
  const first = await f.call("desktop.pointer", write);
  expect(first.operation).toMatchObject({ ok: true, delivery: "delivered_verified" });
  expect(f.approve.mock.calls.map(([input]) => input.operation)).toEqual([
    { kind: "pointer", ...write },
  ]);
  expect(f.executor.mock.calls.map(([request]) => request)).toEqual([
    expect.objectContaining({ op: "pointerAction", input: expect.objectContaining(native) }),
  ]);
  // A retry returns the receipt: no second dialog and no second write.
  expect(await f.call("desktop.pointer", write)).toEqual({ operation: first.operation });
  expect(f.approve).toHaveBeenCalledOnce();
  expect(f.executor).toHaveBeenCalledOnce();
  await expect(f.call("desktop.pointer", { ...write, text: "other" })).rejects.toThrow("original");
});

it("tells the assistant, also on a retry, that an append's position is unknown", async () => {
  const f = await setup("full");
  f.executor.mockResolvedValueOnce({
    ok: true,
    verified: false,
    delivery: "delivered_unverified",
    code: "append_position_unconfirmed",
  });
  const input = { ...write, writeMode: "append" };
  for (const { operation } of [
    await f.call("desktop.pointer", input),
    await f.call("desktop.pointer", input),
  ])
    expect(operation).toMatchObject({
      delivery: "delivered_unverified",
      errorMessage: expect.stringContaining("Tell the owner"),
    });
  expect(f.executor).toHaveBeenCalledOnce();
});

it.each([
  { pid: undefined },
  { expectedTitle: undefined },
  { writeMode: undefined },
  { windowId: undefined },
  { app: undefined, windowId: undefined, target: "screen" },
  { x: 0.5, y: 0.5 },
  { text: "" },
  { action: "type" },
])("refuses a direct write without its full target before asking: %o", async (change) => {
  const f = await setup("full");
  await expect(f.call("desktop.pointer", { ...write, ...change })).rejects.toThrow();
  expect(f.approve).not.toHaveBeenCalled();
  expect(f.executor).not.toHaveBeenCalled();
});

it.each([
  { action: "sign-out" },
  { action: "restart" },
  { action: "shut-down" },
  { action: "set-wifi", enabled: false },
])("asks for %o even in full access and does nothing when declined", async (input) => {
  const f = await setup("full");
  f.approve.mockResolvedValueOnce({ approved: false });
  await expect(f.call("desktop.system", { requestId: "no", ...input })).rejects.toThrow(
    "not approved",
  );
  expect(f.executor).not.toHaveBeenCalled();
  const { operation } = await f.call("desktop.system", { requestId: "yes", ...input });
  expect(operation?.ok).toBe(true);
  expect(f.approve.mock.calls[1][0].operation).toEqual({
    kind: "system",
    requestId: "yes",
    ...input,
  });
  // A caller that skips the gateway's approval is refused by the Host itself.
  await expect(
    f.desktop.request(
      { op: "system", requestId: "direct", ...input },
      { kind: "assistant", id: "other" },
      () => true,
      () => true,
    ),
  ).rejects.toThrow("exact approval");
  expect(f.executor.mock.calls.map(([request]) => request.op)).toEqual([
    "prepareSystem",
    "systemAction",
  ]);
});

it("follows full access for other switches and returns the state read back", async () => {
  const f = await setup("full");
  const result = await f.call("desktop.system", {
    requestId: "on",
    action: "set-wifi",
    enabled: true,
  });
  expect(result.system).toEqual({ wifiEnabled: true });
  expect(f.approve).not.toHaveBeenCalled();
});

it("keeps the receipt of a lock request although the screen is locked afterwards", async () => {
  const f = await setup("full");
  await expect(f.call("desktop.system", { requestId: "l", action: "lock" })).resolves.toMatchObject(
    {
      operation: { state: "settled", ok: true },
    },
  );
  await expect(
    f.call("desktop.system", { requestId: "m", action: "set-mute", muted: true }),
  ).rejects.toMatchObject({ code: "SCREEN_LOCKED", preEffect: true });
});

it("hands an app link over without claiming what the app did", async () => {
  const f = await setup("ask");
  const target = "tel:+905551234567";
  const { operation } = await f.call("desktop.open", { requestId: "call", target });
  expect(f.approve.mock.calls[0][0].operation).toEqual({ kind: "open", requestId: "call", target });
  expect(operation).toMatchObject({ ok: true, delivery: "delivered_unverified" });
  await expect(
    f.call("desktop.open", { requestId: "bad", target: "ms-msdt:/id" }),
  ).resolves.toMatchObject({ operation: { ok: false, delivery: "not_delivered" } });
  expect(f.executor).toHaveBeenCalledOnce();
});
