import { useId, useState, useSyncExternalStore, type FormEvent } from "react";
import { DIAGNOSTIC_RETENTION_DAYS } from "@bycoda/account-contracts";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Select } from "../../../shared/ui/Select";
import { Row, SettingsFeedback } from "../../../shared/ui/settings";
import { TextField } from "../../../shared/ui/TextField";
import {
  getDiagnosticsMode,
  setDiagnosticsMode,
  subscribeDiagnosticsConsent,
  type DiagnosticsMode,
} from "../model/diagnosticsConsent";
import type { DiagnosticSendStatus } from "../model/diagnosticsReport";
import { sendDiagnosticLogs } from "../model/diagnosticsService";
import { diagnosticResultText } from "./diagnosticsCopy";

const NOTE_MAX = 2000;

/**
 * The Settings → Privacy row for diagnostic sharing: the mode, manual report review with an
 * optional note, and one info tooltip with what is sent, retention and the current mode.
 */
export function DiagnosticsSharingSetting() {
  useLocale();
  const formId = useId();
  const mode = useSyncExternalStore(subscribeDiagnosticsConsent, getDiagnosticsMode);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DiagnosticSendStatus | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  const openDialog = () => {
    setNote("");
    setDialogOpen(true);
  };

  const closeDialog = () => {
    setDialogOpen(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const submittedNote = note;
    setDialogOpen(false);
    setBusy(true);
    setResult(null);
    try {
      const outcome = await sendDiagnosticLogs({ trigger: "manual", note: submittedNote });
      if (outcome !== "sent") setResult(outcome);
    } catch {
      setResult("failed");
    } finally {
      setBusy(false);
    }
  };

  const modeHelp =
    mode === "off"
      ? t("Nothing is sent. Pick a mode to review and share a report.")
      : mode === "auto"
        ? t("After a crash they are sent automatically, and once a week.")
        : t("Every report requires approval.");
  return (
    <Row
      id="diagnostic-logs"
      label={t("Share diagnostic logs")}
      controlWidth="fill"
      description={`${t(
        "Diagnostic logs are the app and Host logs, with secrets, e-mail addresses and your user name removed on this computer. They never include your conversations, prompts or code. They are kept {p0} days.",
        { p0: DIAGNOSTIC_RETENTION_DAYS },
      )} ${modeHelp}`}
      feedback={
        saveFailed ? (
          <SettingsFeedback state="error">{t("Could not save changes")}</SettingsFeedback>
        ) : result ? (
          <SettingsFeedback
            state={result === "sent" ? "success" : result === "declined" ? "info" : "error"}
          >
            {diagnosticResultText(result)}
          </SettingsFeedback>
        ) : undefined
      }
    >
      <Select
        hideLabel
        label={t("Share diagnostic logs")}
        value={mode}
        onValueChange={(value) => setSaveFailed(!setDiagnosticsMode(value as DiagnosticsMode))}
        options={[
          { value: "off", label: t("Do not send") },
          { value: "ask", label: t("Ask every time") },
          { value: "auto", label: t("Send every time") },
        ]}
      />
      <Button
        variant="secondary"
        size="sm"
        className="shrink-0"
        loading={busy}
        disabled={mode === "off"}
        disabledReason={t("Choose a diagnostic sharing mode to review a report.")}
        onClick={openDialog}
      >
        {t("Send logs now")}
      </Button>
      {dialogOpen ? (
        <Modal
          size="sm"
          title={t("Send logs now")}
          description={t("Help us fix crashes by sending redacted app logs.")}
          onClose={closeDialog}
          footer={
            <ModalActions>
              <Button type="button" size="sm" variant="ghost" onClick={closeDialog}>
                {t("Cancel")}
              </Button>
              <Button type="submit" size="sm" form={formId} variant="primary">
                {t("Review report")}
              </Button>
            </ModalActions>
          }
        >
          <form id={formId} onSubmit={(event) => void submit(event)}>
            <TextField
              label={t("What went wrong? (optional)")}
              value={note}
              maxLength={NOTE_MAX}
              autoFocus
              onChange={(event) => setNote(event.target.value)}
            />
          </form>
        </Modal>
      ) : null}
    </Row>
  );
}
