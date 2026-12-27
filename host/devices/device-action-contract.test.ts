import { describe, expect, it } from "vitest";
import {
  validateConversationTool,
  conversationToolCatalog,
} from "../conversation/conversation-tools";
import { deviceActionArgs } from "./device-host";
import type { DeviceAction } from "../../src/shared/model/host-contracts/native-devices";

describe("advertised device actions match executable arguments", () => {
  const accepted: DeviceAction[] = [
    { type: "type", text: "x".repeat(4096) },
    { type: "type", text: "line one\nline two" },
    { type: "press", x: 0, y: 20000 },
    { type: "swipe", x: 20000, y: 0, endX: 0, endY: 20000 },
    { type: "openApp", app: "  com.example.app  " },
    { type: "openApp", app: "a".repeat(256) },
    { type: "pressElement", label: "Open" },
    { type: "pressNode", inspectionId: "inspection", nodeId: "0" },
    { type: "waitForText", text: "Ready", timeoutMs: 120000 },
    { type: "home" },
    { type: "openUrl", url: "https://example.com" },
    { type: "alert", decision: "dismiss" },
    { type: "permission", app: "com.example.app", permission: "camera", grant: true },
    { type: "longPress", x: 1, y: 2 },
    { type: "scroll", direction: "down", amount: 0.5 },
    { type: "fill", inspectionId: "inspection", nodeId: "0", text: "hello" },
    { type: "appearance", mode: "light" },
    { type: "appearance", mode: "dark" },
    { type: "textSize", size: "small" },
    { type: "textSize", size: "default" },
    { type: "textSize", size: "large" },
    { type: "textSize", size: "extraLarge" },
    { type: "fold", posture: "closed" },
    { type: "fold", posture: "half-open" },
    { type: "fold", posture: "open" },
    { type: "snapshot" },
  ];
  const rejected: DeviceAction[] = [
    { type: "type", text: "x".repeat(4097) },
    { type: "type", text: "" },
    { type: "type", text: "--help" },
    { type: "type", text: "null\0byte" },
    { type: "press", x: 1.5, y: 2 },
    { type: "press", x: 20001, y: 2 },
    { type: "swipe", x: 20001, y: 2, endX: 3, endY: 4 },
    { type: "swipe", x: 0, y: 2, endX: 3, endY: 4.5 },
    { type: "openApp", app: "a".repeat(257) },
    { type: "openApp", app: "   " },
    { type: "openApp", app: "  --help " },
    { type: "openApp", app: "com.example\napp" },
    { type: "openApp", app: "\ncom.example.app" },
    { type: "openApp", app: "com.example.app\n" },
    { type: "pressElement", label: "   " },
    { type: "pressElement", label: "Open\nApp" },
    { type: "pressElement", label: "Open\n" },
    { type: "waitForText", text: "--help" },
    { type: "waitForText", text: "Ready\n" },
    { type: "waitForText", text: "   " },
    { type: "waitForText", text: "Ready", timeoutMs: 120001 },
    { type: "appearance", mode: "--help" } as unknown as DeviceAction,
    { type: "textSize", size: "constructor" } as unknown as DeviceAction,
  ];
  for (const [index, action] of accepted.entries()) {
    it(`accepts supported action ${index}: ${action.type}`, () => {
      expect(() =>
        validateConversationTool("devices.action", {
          deviceId: "phone",
          leaseId: "lease",
          requestId: "request",
          action,
        }),
      ).not.toThrow();
      expect(() => deviceActionArgs(action)).not.toThrow();
    });
  }
  for (const [index, action] of rejected.entries()) {
    it(`rejects unsupported action ${index}: ${action.type} before execution`, () => {
      expect(() =>
        validateConversationTool("devices.action", {
          deviceId: "phone",
          leaseId: "lease",
          requestId: "request",
          action,
        }),
      ).toThrow("integer coordinates in 0..20000");
      expect(() => deviceActionArgs(action)).toThrow();
    });
  }
  it("advertises the coordinate and text limits to MCP and CLI consumers", () => {
    const schema = conversationToolCatalog().find(
      ({ action }) => action === "devices.action",
    )!.inputSchema;
    expect(JSON.stringify(schema)).toContain('"maximum":20000');
    expect(JSON.stringify(schema)).toContain('"maxLength":4096');
  });
  it("maps the phone viewer's system keys and rotation to exact CLI arguments", () => {
    expect(deviceActionArgs({ type: "key", key: "back" })).toEqual(["back"]);
    expect(deviceActionArgs({ type: "key", key: "appSwitcher" })).toEqual(["app-switcher"]);
    expect(deviceActionArgs({ type: "key", key: "enter" })).toEqual(["keyboard", "enter"]);
    expect(deviceActionArgs({ type: "rotate", orientation: "landscape" })).toEqual([
      "orientation",
      "landscape-left",
    ]);
    for (const action of [
      { type: "key", key: "--help" },
      { type: "rotate", orientation: "--help" },
    ] as unknown as DeviceAction[])
      expect(() => deviceActionArgs(action)).toThrow();
  });
  it("validates a permission app per platform and accepts either form when it is unknown", () => {
    const action = (app: string) =>
      ({ type: "permission", app, permission: "camera", grant: true }) as DeviceAction;
    // The owner pre-check has no platform yet; an iOS bundle ID with a hyphen must pass.
    expect(() => deviceActionArgs(action("com.my-org.app"))).not.toThrow();
    expect(() => deviceActionArgs(action("com.my-org.app"), "ios")).not.toThrow();
    expect(() => deviceActionArgs(action("com.my-org.app"), "android")).toThrow();
    expect(() => deviceActionArgs(action("--help"))).toThrow();
  });
  it("maps fold presets exactly and rejects arbitrary CLI arguments", () => {
    expect(deviceActionArgs({ type: "fold", posture: "half-open" })).toEqual(["fold", "half-open"]);
    const action = { type: "fold", posture: "--help" } as unknown as DeviceAction;
    expect(() => deviceActionArgs(action)).toThrow("Invalid device fold posture");
    expect(() =>
      validateConversationTool("devices.action", {
        deviceId: "duo",
        leaseId: "lease",
        requestId: "fold",
        action,
      }),
    ).toThrow();
  });
  it("maps appearance and text sizes to supported agent-device settings", () => {
    expect(deviceActionArgs({ type: "appearance", mode: "dark" })).toEqual([
      "settings",
      "appearance",
      "dark",
    ]);
    expect(deviceActionArgs({ type: "textSize", size: "default" })).toEqual([
      "settings",
      "text-size",
      "large",
    ]);
    expect(deviceActionArgs({ type: "textSize", size: "extraLarge" }, "ios")).toEqual([
      "settings",
      "text-size",
      "extra-extra-large",
    ]);
    expect(deviceActionArgs({ type: "textSize", size: "extraLarge" }, "android")).toEqual([
      "settings",
      "text-size",
      "extra-extra-extra-large",
    ]);
  });
});
