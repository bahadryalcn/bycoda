import { processConstructions } from "../../src/integrations/harness/providers/processConstruction.testSupport";
import { beforeEach, expect, it, vi } from "vitest";

type Notify = (method: string, params: unknown) => void;
const calls = vi.hoisted(() => ({
  request: vi.fn(),
  watch: vi.fn(),
  notify: undefined as undefined | ((method: string, params: unknown) => void),
}));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  mkdir: vi.fn(async () => undefined),
}));
vi.mock("../../src/integrations/harness/core/child", () =>
  processConstructions.mock({
    resolveCodexBinary: vi.fn(async () => ({ path: "fixture-codex" })),
    spawnChild: vi.fn(async () => undefined),
    killChild: vi.fn(async () => undefined),
    watchChild: calls.watch,
    unwatchChild: vi.fn(),
  }),
);
vi.mock("../../src/integrations/harness/core/jsonRpc", () => ({
  JsonRpcClient: class {
    constructor(
      handle: import("../../src/integrations/harness/core/child").ChildProcessHandle,
      handlers: { onNotification: Notify },
    ) {
      processConstructions.client(handle);
      calls.notify = handlers.onNotification;
    }
    request = calls.request;
    notify = vi.fn(async () => undefined);
    close = vi.fn();
    respond = vi.fn();
    pushLine = vi.fn();
  },
}));
const { codexImages } = await import("./social-images-codex");

beforeEach(() => {
  processConstructions.reset();
  calls.watch.mockReset();
  calls.request.mockReset();
  calls.request.mockImplementation(async (method: string) =>
    method === "thread/start" ? { thread: { id: "thread" } } : {},
  );
});

function generate(prompt = "A quiet lake", source?: { mimeType: "image/jpeg"; base64: string }) {
  return codexImages("fixture").generate({
    id: "image",
    prompt,
    source,
    aspectRatio: "16:9",
    signal: new AbortController().signal,
    checkpoint: () => undefined,
  });
}
const turnStarted = () =>
  vi.waitFor(() => expect(calls.request).toHaveBeenCalledWith("turn/start", expect.anything()));

it("fails when Codex exits during the turn instead of waiting for the time limit", async () => {
  const failed = expect(generate()).rejects.toThrow("Codex stopped before it returned an image");
  await turnStarted();
  const onExit = calls.watch.mock.calls[0][2] as () => void;
  onExit();
  await failed;
});

it("starts no skill or connector that the brief names", async () => {
  const failed = expect(generate("A lake, $deploy [$mail](app://mail)")).rejects.toThrow("Stop");
  await turnStarted();
  const { input } = calls.request.mock.calls.find(([method]) => method === "turn/start")![1];
  expect(input[0].text).toContain("A lake, $deploy [ $mail](app://mail)");
  expect(input.slice(1)).toEqual(
    ["deploy", "mail"].map((name) => ({ type: "skill", name, path: "bycoda-not-a-skill" })),
  );
  calls.notify?.("turn/completed", { turn: { status: "failed", error: { message: "Stop" } } });
  await failed;
});

it("keeps Codex's own reason for a failed turn", async () => {
  const failed = expect(generate()).rejects.toThrow("Usage limit reached.");
  await turnStarted();
  calls.notify?.("turn/completed", {
    turn: { status: "failed", error: { message: "Usage limit\n reached." } },
  });
  await failed;
});

it("sends the picture to change with the brief", async () => {
  const failed = expect(
    generate("Darker sky", { mimeType: "image/jpeg", base64: "/9j/AAAA" }),
  ).rejects.toThrow("Stop");
  await turnStarted();
  const { input } = calls.request.mock.calls.find(([method]) => method === "turn/start")![1];
  expect(input).toContainEqual({ type: "image", url: "data:image/jpeg;base64,/9j/AAAA" });
  expect(input[0].text).toContain("Edit the attached image");
  calls.notify?.("turn/completed", { turn: { status: "failed", error: { message: "Stop" } } });
  await failed;
});
