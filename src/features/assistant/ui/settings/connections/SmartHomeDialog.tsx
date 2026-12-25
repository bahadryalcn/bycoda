import { useRef, useState, type KeyboardEvent } from "react";
import { t } from "../../../../../shared/i18n";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import type {
  SmartHomeConnectionStatus,
  SmartHomeTestResult,
} from "../../../../../shared/model/host-contracts/smart-home";
import { Button } from "../../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../../shared/ui/Modal";
import { PasswordField } from "../../../../../shared/ui/PasswordField";
import { TextField } from "../../../../../shared/ui/TextField";
import {
  describeRemoteError,
  type RemoteErrorView,
} from "../../../../connections/public/remoteFailure";
import type { ConnectionsClient } from "../../../model/connectionsClient";
import { smartHomeFailureText } from "./smartHomeText";
import styles from "./connections.module.css";

function parseAddress(value: string): URL | null {
  if (!/^https?:\/\//i.test(value.trim()) || !URL.canParse(value.trim())) return null;
  return new URL(value.trim());
}

/**
 * Home Assistant's address and token. The token is read from its input when sent and never kept.
 * The Host tests both before anything is saved. A saved token stays with the server it was
 * entered for: another server asks for its own.
 */
export function SmartHomeDialog({
  client,
  status,
  onSaved,
  onUncertain,
  onClose,
}: {
  client: ConnectionsClient;
  status: SmartHomeConnectionStatus;
  onSaved: (status: SmartHomeConnectionStatus, tested: SmartHomeTestResult) => void;
  /** The reply was lost; the connection may have been saved. */
  onUncertain: () => void;
  onClose: () => void;
}) {
  const [baseUrl, setBaseUrl] = useState(status.baseUrl ?? "");
  const [errors, setErrors] = useState<{ baseUrl?: string; token?: string }>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<SmartHomeTestResult | null>(null);
  const [problem, setProblem] = useState<RemoteErrorView | null>(null);
  const token = useRef<HTMLInputElement>(null);
  const address = parseAddress(baseUrl);
  const keepsToken = status.tokenSaved && address?.origin === status.origin;

  async function save(connection: { baseUrl: string; token?: string }) {
    const tested = await client.testSmartHome(connection);
    if (!tested.ok) return setFailure(tested);
    onSaved(await client.saveSmartHome(connection), tested);
  }

  function submit() {
    if (saving) return;
    const typed = token.current?.value.trim() ?? "";
    const next = {
      baseUrl: address ? undefined : smartHomeFailureText("invalid_url"),
      token: typed || keepsToken ? undefined : t("Enter the access token."),
    };
    setErrors(next);
    setFailure(null);
    setProblem(null);
    if (next.baseUrl || next.token) return;
    setSaving(true);
    save({ baseUrl: baseUrl.trim(), ...(typed ? { token: typed } : {}) }).then(
      () => setSaving(false),
      (cause: unknown) => {
        setSaving(false);
        setProblem(describeRemoteError(cause));
        onUncertain();
      },
    );
  }

  const submitOnEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || isImeComposition(event.nativeEvent)) return;
    event.preventDefault();
    submit();
  };

  return (
    <Modal
      title={t("Connect Home Assistant")}
      size="md"
      onClose={onClose}
      closeDisabled={saving}
      footer={
        <ModalActions>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            loadingLabel={t("Saving and testing…")}
            onClick={submit}
          >
            {t("Save and test connection")}
          </Button>
        </ModalActions>
      }
    >
      <div className={styles.form}>
        <TextField
          label={t("Address")}
          value={baseUrl}
          placeholder="http://homeassistant.local:8123"
          error={errors.baseUrl}
          disabled={saving}
          autoComplete="off"
          spellCheck={false}
          maxLength={2048}
          onChange={(event) => {
            setBaseUrl(event.currentTarget.value);
            setErrors({});
          }}
          onKeyDown={submitOnEnter}
        />
        {address?.protocol === "http:" ? (
          <InlineMessage tone="warning">
            {t("Plain http is not encrypted. Use it only for an address inside your home network.")}
          </InlineMessage>
        ) : null}
        <PasswordField
          ref={token}
          label={t("Access token")}
          description={t(
            "In Home Assistant, open your profile, Security, and create a long-lived access token.",
          )}
          descriptionVisible
          placeholder={keepsToken ? t("Leave empty to keep the saved token") : undefined}
          error={errors.token}
          disabled={saving}
          autoComplete="off"
          spellCheck={false}
          maxLength={2048}
          onKeyDown={submitOnEnter}
        />
        {failure ? (
          <InlineError>
            {smartHomeFailureText(failure.errorCode)} {t("Nothing was saved.")}
          </InlineError>
        ) : null}
        {problem ? <InlineError details={problem.details}>{problem.message}</InlineError> : null}
      </div>
    </Modal>
  );
}
