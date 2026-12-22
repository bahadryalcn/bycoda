import { errorText } from "../../../shared/lib/errors";
import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { getPerformanceTrace, clearPerformanceTrace } from "../../../shared/lib/performanceTrace";
import {
  PERFORMANCE_TRACE_KEY,
  applyPerformanceTraceEnabled,
  loadPerformanceTraceEnabled,
  savePerformanceTraceEnabled,
} from "../../../shared/lib/performanceTraceSettings";
import { Button } from "../../../shared/ui/Button";
import { Trash2 } from "../../../shared/ui/icons";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { Group, Row, Toggle, SettingsFeedback } from "../../../shared/ui/settings";
import { loadHostStallProfiles, saveHostStallProfiles } from "../model/hostStallProfiles";

/** This computer's Host switch for saving CPU profiles when its event loop stalls. */
function HostStallProfilesRow() {
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [readError, setReadError] = useState<string>();
  const [saveError, setSaveError] = useState<{ detail: string; next: boolean }>();
  const [readAttempt, setReadAttempt] = useState(0);
  const mounted = useRef(true);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the mounted switch with the local Host setting and discard late replies when it closes.
  useEffect(() => {
    mounted.current = true;
    let active = true;
    setReadError(undefined);
    loadHostStallProfiles().then(
      (value) => {
        if (active) setEnabled(value);
      },
      (reason: unknown) => {
        if (active) setReadError(errorText(reason));
      },
    );
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [readAttempt]);
  const onChange = (next: boolean) => {
    setSaving(true);
    setSaveError(undefined);
    setReadError(undefined);
    saveHostStallProfiles(next)
      .then(
        (value) => {
          if (mounted.current) setEnabled(value);
        },
        (reason: unknown) => {
          if (mounted.current) setSaveError({ detail: errorText(reason), next });
        },
      )
      .finally(() => {
        if (mounted.current) setSaving(false);
      });
  };
  const feedback = saveError ? (
    <SettingsFeedback
      state="error"
      details={saveError.detail}
      action={{ label: t("Retry"), onClick: () => onChange(saveError.next) }}
    >
      {t("Could not confirm the Host setting.")}
    </SettingsFeedback>
  ) : readError ? (
    <SettingsFeedback
      state="error"
      details={readError}
      action={{ label: t("Retry"), onClick: () => setReadAttempt((attempt) => attempt + 1) }}
    >
      {t("Could not confirm the Host setting.")}
    </SettingsFeedback>
  ) : saving ? (
    <SettingsFeedback state="loading">{t("Saving…")}</SettingsFeedback>
  ) : undefined;
  return (
    <Row
      id="host-stall-profiles"
      label={t("Host CPU profiles")}
      descriptionVisible
      description={t(
        "Save a 30-second CPU profile to the Host log folder when the event loop stalls repeatedly. Starting a profile briefly freezes the Host.",
      )}
      feedback={feedback}
    >
      {enabled !== undefined ? (
        <Toggle label={t("Host CPU profiles")} on={enabled} disabled={saving} onChange={onChange} />
      ) : readError ? (
        // A failed read is not "off": no switch until the Host has answered.
        <span>{t("Unknown")}</span>
      ) : (
        <Skeleton inline width="2.25rem" label={t("Loading…")} />
      )}
    </Row>
  );
}

/**
 * Page-level "Restore defaults": the trace goes back to off. The mounted group follows through
 * the same storage event sibling windows use.
 */
export function restorePerformanceTraceDefault() {
  savePerformanceTraceEnabled(false);
  const saved = loadPerformanceTraceEnabled() === false;
  window.dispatchEvent(
    new StorageEvent("storage", { key: PERFORMANCE_TRACE_KEY, storageArea: localStorage }),
  );
  return saved;
}

/** Timings only: the copied JSON holds stage names, times, durations and counters. */
export function DiagnosticsGroup() {
  useLocale();
  const [enabled, setEnabled] = useState(loadPerformanceTraceEnabled);
  /** Set when the last toggle took effect in this window but could not be stored. */
  const [unsaved, setUnsaved] = useState(false);
  // One operation result at a time: Copy and Clear replace each other's message.
  const [result, setResult] = useState<"cleared" | null>(null);

  // The stored preference is shared with sibling windows: follow it, and apply it here.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to cross-window storage events for the performance trace preference.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== localStorage) return;
      if (event.key !== null && event.key !== PERFORMANCE_TRACE_KEY) return;
      const durable = loadPerformanceTraceEnabled();
      applyPerformanceTraceEnabled(durable);
      setEnabled(durable);
      setUnsaved(false);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears the transient cleared-feedback banner after 1600ms.
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 1600);
    return () => window.clearTimeout(timer);
  }, [result]);

  const onEnabled = (next: boolean) => {
    savePerformanceTraceEnabled(next);
    setEnabled(next);
    // The helper swallows storage failures, so read the stored value back: if it
    // differs the preference only holds for this window until a retry succeeds.
    setUnsaved(loadPerformanceTraceEnabled() !== next);
  };

  const traceJson = () =>
    JSON.stringify(
      { version: 1, exportedAt: new Date().toISOString(), records: getPerformanceTrace() },
      null,
      2,
    );

  const onClear = () => {
    clearPerformanceTrace();
    setResult("cleared");
  };

  return (
    <Group title={t("Diagnostics")}>
      <Row
        id="performance-trace"
        label={t("Performance trace")}
        modified={enabled}
        onReset={() => onEnabled(false)}
        description={t(
          "Record startup and rendering timings. Only durations are kept, never message text, paths or script names.",
        )}
        feedback={
          unsaved ? (
            <SettingsFeedback
              state="warning"
              action={{ label: t("Retry saving"), onClick: () => onEnabled(enabled) }}
            >
              {enabled
                ? t(
                    "Performance trace is on in this window, but the setting could not be saved. It will revert after a restart.",
                  )
                : t(
                    "Performance trace is off in this window, but the setting could not be saved. It will revert after a restart.",
                  )}
            </SettingsFeedback>
          ) : undefined
        }
      >
        <Toggle label={t("Performance trace")} on={enabled} onChange={onEnabled} />
      </Row>
      <Row
        id="performance-trace-data"
        label={t("Trace data")}
        dependsOn={enabled}
        disabledReason={t("Performance trace")}
        feedback={
          result === "cleared" ? (
            <SettingsFeedback state="success">{t("Cleared")}</SettingsFeedback>
          ) : undefined
        }
      >
        <CopyButton
          size="sm"
          className="shrink-0"
          label={t("Copy trace")}
          text={traceJson}
          onClick={() => setResult(null)}
        />
        <Button
          size="sm"
          className="shrink-0"
          startIcon={<Trash2 strokeWidth={1.5} aria-hidden />}
          onClick={onClear}
        >
          {t("Clear")}
        </Button>
      </Row>
      <HostStallProfilesRow />
    </Group>
  );
}
