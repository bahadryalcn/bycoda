export { useDiagnostics } from "./hooks/useDiagnostics";
export { CrashReportNotice } from "./ui/CrashReportNotice";
export { DiagnosticsSharingSetting } from "./ui/DiagnosticsSharingSetting";
export { diagnosticResultText } from "./ui/diagnosticsCopy";
export { recordHostConnection, recordNavigation, traceHostRpc } from "./model/breadcrumbs";
export { recordUiLog } from "./public/uiLog";
export type * as uiLogApi from "./public/uiLog";
export type * as breadcrumbsApi from "./public/breadcrumbs";
export type { EnvironmentFacts } from "./model/diagnosticsEnvironment";
export { sendDiagnosticLogs } from "./model/diagnosticsService";
export {
  getDiagnosticsMode,
  getDecidedDiagnosticsMode,
  setDiagnosticsMode,
  subscribeDiagnosticsConsent,
  type DiagnosticsMode,
} from "./model/diagnosticsConsent";
export type {
  DiagnosticSendStatus,
  DiagnosticsDeps,
  DiagnosticsIdentity,
} from "./model/diagnosticsReport";
