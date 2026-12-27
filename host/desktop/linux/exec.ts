import { execFileAsync } from "../../../src/shared/lib/processExecution.node";

export type LinuxExec = (
  file: string,
  args: string[],
  options: { timeoutMs: number; signal?: AbortSignal; input?: Buffer },
) => Promise<{ stdout: Buffer | string }>;

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export function createLinuxExec(env: NodeJS.ProcessEnv): LinuxExec {
  return async (file, args, { timeoutMs, signal, input }) => {
    const { stdout } = await execFileAsync(file, args, {
      encoding: "buffer",
      shell: false,
      timeout: timeoutMs,
      signal,
      input,
      maxBuffer: MAX_OUTPUT_BYTES,
      // pactl translates the words that get parsed; launched apps must keep the owner's locale.
      env: file === "pactl" ? { ...env, LC_ALL: "C.UTF-8" } : env,
    });
    return { stdout };
  };
}
