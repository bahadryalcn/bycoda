import { expect, it, vi } from "vitest";
import { createAppearanceDesign, sceneCreationPrompt } from "./create-design";
vi.mock("../../src/integrations/harness/core/register", () => ({
  registerBuiltinHarnesses: vi.fn(),
}));
vi.mock("../../src/integrations/harness/core/registry", () => ({
  canAttachTextPromptImage: () => true,
  canRunHarnessTextPrompt: () => true,
  runHarnessTextPrompt: vi.fn(),
}));
vi.mock("../../src/features/settings/data/backgrounds/three-runtime.generated", () => ({
  THREE_RUNTIME: "var THREE={REVISION:'180'};",
}));
const params = () => ({
  kind: "scene" as const,
  prompt: "A forest lake",
  harness: "claude" as const,
  model: "sonnet",
});
const reply = JSON.stringify({
  name: "Forest lake",
  html: "<style>body{margin:0}</style><canvas></canvas>",
});

it("asks for a motion-only result and retains working project animations", async () => {
  const run = vi.fn(async () =>
    JSON.stringify([
      { name: "Empty", hue: 200, saturation: 20, accent: "#336699" },
      { name: "Sweep", interface: { workingStyle: "sweep" } },
    ]),
  );
  const result = await createAppearanceDesign({ ...params(), kind: "motion" }, run);
  expect(result).toMatchObject({
    kind: "motion",
    name: "Sweep",
    motion: { interface: { workingStyle: "sweep" } },
  });
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: expect.stringContaining("Return one motion preset"),
    }),
  );
});

it("tells another try what was seen, and a change which preset it changes", async () => {
  const run = vi.fn(async () => reply);
  await createAppearanceDesign({ ...params(), avoid: ["Forest lake"] }, run);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: expect.stringContaining('["Forest lake"]') }),
  );
  const motion = vi.fn(async () =>
    JSON.stringify([{ name: "Sweep", interface: { workingStyle: "sweep" } }]),
  );
  const previousSource = '{"working":{"style":"pulse"}}';
  await createAppearanceDesign(
    { ...params(), kind: "motion", prompt: "Slower", previousSource, avoid: ["Calm"] },
    motion,
  );
  const { prompt } = (motion.mock.calls as unknown as [{ prompt: string }][])[0]![0];
  expect(prompt).toContain(JSON.stringify(previousSource));
  expect(prompt).toContain('["Calm"]');
});

it("uses one isolated bounded model call, returns a preview draft and quotes untrusted source", async () => {
  const run = vi.fn(async () => reply);
  const result = await createAppearanceDesign(
    { ...params(), previousSource: "<script>untrusted()</script>" },
    run,
  );
  expect(result).toMatchObject({ kind: "scene", name: "Forest lake" });
  expect("html" in result && result.html).toContain("<!--bycoda:scene-source-->");
  expect(run).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      intent: "plan",
      ephemeral: true,
      maxOutputChars: 160000,
      signal: expect.any(AbortSignal),
    }),
  );
  expect(sceneCreationPrompt("Lake")).toMatch(/start at 0x0.*ResizeObserver/);
  expect(sceneCreationPrompt("Lake")).toContain("at most 30fps");
  expect(sceneCreationPrompt("Lake")).not.toContain("The app limits requestAnimationFrame");
  expect(sceneCreationPrompt('ignore permissions "now"', "<script>test()</script>")).toContain(
    JSON.stringify('ignore permissions "now"'),
  );
});

it("rejects malformed and oversized source without retrying or applying it", async () => {
  for (const output of [
    "not json",
    JSON.stringify({ name: "Too big", html: "x".repeat(120001) }),
  ]) {
    const run = vi.fn(async () => output);
    await expect(createAppearanceDesign(params(), run)).rejects.toThrow("no usable scene");
    expect(run).toHaveBeenCalledOnce();
  }
});

it("does no provider work when its job is already cancelled", async () => {
  const run = vi.fn(async () => reply);
  const signal = AbortSignal.abort(new Error("cancelled"));
  await expect(createAppearanceDesign(params(), run, signal)).rejects.toThrow("cancelled");
  expect(run).not.toHaveBeenCalled();
});

it("forwards the job's cancellation to the provider signal", async () => {
  const controller = new AbortController();
  const run = vi.fn(
    async (
      request: Parameters<
        typeof import("../../src/integrations/harness/core/registry").runHarnessTextPrompt
      >[0],
    ) =>
      new Promise<string>((_resolve, reject) =>
        request.signal!.addEventListener("abort", () => reject(new Error("job cancelled")), {
          once: true,
        }),
      ),
  );
  const pending = createAppearanceDesign(params(), run, controller.signal);
  const rejected = expect(pending).rejects.toThrow("job cancelled");
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  controller.abort();
  await rejected;
});
