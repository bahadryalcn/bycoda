import { StringDecoder } from "node:string_decoder";
import { spawnOffMainThread } from "../execution/spawn-worker";

export type CommandResult = { code: number; stdout: string };

const DEFAULT_OUTPUT_CHARS = 256_000;

/**
 * Runs a fixed external command with a deadline. Output is decoded leniently, so one invalid
 * byte never ends the read. A timeout or abort kills the process tree and resolves undefined.
 */
export async function runCommand(
  file: string,
  args: readonly string[],
  options: { timeoutMs: number; signal?: AbortSignal; maxOutputChars?: number },
): Promise<CommandResult | undefined> {
  if (options.signal?.aborted) return undefined;
  const limit = options.maxOutputChars ?? DEFAULT_OUTPUT_CHARS;
  return await new Promise<CommandResult | undefined>((resolve) => {
    const child = spawnOffMainThread(file, args, {
      windowsHide: true,
      stdin: "ignore",
      stderr: "ignore",
      killTreeOnKill: true,
    });
    // Process listings can be arbitrarily long. Retain the tail even when earlier rows exceed the cap.
    const decoder = new StringDecoder("utf8");
    let output = "";
    const finish = (value?: CommandResult) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      resolve(value);
    };
    const abort = () => {
      child.kill();
      child.stdout?.destroy();
      finish();
    };
    const timer = setTimeout(abort, options.timeoutMs);
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      output = (output + decoder.write(chunk)).slice(-limit);
    });
    child.once("error", () => finish());
    child.once("close", (code) =>
      finish(code === 0 ? { code, stdout: (output + decoder.end()).slice(-limit) } : undefined),
    );
  }).catch(() => undefined);
}
