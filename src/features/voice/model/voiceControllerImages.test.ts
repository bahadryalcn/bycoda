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

function setup() {
  const ports: VoiceControllerPorts = {
    getScope: () => "session",
    getProjects: () => [{ path: "/a" }],
    getSessions: () => [a],
    getProjectPath: () => "/a",
    getTargetId: () => "a",
    workspace: { tools: [], execute: vi.fn() },
  } as unknown as VoiceControllerPorts;
  const controller = createVoiceController(() => ports);
  controller.captureTurn();
  return controller;
}

it("gives a screenshot only to the operator that asked", async () => {
  const attach = vi.fn(async () => ({ accepted: true }));
  mock.call.mockResolvedValue({
    screenshot: { app: "x", mimeType: "image/png", data: "QUJD", width: 2, height: 2 },
  });
  const result = await setup().execute(
    "app_tool_call",
    { family: "conversation", action: "desktop.screenshot", input: {}, requestId: "operator" },
    () => true,
    false,
    attach,
  );
  expect(result).toMatchObject({ imageDelivered: true });
  expect(attach).toHaveBeenCalledExactlyOnceWith("data:image/png;base64,QUJD");
  expect(JSON.stringify(result)).not.toContain("QUJD");
});

it("withholds a pending screenshot when an explicit voice Stop keeps the same listening turn", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const controller = setup();
  mock.call.mockImplementationOnce(async () => {
    controller.interruptDesktop();
    return { screenshot: { app: "x", mimeType: "image/png", data: "QUJD", width: 2, height: 2 } };
  });
  const result = await controller.execute(
    "app_tool_call",
    {
      family: "conversation",
      action: "desktop.screenshot",
      input: {},
      requestId: "cancelled-screenshot",
    },
    () => true,
    false,
    image,
  );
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
  const controller = setup();
  mock.call.mockResolvedValue(observed);
  const run = () =>
    controller.execute("app_tool_call", { ...observe, requestId: "o1" }, () => true, false, image);
  const first = await run();
  expect(await run()).toBe(first);
  expect(image).toHaveBeenCalledExactlyOnceWith("data:image/png;base64,QUJD");
  expect(first).toMatchObject({ imageDelivered: true, data: { text: observed.data.text } });
});

it("withholds an image when its spoken request ended during the call", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const controller = setup();
  let active = true;
  mock.call.mockImplementation(async () => {
    active = false;
    return observed;
  });
  const result = await controller.execute(
    "app_tool_call",
    { ...observe, requestId: "o2" },
    () => active,
    false,
    image,
  );
  expect(image).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    imageDelivered: false,
    imageError: "The spoken request is no longer active.",
  });
  expect(JSON.stringify(result)).not.toContain("QUJD");
});
