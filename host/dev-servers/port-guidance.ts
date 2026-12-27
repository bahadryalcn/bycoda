import { createServer } from "node:net";
import { resolveShellProfile, type ShellProfile } from "../execution/shellProfiles";

export type CommandShell = Pick<ShellProfile, "name" | "kind">;

const FREE_PORT_ATTEMPTS = 100;
/** A leading `PORT=1`, `export PORT=1;`, `$env:PORT='1';` or `set "PORT=1" &&`. */
const PORT_ASSIGNMENT =
  /^\s*(?:export\s+PORT=\S+?\s*(?:;|&&)|\$env:PORT\s*=\s*(?:'[^']*'|"[^"]*"|\d+)\s*;|set\s+"?PORT=\d+"?\s*&&?|PORT=(?:'[^']*'|"[^"]*"|\S+)(?=\s))\s*/i;

/** The shell used when no profile is installed or chosen. */
export const fallbackShell = (platform: NodeJS.Platform = process.platform): CommandShell =>
  platform === "win32"
    ? { name: "Windows PowerShell", kind: "powershell" }
    : { name: "/bin/sh", kind: "sh" };

/**
 * One line for the tool description. Descriptions are built once per Host start, so the shell
 * is named as of then; a start that fails names the one it really used.
 */
export function commandShellGuidance(
  shell: CommandShell = resolveShellProfile() ?? fallbackShell(),
) {
  return `The command runs in this machine's command shell (${shell.name} when the Host started), not in yours. To set a port there: ${commandWithPort("node server.js", 4173, shell)}`;
}

/** `command` rewritten to use `port`, in the syntax of the shell that will run it. */
export function commandWithPort(
  command: string,
  port: number,
  shell: CommandShell,
  previousPort?: number,
): string {
  const rest = command.replace(PORT_ASSIGNMENT, "");
  if (rest === command && previousPort !== undefined) {
    const replaced = command.replace(new RegExp(`(?<!\\d)${previousPort}(?!\\d)`, "g"), `${port}`);
    if (replaced !== command) return replaced;
  }
  switch (shell.kind) {
    case "powershell":
    case "pwsh":
      return `$env:PORT='${port}'; ${rest}`;
    case "cmd":
      return `set "PORT=${port}" && ${rest}`;
    case "csh":
      return `setenv PORT ${port}; ${rest}`;
    default:
      // A plain prefix would reach only the first command of a list.
      return /[;&|\n]/.test(rest) ? `export PORT=${port}; ${rest}` : `PORT=${port} ${rest}`;
  }
}

const canBind = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) =>
      // Without IPv6 there is nothing to collide with.
      resolve(["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(error.code ?? "")),
    );
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });

/** The next port nothing listens on. Bound on loopback only, so no firewall prompt appears. */
export async function freePortAfter(
  port: number,
  taken: (port: number) => boolean,
): Promise<number | undefined> {
  const last = Math.min(65_535, port + FREE_PORT_ATTEMPTS);
  for (let candidate = port + 1; candidate <= last; candidate++)
    if (
      !taken(candidate) &&
      (await canBind(candidate, "127.0.0.1")) &&
      (await canBind(candidate, "::1"))
    )
      return candidate;
  return undefined;
}

/** What a caller needs to correct a start whose command hit a used port. */
export function portConflictError(conflict: {
  port: number;
  expectedPort?: number;
  command: string;
  shell: CommandShell;
  output: string;
}): string {
  const { port, expectedPort, command, shell, output } = conflict;
  const ignored = expectedPort !== undefined && expectedPort !== port;
  return [
    `Port ${port} is already in use.`,
    ignored ? ` The command did not use the expected port ${expectedPort}.` : "",
    ` It ran in ${shell.name}.`,
    ignored
      ? ` If the server reads PORT, use: ${commandWithPort(command, expectedPort, shell, port)}`
      : "",
    output ? `\nLast output:\n${output}` : "",
  ].join("");
}

/** The next call after a start met a used port. Neither the owner nor the port is touched. */
export function freePortHint(
  port: number,
  suggested: number,
  command: string,
  shell: CommandShell,
): string {
  const input = {
    command: commandWithPort(command, suggested, shell, port),
    expectedPort: suggested,
  };
  return `This process uses port ${port} and was left running. Port ${suggested} is free. Next call: devServers.start ${JSON.stringify(input)} (runs in ${shell.name}; PORT works if the server reads it).`;
}
