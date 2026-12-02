import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { userInfo } from "node:os";

/** Claude Code keeps its OAuth blob in the macOS Keychain; this reads and removes it. */

export type KeychainRunner = (args: string[], timeoutMs: number) => Promise<string | null>;

const LEGACY_SERVICE = "Claude Code-credentials";
const FALLBACK_USER = "claude-code-user";
const KEYCHAIN_MS = 5_000;

/** Runs `security`; any failure (missing item, denied, timeout) is a silent null. The secret is only returned. */
export const runSecurity: KeychainRunner = (args, timeoutMs) =>
  new Promise((resolve) => {
    try {
      execFile(
        "security",
        args,
        { timeout: timeoutMs, maxBuffer: 256 * 1024, windowsHide: true },
        (error, stdout) => resolve(error ? null : String(stdout).trim() || null),
      );
    } catch {
      resolve(null);
    }
  });

/** Claude Code suffixes the service with the first 8 hex of sha256 over the NFC config dir it was pointed at. */
export function claudeKeychainService(configDir: string | null): string {
  if (!configDir) return LEGACY_SERVICE;
  const digest = createHash("sha256").update(configDir.normalize("NFC")).digest("hex");
  return `${LEGACY_SERVICE}-${digest.slice(0, 8)}`;
}

function keychainUser(): string {
  let user = process.env.USER || process.env.USERNAME || "";
  if (!user) {
    try {
      user = userInfo().username;
    } catch {
      user = "";
    }
  }
  return user && /^[A-Za-z0-9._-]+$/.test(user) ? user : FALLBACK_USER;
}

/** The raw credentials JSON for a profile, or null off macOS or when no Keychain item matches. */
export async function readClaudeKeychain(
  configDir: string | null,
  options: { platform?: string; run?: KeychainRunner } = {},
): Promise<string | null> {
  if ((options.platform ?? process.platform) !== "darwin") return null;
  const run = options.run ?? runSecurity;
  const service = claudeKeychainService(configDir);
  // Claude Code writes under the login user, so that item goes first: an unqualified lookup can
  // return an older signed-out item left under another account and hide a valid sign-in.
  const user = keychainUser();
  const attempts = [["-a", user], ...(user === FALLBACK_USER ? [] : [["-a", FALLBACK_USER]]), []];
  for (const account of attempts) {
    const secret = await run(
      ["find-generic-password", "-s", service, ...account, "-w"],
      KEYCHAIN_MS,
    );
    if (secret) return secret;
  }
  return null;
}

/** How one `security` call ended; unlike a read, a removal must not swallow its failure. */
export type KeychainRemoval =
  | { kind: "done" }
  | { kind: "timeout" }
  | { kind: "failed"; detail: string };
export type KeychainRemover = (args: string[], timeoutMs: number) => Promise<KeychainRemoval>;

const runSecurityRemoval: KeychainRemover = (args, timeoutMs) =>
  new Promise((resolve) => {
    const child = execFile(
      "security",
      args,
      { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 256 * 1024, windowsHide: true },
      (error, _stdout, stderr) => {
        if (!error) resolve({ kind: "done" });
        else if (error.killed) resolve({ kind: "timeout" });
        else
          resolve({
            kind: "failed",
            detail:
              String(stderr).trim() ||
              (typeof error.code === "number"
                ? `security exited with ${error.code}`
                : error.message),
          });
      },
    );
    // A `security` that could not start has a broken stdin; the callback reports that failure.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end();
  });

/**
 * Deletes the Keychain credential Claude Code stored for this exact config dir; a missing item is
 * a success and any other failure throws. The unsuffixed service is the owner's own CLI sign-in
 * and is never deleted here.
 */
export async function deleteClaudeKeychain(
  configDir: string,
  options: { platform?: string; run?: KeychainRemover } = {},
): Promise<void> {
  if ((options.platform ?? process.platform) !== "darwin") return;
  if (!configDir) throw new Error("A Claude profile folder is required");
  const service = claudeKeychainService(configDir);
  const result = await (options.run ?? runSecurityRemoval)(
    ["delete-generic-password", "-s", service],
    KEYCHAIN_MS,
  );
  if (result.kind === "done") return;
  if (result.kind === "failed" && result.detail.includes("could not be found")) return;
  throw new Error(
    `Could not remove the Claude credentials from Keychain (${service}): ${
      result.kind === "timeout" ? "security timed out" : result.detail
    }`,
  );
}
