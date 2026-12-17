import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execChild: vi.fn(),
  resolveOpenCodeBinary: vi.fn(async () => ({ path: "/bin/opencode" })),
}));

vi.mock("../../../../platform/tauri/fs", () => ({
  homeDir: async () => "/home/user",
}));
vi.mock("../../core/child", () => ({
  execChild: mocks.execChild,
  resolveOpenCodeBinary: mocks.resolveOpenCodeBinary,
}));
vi.mock("./opencodeService", () => ({
  resolveOpenCodeV2Service: vi.fn(),
}));

import { discoverOpenCodeModels } from "./opencodeCatalog";

afterEach(() => {
  vi.clearAllMocks();
});

it("runs v1 models --verbose and agent list concurrently", async () => {
  const modelsGate = Promise.withResolvers<string>();
  const agentsGate = Promise.withResolvers<string>();
  let agentsStartedBeforeModelsDone = false;
  let modelsResolved = false;

  mocks.execChild.mockImplementation((_path: string, args: string[]) => {
    if (args[0] === "--version") return Promise.resolve("1.19.0");
    if (args[0] === "models") return modelsGate.promise;
    if (args[0] === "agent") {
      agentsStartedBeforeModelsDone = !modelsResolved;
      return agentsGate.promise;
    }
    return Promise.resolve("");
  });

  const pending = discoverOpenCodeModels("/repo");
  await vi.waitFor(() => expect(mocks.execChild).toHaveBeenCalledTimes(3));
  expect(agentsStartedBeforeModelsDone).toBe(true);
  modelsResolved = true;
  modelsGate.resolve(
    [
      "openai/gpt-5",
      JSON.stringify({
        id: "gpt-5",
        name: "GPT-5",
        limit: { context: 128000 },
      }),
    ].join("\n"),
  );
  agentsGate.resolve("Build (primary)\n");
  const models = await pending;
  expect(models).toHaveLength(1);
  expect(models[0]?.id).toBe("opencode:openai/gpt-5");
});
