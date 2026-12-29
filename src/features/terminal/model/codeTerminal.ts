import { t } from "../../../shared/i18n";
import { stripAnsi } from "../../../shared/lib/ansi";
import { parseRemotePath } from "../../connections/public/remoteProjects";

export type CodeShellKind = "powershell" | "posix" | "cmd";

/** Only executable shell source, never transcripts with prompts or arbitrary code. */
export function codeShellKind(language: string): CodeShellKind | undefined {
  switch (language.trim().toLowerCase()) {
    case "powershell":
    case "pwsh":
    case "ps1":
      return "powershell";
    case "bash":
    case "sh":
    case "zsh":
    case "shell":
      return "posix";
    default:
      return undefined;
  }
}

export function matchingCodeProfile<T extends { id: string; kind?: string }>(
  profiles: T[],
  kind: CodeShellKind,
  preferred?: string | null,
): T {
  const kinds =
    kind === "powershell"
      ? ["pwsh", "powershell"]
      : kind === "cmd"
        ? ["cmd"]
        : ["bash", "zsh", "sh", "git-bash"];
  const matches = profiles.filter((profile) => kinds.includes(profile.kind ?? ""));
  const profile = matches.find((entry) => entry.id === preferred) ?? matches[0];
  if (!profile) throw new Error(t("No installed shell matches {p0}.", { p0: kind }));
  return profile;
}

export const CODE_OUTPUT_LIMIT = 30_000;

export const CODE_POLL_BASE_MS = 300;
const CODE_POLL_IDLE_MAX_MS = 1_500;
const CODE_POLL_FAILURE_MAX_MS = 15_000;

/** Next Host read delay: output keeps the base cadence, quiet reads slow to 1.5 s, failures double up to 15 s. */
export function codeTerminalPollDelay(idleReads: number, failures: number): number {
  if (failures > 0)
    return Math.min(CODE_POLL_BASE_MS * 2 ** Math.min(failures, 6), CODE_POLL_FAILURE_MAX_MS);
  return Math.min(CODE_POLL_BASE_MS * 2 ** Math.min(idleReads, 3), CODE_POLL_IDLE_MAX_MS);
}

/** A code block that ran to its end. `output` is bounded plain text. */
export type CodeRunResult = {
  command: string;
  cwd: string;
  shell: string;
  exitCode: number | null;
  output: string;
  truncated: boolean;
};

/** The folder as its own computer names it, without this app's `remote://` address. */
export function codeRunFolder(cwd: string): string {
  return parseRemotePath(cwd)?.hostPath ?? cwd;
}

export function codeRunResult(
  { command, cwd }: Pick<CodeRunResult, "command" | "cwd">,
  { shell, exitCode, output, truncated }: Omit<CodeRunResult, "command" | "cwd">,
): CodeRunResult {
  return {
    command,
    cwd: codeRunFolder(cwd),
    shell,
    exitCode,
    output: stripAnsi(output),
    truncated,
  };
}
