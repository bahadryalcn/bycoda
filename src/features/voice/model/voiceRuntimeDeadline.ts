import { clientToolAddresses } from "./voiceClientToolAddresses";

/** Bound the wait, not the effect. Expiry never proves cancellation or permits replay. */
export const VOICE_TOOL_TIMEOUT_MS = 35_000;
/** Everything the Host does for one call, privacy captures included, ends before the client gives up. */
export const VOICE_TOOL_HOST_BUDGET_MS = VOICE_TOOL_TIMEOUT_MS - 3_000;
export type VoiceToolWait = { waitForOwner(): void };
export const voiceToolWaitsForOwner = (name: string, args: Record<string, unknown>) =>
  name === "present_choices" ||
  name === "give_jobs" ||
  !!clientToolAddresses(name, args) ||
  (name === "app_tool_call" &&
    args.family === "workspace" &&
    args.action === "workspace.sessions.create" &&
    (args.input as { projectPath?: unknown } | undefined)?.projectPath === undefined);

/** Owner approvals raised by a running tool; their own prompt owns the wait. */
export type VoiceApprovalPort = {
  pending(requestId: string): boolean;
  subscribe(listener: () => void): () => void;
};
let approvalPort: VoiceApprovalPort | undefined;
/** Wired once by the voice UI, which may reach the notifications feature; the model may not. */
export function setVoiceApprovalPort(port: VoiceApprovalPort | undefined) {
  approvalPort = port;
}

export const getVoiceApprovalPort = () => approvalPort;

export function voiceRuntimeDeadline<T>(
  operation: (wait: VoiceToolWait) => Promise<T>,
  signal: AbortSignal,
  timeoutMs = VOICE_TOOL_TIMEOUT_MS,
  approvalRequestId?: string,
  /** Called once, when the operation first waits for an owner approval. */
  onOwnerWait?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ownerWaiting = false;
    let announced = false;
    const port = approvalRequestId ? approvalPort : undefined;
    const stopWatching = port?.subscribe(() => sync());
    const expire = () =>
      finish(() =>
        reject(
          new Error(
            "Voice operation timed out. Its outcome is unknown; read its status before retrying.",
          ),
        ),
      );
    // The deadline is suspended while an owner approval is pending, then restarts in full.
    const sync = () => {
      if (settled || ownerWaiting) return;
      if (approvalRequestId && port?.pending(approvalRequestId)) {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        if (!announced) {
          announced = true;
          onOwnerWait?.();
        }
      } else if (timer === undefined) timer = setTimeout(expire, timeoutMs);
    };
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      stopWatching?.();
      complete();
    };
    const abort = () =>
      finish(() => reject(signal.reason ?? new Error("Voice operation cancelled.")));
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    sync();
    try {
      signal.throwIfAborted();
      Promise.resolve(
        operation({
          // Only trusted UI code calls this after showing its explicit owner prompt.
          // The prompt owns its timeout; connection close/cancellation still ends this wait.
          waitForOwner: () => {
            ownerWaiting = true;
            if (!settled && timer !== undefined) clearTimeout(timer);
            timer = undefined;
          },
        }),
      ).then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(error)),
      );
    } catch (error) {
      finish(() => reject(error));
    }
  });
}
