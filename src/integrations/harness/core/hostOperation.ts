import { hasHostCommand, hostCommand } from "../../../platform/tauri/hostCommand";
import {
  PROVIDER_OPERATION_POLL_MAX_MS,
  type ProviderOperation,
  type ProviderOperationError,
  type ProviderOperationPoll,
  type ProviderOperationProgress,
} from "../../../shared/model/host-contracts/provider-operation";
import { HarnessLoginError, type HarnessLoginErrorCode } from "./authErrors";
import { EmptyCatalogProbeError } from "./catalogProbe";
import { JsonRpcResponseError } from "./jsonRpc";
import type { HarnessId } from "../../../shared/model/harnessIdentity";

const POLL_RETRIES = 2;
const POLL_RETRY_DELAY_MS = 500;
const LOGIN_ERROR_CODES: readonly HarnessLoginErrorCode[] = [
  "unsupported",
  "stopFailed",
  "exited",
  "timedOut",
  "spawnFailed",
  "profileFailed",
];

export type HostOperationOptions = {
  /** Cancelling stops the provider child on the Host. */
  signal?: AbortSignal;
  /**
   * Rejects at once with this error when `signal` aborts, instead of waiting for the Host to
   * confirm that the provider stopped. The Host is told to stop either way.
   */
  abortReason?: () => unknown;
  onProgress?: (item: ProviderOperationProgress) => void;
};

/** The error a screen would have seen had the provider run in this process. */
export function reviveProviderError(error: ProviderOperationError): Error {
  if (
    error.name === "HarnessLoginError" &&
    typeof error.code === "string" &&
    LOGIN_ERROR_CODES.includes(error.code as HarnessLoginErrorCode)
  )
    return new HarnessLoginError(
      error.code as HarnessLoginErrorCode,
      (error.harness ?? "codex") as HarnessId,
      error.message,
      { exitCode: error.exitCode, detail: error.detail },
    );
  if (error.name === "JsonRpcResponseError")
    return new JsonRpcResponseError(
      error.message,
      typeof error.code === "number" ? error.code : undefined,
    );
  if (error.name === "AbortError") return new DOMException(error.message, "AbortError") as Error;
  if (error.name === "EmptyCatalogProbeError" && error.harness)
    return new EmptyCatalogProbeError(error.harness as HarnessId);
  const revived = new Error(error.message);
  revived.name = error.name;
  return revived;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTerminalOperationLoss(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return (
    text.includes("This provider operation is no longer running.") ||
    text.includes("bycoda Host on this computer is being updated") ||
    text.includes("Host stopping")
  );
}

/**
 * Runs one provider operation on this computer's Host and resolves with its result. The Host owns
 * the provider child; this only starts the job and polls it (a single RPC would hit the short RPC
 * deadline). A failed poll is retried, then the job is cancelled so no child outlives the window.
 */
export async function runProviderOperation<T>(
  operation: ProviderOperation,
  options: HostOperationOptions = {},
): Promise<T> {
  const { signal } = options;
  signal?.throwIfAborted();
  const { id } = await hostCommand<{ id: string }>("provider.start", { operation });
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    void hostCommand("provider.cancel", { id }).catch(() => undefined);
  };
  let rejectAborted: ((reason: unknown) => void) | undefined;
  const aborted = options.abortReason
    ? new Promise<never>((_, reject) => {
        rejectAborted = reject;
      })
    : undefined;
  // A rejection nobody awaits yet (the poll is mid-flight) is still handled.
  aborted?.catch(() => undefined);
  const onAbort = () => {
    cancel();
    rejectAborted?.(options.abortReason?.());
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  let cursor = 0;
  let failures = 0;
  try {
    for (;;) {
      const poll = hostCommand<ProviderOperationPoll>("provider.poll", {
        id,
        after: cursor,
        waitMs: PROVIDER_OPERATION_POLL_MAX_MS,
      });
      void poll.catch(() => undefined);
      let answer: ProviderOperationPoll;
      try {
        answer = await (aborted ? Promise.race([poll, aborted]) : poll);
        failures = 0;
      } catch (error) {
        if (signal?.aborted && aborted) throw error;
        // Once the owning Host retired or dropped this job id, polling or cancelling
        // the stale id again would only carry it onto a restarted Host.
        if (isTerminalOperationLoss(error)) throw error;
        failures += 1;
        if (failures > POLL_RETRIES) {
          cancel();
          throw error;
        }
        await pause(POLL_RETRY_DELAY_MS);
        continue;
      }
      for (const item of answer.progress) options.onProgress?.(item);
      cursor = answer.next;
      if (answer.state === "done") return answer.result as T;
      if (answer.state === "failed") throw reviveProviderError(answer.error);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * True in the desktop window, which runs no provider and asks the Host instead; false inside the
 * Host (and in isolated tests), where the adapters run their own children.
 */
export function providersRunOnHost(): boolean {
  return hasHostCommand();
}
