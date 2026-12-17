import { afterEach, expect, it, vi } from "vitest";
import { setProcessExecutionBackend } from "../../src/shared/lib/processExecution.node";
import { cudaTorchIndexes } from "./voice-gpu";

afterEach(() => {
  setProcessExecutionBackend(undefined);
  vi.restoreAllMocks();
});

it("offers only CUDA wheel indexes the installed driver can run, newest first", () => {
  const index = (tag: string) => `https://download.pytorch.org/whl/${tag}`;
  expect(cudaTorchIndexes("13.0")).toEqual([index("cu130"), index("cu128"), index("cu126")]);
  expect(cudaTorchIndexes("12.8")).toEqual([index("cu128"), index("cu126")]);
  expect(cudaTorchIndexes("12.4")).toEqual([]);
  const all = [index("cu130"), index("cu128"), index("cu126")];
  expect(cudaTorchIndexes(undefined)).toEqual(all);
  expect(cudaTorchIndexes("13.0; rm")).toEqual(all);
});

it("reads the CUDA version from current and older nvidia-smi summaries via the offloaded backend", async () => {
  vi.resetModules();
  // Exercise the driver summary parser independently of macOS's intentional
  // no-NVIDIA short circuit. The command itself remains a synthetic fixture.
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  const outputs: Record<string, string> = {
    query: "NVIDIA GeForce RTX 4070\n",
    summary: "| NVIDIA-SMI 617.14   KMD Version: 617.14   CUDA UMD Version: 13.4 |",
  };
  const lanes: (string | undefined)[] = [];
  const { setProcessExecutionBackend: setFreshBackend } =
    await import("../../src/shared/lib/processExecution.node");
  setFreshBackend(async (_program, args, options) => {
    lanes.push(options.lane);
    return { stdout: args.length ? outputs.query : outputs.summary, stderr: "" };
  });
  try {
    const { detectNvidiaGpu } = await import("./voice-gpu");
    expect(await detectNvidiaGpu()).toEqual({ name: "NVIDIA GeForce RTX 4070", cuda: "13.4" });
    expect(lanes).toEqual(["background", "background"]);
  } finally {
    setFreshBackend(undefined);
  }
});
