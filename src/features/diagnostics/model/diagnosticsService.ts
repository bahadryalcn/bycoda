import {
  sendDiagnosticReport,
  type DiagnosticRequest,
  type DiagnosticSendStatus,
  type DiagnosticsDeps,
} from "./diagnosticsReport";
import { createDiagnosticsScheduler } from "./diagnosticsScheduler";
import { getDiagnosticsMode } from "./diagnosticsConsent";

let deps: DiagnosticsDeps | null = null;

/**
 * Wires the account platform in and returns the stop function of the scheduler it starts. The
 * app layer calls it once per window; this feature never imports `features/account`, and the
 * account feature reaches this one only through its index.
 */
export function startDiagnostics(next: DiagnosticsDeps): () => void {
  deps = next;
  const stop = createDiagnosticsScheduler(next).start();
  return () => {
    stop();
    if (deps === next) deps = null;
  };
}

/** Uploads a report now (manual button, feedback tick). Consent is the user's click. */
export async function sendDiagnosticLogs(
  request: DiagnosticRequest,
): Promise<DiagnosticSendStatus> {
  if (!deps) return "not-configured";
  if (deps.review && getDiagnosticsMode() === "off") return "declined";
  return sendDiagnosticReport(deps, request);
}
