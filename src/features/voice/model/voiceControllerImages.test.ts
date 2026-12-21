import { expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
import { createVoiceController, type VoiceControllerPorts } from "./voiceController";

const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("./voiceToolClient", () => ({ callVoiceTool: mock.call, discoverVoiceTools: vi.fn() }));
vi.mock("./voiceDraftContext", () => ({
  readVoiceDraftContext: vi.fn(),
  readVoiceDraftAttachment: vi.fn(),
}));

const a = { id: "a", title: "Alpha", cwd: "/a", blocks: [] } as unknown as Session;

function setup(image: VoiceControllerPorts["image"]) {
  const ports: VoiceControllerPorts = {
    getScope: () => "session",
    getProjects: () => [{ path: "/a" }],
    getSessions: () => [a],
    getProjectPath: () => "/a",
    getTargetId: () => "a",
    workspace: { tools: [], execute: vi.fn() },
    image,
  } as unknown as VoiceControllerPorts;
  const controller = createVoiceController(() => ports);
  controller.captureTurn();
  return controller;
}

it("delivers a screenshot through the image port before the result returns", async () => {
  const order: string[] = [];
  const image = vi.fn(() => {
    order.push("image");
    return { accepted: true };
  });
  const controller = setup(image);
  mock.call.mockResolvedValue({
    screenshot: { app: "x", mimeType: "image/png", data: "QUJD", width: 2, height: 2 },
  });
  const result = await controller.execute("app_tool_call", {
    family: "conversation",
    action: "desktop.screenshot",
    input: {},
    requestId: "shot",
  });
  order.push("result");
  expect(order).toEqual(["image", "result"]);
  expect(image).toHaveBeenCalledWith("data:image/png;base64,QUJD");
  expect(result).toMatchObject({ imageDelivered: true });
  expect(JSON.stringify(result)).not.toContain("QUJD");
});

it("withholds a pending screenshot when an explicit voice Stop keeps the same listening turn", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const controller = setup(image);
  mock.call.mockImplementationOnce(async () => {
    controller.interruptDesktop();
    return { screenshot: { app: "x", mimeType: "image/png", data: "QUJD", width: 2, height: 2 } };
  });
  const result = await controller.execute("app_tool_call", {
    family: "conversation",
    action: "desktop.screenshot",
    input: {},
    requestId: "cancelled-screenshot",
  });
  expect(image).not.toHaveBeenCalled();
  expect(result).toMatchObject({ imageDelivered: false });
  expect(JSON.stringify(result)).not.toContain("QUJD");
});

const observe = {
  family: "conversation",
  action: "mcp.tools.call",
  input: { server: "design", tool: "preview", arguments: {} },
};
const observed = {
  untrusted: true,
  source: "mcp-server",
  data: {
    server: "design",
    tool: "preview",
    text: '{"observation_id":7,"width":64,"height":48}',
    omittedParts: 0,
    media: [{ part: { type: "image", mimeType: "image/png", data: "QUJD" }, info: { width: 64 } }],
  },
};

it("delivers an external MCP screenshot once for a repeated request", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const controller = setup(image);
  mock.call.mockResolvedValue(observed);
  const first = await controller.execute("app_tool_call", { ...observe, requestId: "o1" });
  expect(await controller.execute("app_tool_call", { ...observe, requestId: "o1" })).toBe(first);
  expect(image).toHaveBeenCalledExactlyOnceWith("data:image/png;base64,QUJD");
  expect(first).toMatchObject({ imageDelivered: true, data: { text: observed.data.text } });
});

it("withholds an image when its spoken request ended during the call", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const controller = setup(image);
  let active = true;
  mock.call.mockImplementation(async () => {
    active = false;
    return observed;
  });
  const result = await controller.execute(
    "app_tool_call",
    { ...observe, requestId: "o2" },
    () => active,
  );
  expect(image).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    imageDelivered: false,
    imageError: "The spoken request is no longer active.",
  });
  expect(JSON.stringify(result)).not.toContain("QUJD");
});
