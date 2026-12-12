import { errorText } from "../../../shared/lib/errors";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { homeDir } from "../../../platform/tauri/fs";
import {
  defaultProviderAccountId,
  supportsProviderAccounts,
} from "../../../features/providers/model/providerAccounts";
import { HARNESS_TITLE, type HarnessId } from "../../../features/sessions/model/session";
import * as child from "./child";
import { harnessLoginArgs } from "./authSupport";
import {
  clearSignInInstructions,
  offerSignInInstructionLine,
  setSignInInstructions,
  signInInstructionsKey,
} from "./authInstructions";
import { providersRunOnHost, runProviderOperation } from "./hostOperation";
import type { PROVIDER_LOGIN_HARNESSES } from "../../../shared/model/host-contracts/provider-operation";
import { HarnessLoginError } from "./authErrors";
import { redactExitStderrLine } from "./exitDiagnostics";

export { HarnessLoginError, type HarnessLoginErrorCode } from "./authErrors";

export {
  harnessLoginArgs,
  isHarnessAuthError,
  isHarnessAuthBlock,
  latestTurnNeedsHarnessLogin,
  supportsHarnessLogin,
} from "./authSupport";

/** Account new sessions run under; a model catalog depends on its sign-in. */
export function defaultHarnessAccount(provider: "claude" | "codex" | "antigravity") {
  return { provider, id: defaultProviderAccountId(provider) };
}

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const LOGIN_CHILD_PREFIX = "bycoda-provider-login-";

function loginChildId(harness: HarnessId, accountId?: string): string {
  let windowLabel = "main";
  try {
    windowLabel = getCurrentWindow().label || windowLabel;
  } catch {
    // Keep the login helper usable in browser previews and isolated tests.
  }
  const safeWindowLabel = windowLabel.replace(/[^a-zA-Z0-9_-]/g, "-");
  const legacyId = `${LOGIN_CHILD_PREFIX}${safeWindowLabel}-${harness}`;
  if (!accountId || accountId === "default") return legacyId;
  const safeAccount = accountId.replace(/[^a-zA-Z0-9_-]/g, "-");
  return `${legacyId}-${safeAccount}`;
}

const LOGIN_RESOLVERS: Partial<Record<HarnessId, () => Promise<{ path: string }>>> = {
  // Resolve through the module at click time. Some isolated harness tests mock
  // only their own binary resolver, and merely rendering a transcript must not
  // require every other CLI resolver to exist in that mock.
  claude: () => child.resolveClaudeBinary(),
  codex: () => child.resolveCodexBinary(),
  cursor: () => child.resolveCursorBinary(),
  grok: () => child.resolveGrokBinary(),
  antigravity: () => child.resolveAntigravityBinary(),
  fx: () => child.resolveFxBinary(),
};

const inflight = new Map<string, Promise<void>>();

export type HarnessLoginOptions = {
  /**
   * Lets the Host create the account's profile folder before its sign-in run. Only for the
   * accounts UI: a conversation whose account is missing must stay refused.
   */
  createProfile?: boolean;
};

/**
 * Launch the provider's own login flow. The child owns browser opening and
 * credential storage; Bycoda supervises its exit status and surfaces only the sign-in link and
 * device code the CLI prints for a browserless Host (see `authInstructions`). Duplicate
 * clicks share one run so two OAuth flows cannot race each other.
 */
