import { execFileAsync } from "../../src/shared/lib/processExecution.node";

export type DesktopRunner = (
  binary: string,
  args: string[],
  options: {
    signal: AbortSignal;
    timeoutMs: number;
    maxBuffer: number;
    env: NodeJS.ProcessEnv;
    checkInput?: () => Promise<void>;
    useChatGpt?: boolean;
  },
) => Promise<{ stdout: string; exitCode: number }>;

export const nativeRun: DesktopRunner = async (binary, args, options) => {
  try {
    const { stdout } = await execFileAsync(binary, args, {
      windowsHide: true,
      shell: false,
      signal: options.signal,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer,
      env: options.env,
      encoding: "utf8",
    });
    return { stdout, exitCode: 0 };
  } catch (caught) {
    const error = caught as { code?: unknown; stdout?: unknown };
    if (typeof error?.code !== "number")
      throw new Error("Desktop helper did not return a complete result.");
    return { stdout: typeof error.stdout === "string" ? error.stdout : "", exitCode: error.code };
  }
};
