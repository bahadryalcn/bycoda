import { afterEach, expect, it, vi } from "vitest";
import { registerToolsUiControl, requestToolsUi } from "./toolsUiControl";
let dispose = () => {};
afterEach(() => dispose());
const context = { cwd: "/project", sessionId: "session", title: "Conversation" };
it("validates the narrow UI contract and passes explicit targets to the registered executor", async () => {
  const executor = vi.fn(async () => ({ open: true, placement: "right" as const, panels: [] }));
  dispose = registerToolsUiControl(executor);
  await requestToolsUi(context, "ui.tools.open", {
    tab: "devices",
    placement: "right",
    machineId: "mac",
    deviceId: "emulator-5554",
  });
  expect(executor).toHaveBeenCalledWith(context, "ui.tools.open", {
    tab: "devices",
    placement: "right",
    machineId: "mac",
    deviceId: "emulator-5554",
  });
  for (const [action, input] of [
    ["ui.tools.open", { cwd: "/foreign" }],
    ["ui.tools.place", {}],
    ["ui.tools.close", { sessionId: "foreign" }],
    ["ui.tools.open", { placement: "diagonal" }],
    ["ui.tools.open", { tab: "tasks" }],
    ["ui.tools.open", { projectHost: "yes" }],
    ["ui.tools.open", { projectHost: true, machineId: "mac" }],
    ["ui.tools.open", { tab: "browser", deviceId: "phone" }],
    ["ui.tools.open", { tab: "devices", deviceId: " " }],
    [
      "ui.tools.open",
      { tab: "devices", deviceSourceId: "ssh:1234567890abcdef", deviceId: "other" },
    ],
    ["ui.tools.eval", { code: "anything" }],
  ])
    await expect(
      requestToolsUi(context, action as string, input as Record<string, unknown>),
    ).rejects.toThrow();
  expect(executor).toHaveBeenCalledTimes(1);
});
it("can explicitly select the project Host without a magic machine identifier", async () => {
  const executor = vi.fn(async () => ({ open: true, placement: "right" as const, panels: [] }));
  dispose = registerToolsUiControl(executor);
  await requestToolsUi(context, "ui.tools.open", { tab: "browser", projectHost: true });
  expect(executor).toHaveBeenCalledWith(context, "ui.tools.open", {
    tab: "browser",
    projectHost: true,
  });
});
it("accepts only the visible Room project's Browser and never needs a session", async () => {
  let valid = true;
  const room = {
    kind: "room" as const,
    cwd: "/project",
    threadId: "room",
    projectId: "project",
    environmentId: "host",
    title: "Room",
    valid: () => valid,
  };
  const executor = vi.fn(async () => ({ open: true, placement: "right" as const, panels: [] }));
  dispose = registerToolsUiControl(executor);
  await requestToolsUi(room, "ui.tools.open", { tab: "browser", projectHost: true });
  expect(executor).toHaveBeenCalledWith(room, "ui.tools.open", {
    tab: "browser",
    projectHost: true,
  });
  await expect(
    requestToolsUi(room, "ui.tools.open", { tab: "devices", projectHost: true }),
  ).rejects.toThrow();
  await expect(
    requestToolsUi(room, "ui.tools.open", { tab: "browser", machineId: "other" }),
  ).rejects.toThrow();
  await expect(
    requestToolsUi(room, "ui.tools.open", {
      tab: "browser",
      projectHost: true,
      deviceId: "emulator-5554",
    }),
  ).rejects.toThrow();
  valid = false;
  await expect(requestToolsUi(room, "ui.tools.status", {})).rejects.toThrow();
});
it("does not retain a closed workspace handler or claim an unavailable panel is open", async () => {
  const first = registerToolsUiControl(async () => ({
    open: false,
    placement: "left",
    panels: [],
  }));
  dispose = registerToolsUiControl(async () => ({ open: false, placement: "right", panels: [] }));
  first();
  expect((await requestToolsUi(context, "ui.tools.status", {})).placement).toBe("right");
  dispose();
  await expect(requestToolsUi(context, "ui.tools.open", {})).rejects.toThrow("not mounted");
});