export function loginHarness(
  harness: HarnessId,
  accountId?: string,
  signal?: AbortSignal,
  options: HarnessLoginOptions = {},
): Promise<void> {
  signal?.throwIfAborted();
  const key = `${harness}:${accountId ?? "default"}`;
  const current = inflight.get(key);
  if (current) return current;

  const run = runHarnessLogin(harness, accountId, signal, options).finally(() => {
    if (inflight.get(key) === run) inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}

async function runHarnessLogin(
  harness: HarnessId,
  accountId?: string,
  signal?: AbortSignal,
  options: HarnessLoginOptions = {},
): Promise<void> {
  const args = harnessLoginArgs(harness);
  const resolve = LOGIN_RESOLVERS[harness];
  if (!args || !resolve) {
    throw new HarnessLoginError(
      "unsupported",
      harness,
      `${HARNESS_TITLE[harness]} does not offer a single browser sign-in flow.`,
    );
  }

  if (providersRunOnHost()) return loginOnHost(harness, accountId, signal, options);

  const childId = loginChildId(harness, accountId);
  const previous = child.captureChildProcess(childId);
  const [{ path }, cwd] = await Promise.all([resolve(), homeDir()]);
  if (harness === "antigravity" && !/(?:^|[\\/])agy(?:\.exe|\.cmd)?$/i.test(path))
    throw new HarnessLoginError(
      "unsupported",
      harness,
      "Antigravity account sign-in requires the agy CLI.",
    );
  signal?.throwIfAborted();
  if (previous) await child.killChild(previous).catch(() => undefined);
  signal?.throwIfAborted();
  const loginProcess = child.createChildProcessHandle(childId, undefined, "management");

  const instructionsKey = signInInstructionsKey(harness, accountId);
  clearSignInInstructions(instructionsKey);

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let lastError = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let spawn: ReturnType<typeof child.spawnChild>;
    let cancelling = false;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      child.unwatchChild(loginProcess);
      clearSignInInstructions(instructionsKey);
      if (error) reject(error);
      else resolve();
    };

    const cancel = () => {
      if (settled || cancelling) return;
      cancelling = true;
      if (timer) clearTimeout(timer);
      // Spawn may still be crossing the host bridge. Wait before killing so
      // cancellation cannot leave a late-spawned login process behind.
      void spawn
        .catch(() => undefined)
        .then(() => child.killChild(loginProcess))
        .then(
          () => finish(new DOMException("Sign-in cancelled", "AbortError")),
          () =>
            finish(
              new HarnessLoginError(
                "stopFailed",
                harness,
                "Could not stop sign-in. Please try again.",
              ),
            ),
        );
    };

    // Only the extracted sign-in link and device code are kept; the raw CLI output is dropped.
    child.watchChild(
      loginProcess,
      (line) => offerSignInInstructionLine(instructionsKey, line),
      (code) => {
        if (cancelling) return;
        if (code === 0) {
          finish();
          return;
        }
        const detail = safeLoginDetail(lastError);
        finish(
          new HarnessLoginError(
            "exited",
            harness,
            detail ||
              `${HARNESS_TITLE[harness]} sign-in exited${code == null ? " unexpectedly" : ` with code ${code}`}.`,
            { exitCode: code, detail },
          ),
        );
      },
      (line) => {
        offerSignInInstructionLine(instructionsKey, line);
        if (line.trim()) lastError = line.trim();
      },
    );

    timer = setTimeout(() => {
      // Keep the run in `inflight` until the old child is gone. Otherwise a
      // quick retry can be spawned under the same id and then killed by this
      // timeout's late cleanup.
      void child
        .killChild(loginProcess)
        .catch(() => undefined)
        .finally(() => {
          finish(
            new HarnessLoginError(
              "timedOut",
              harness,
              `${HARNESS_TITLE[harness]} sign-in timed out. Please try again.`,
            ),
          );
        });
    }, LOGIN_TIMEOUT_MS);

    const account =
      accountId && accountId !== "default" && supportsProviderAccounts(harness)
        ? { provider: harness, id: accountId }
        : undefined;
    spawn = account
      ? child.spawnChild(loginProcess, path, [...args], cwd, account, harness)
      : child.spawnChild(loginProcess, path, [...args], cwd, undefined, harness);
    void spawn.catch((error) => {
      if (cancelling) return;
      // The process layer's text can carry paths or credentials; keep it redacted and bounded.
      const detail = safeLoginDetail(errorText(error));
      finish(
        new HarnessLoginError(
          "spawnFailed",
          harness,
          `Could not start ${HARNESS_TITLE[harness]} sign-in${detail ? `: ${detail}` : "."}`,
          { detail },
        ),
      );
    });
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}

/**
 * The window runs no provider: the Host runs the CLI's sign-in and reports the link and device
 * code while it waits. Cancelling stops the CLI on the Host and settles like a local cancel.
 */
async function loginOnHost(
  harness: HarnessId,
  accountId?: string,
  signal?: AbortSignal,
  options: HarnessLoginOptions = {},
): Promise<void> {
  const instructionsKey = signInInstructionsKey(harness, accountId);
  clearSignInInstructions(instructionsKey);
  try {
    await runProviderOperation(
      {
        name: "auth.login",
        harness: harness as (typeof PROVIDER_LOGIN_HARNESSES)[number],
        ...(accountId ? { accountId } : {}),
        ...(accountId && options.createProfile ? { createProfile: true as const } : {}),
      },
      {
        signal,
        onProgress: (item) => {
          if (item.kind === "signIn") setSignInInstructions(instructionsKey, item);
        },
      },
    );
  } finally {
    clearSignInInstructions(instructionsKey);
  }
}

function safeLoginDetail(value: string): string {
  const text = redactExitStderrLine(value.replace(/https?:\/\/\S+/gi, "sign-in link"))
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 240 ? `${text.slice(0, 237)}…` : text;
}

/** Test seam. */
export function resetHarnessLoginState(): void {
  inflight.clear();
}
