import { useEffect } from "react";
import { currentWindowLabel } from "../../../platform/tauri/listenWindow";
import { tauriDiagnosticsNative } from "../model/diagnosticsNative";
import type { DiagnosticsDeps } from "../model/diagnosticsReport";
import { startDiagnostics } from "../model/diagnosticsService";
import { installUiLogBuffer, setUiLogSink } from "../model/uiLogBuffer";
import { createUiLogFile } from "../model/uiLogFile";
import { startRendererStallLog } from "../model/rendererStallLog";

/**
 * Starts the UI log buffer and the crash/periodic scheduler for this window; in the desktop
 * shell UI warnings and errors are also written to the local log file. Reporting is inert
 * outside the desktop shell, in builds without accounts and while the consent is off.
 */
export function useDiagnostics(env: Omit<DiagnosticsDeps, "native">): void {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the environment functions are stable module references; the effect runs once per window.
  useEffect(() => {
    installUiLogBuffer();
    const { available, writeUiLog } = tauriDiagnosticsNative;
    let stopStalls: (() => void) | undefined;
    if (available && writeUiLog) {
      setUiLogSink(createUiLogFile(writeUiLog));
      try {
        if (currentWindowLabel() === "main") stopStalls = startRendererStallLog();
      } catch {
        // Window identity may be unavailable during setup. Regular diagnostics still run.
      }
    }
    const stopDiagnostics = startDiagnostics({ ...env, native: tauriDiagnosticsNative });
    return () => {
      stopStalls?.();
      stopDiagnostics();
    };
  }, []);
}
