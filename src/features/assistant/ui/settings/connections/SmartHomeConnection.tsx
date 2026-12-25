import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import type {
  SmartHomeConnectionStatus,
  SmartHomeTestResult,
} from "../../../../../shared/model/host-contracts/smart-home";
import { Button } from "../../../../../shared/ui/Button";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { Trash2 } from "../../../../../shared/ui/icons";
import { Row } from "../../../../../shared/ui/settings";
import {
  describeRemoteError,
  type RemoteErrorView,
} from "../../../../connections/public/remoteFailure";
import type { ConnectionsClient } from "../../../model/connectionsClient";
import { ConnectionState } from "./ConnectionState";
import { EverydayDevicesDialog } from "./EverydayDevicesDialog";
import { SmartHomeDialog } from "./SmartHomeDialog";
import { areasMissingText, insecureHttpText, smartHomeFailureText } from "./smartHomeText";
import type { HostResource } from "./useHostResource";
import styles from "./connections.module.css";

/** The one Home Assistant connection: address, last test, change and removal. */
export function SmartHomeConnection({
  client,
  resource,
}: {
  client: ConnectionsClient;
  resource: HostResource<SmartHomeConnectionStatus>;
}) {
  const [editing, setEditing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<SmartHomeTestResult | null>(null);
  const [problem, setProblem] = useState<RemoteErrorView | null>(null);
  const { confirm, dialog } = useConfirm();
  const status = resource.data;
  const usable = status !== null && !resource.outdated;
  const saved = usable && Boolean(status.baseUrl);

  function test() {
    setTesting(true);
    setProblem(null);
    client.testSmartHome().then(
      (reply) => {
        setTesting(false);
        setResult(reply);
      },
      (cause: unknown) => {
        setTesting(false);
        setResult(null);
        setProblem(describeRemoteError(cause));
      },
    );
  }

  const connection = (
    <Row
      label={t("Smart home")}
      description={
        saved
          ? `Home Assistant · ${status.baseUrl}`
          : t("Connect Home Assistant so the assistant can check and control your devices.")
      }
      stacked={!usable}
      controlWidth="wide"
      feedback={
        usable ? (
          <>
            {status.warnings.includes("insecure_public_http") ? (
              <InlineMessage tone="warning">{insecureHttpText()}</InlineMessage>
            ) : null}
            {saved && !status.tokenSaved ? (
              <InlineError live="polite">
                {t("The access token is missing. Enter it again.")}
              </InlineError>
            ) : null}
            {result?.ok && result.areasAvailable === false ? (
              <InlineMessage tone="warning">{areasMissingText()}</InlineMessage>
            ) : null}
            {result && !result.ok ? (
              <InlineError>{smartHomeFailureText(result.errorCode)}</InlineError>
            ) : null}
            {problem ? (
              <InlineError details={problem.details}>{problem.message}</InlineError>
            ) : null}
          </>
        ) : undefined
      }
    >
      {!usable || resource.problem ? <ConnectionState resource={resource} /> : null}
      {saved ? (
        <div className={styles.actions}>
          {result?.ok ? (
            <StatusText tone="done">
              {result.locationName
                ? t("Connected to {p0}", { p0: result.locationName })
                : t("Connected")}
            </StatusText>
          ) : result ? (
            <StatusText tone="failed">{t("Not connected")}</StatusText>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t("Test {p0}", { p0: "Home Assistant" })}
            loading={testing}
            onClick={test}
          >
            {t("Test")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={testing}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={() => setEditing(true)}
          >
            {t("Edit")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Remove {p0}", { p0: "Home Assistant" })}
            startIcon={<Trash2 className="icon-sm" />}
            disabled={testing}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={() =>
              void confirm({
                title: t("Remove Home Assistant?"),
                message: t(
                  "The assistant can no longer see or control your devices. The saved access token is deleted from this computer.",
                ),
                confirmLabel: t("Remove"),
                pendingLabel: t("Removing…"),
                onConfirm: async () => {
                  resource.set(await client.removeSmartHome());
                  setResult(null);
                  setProblem(null);
                },
              })
            }
          />
        </div>
      ) : usable ? (
        <Button type="button" size="sm" onClick={() => setEditing(true)}>
          {t("Connect")}
        </Button>
      ) : null}
      {editing && status ? (
        <SmartHomeDialog
          client={client}
          status={status}
          onSaved={(next, tested) => {
            resource.set(next);
            setResult(tested);
            setProblem(null);
            setEditing(false);
          }}
          onUncertain={resource.reload}
          onClose={() => setEditing(false)}
        />
      ) : null}
      {dialog}
    </Row>
  );
  return (
    <>
      {connection}
      {saved && status.tokenSaved ? (
        <Row
          label={t("Everyday devices")}
          description={t(
            "Marked devices run without a question in Full access. The others ask every time.",
          )}
        >
          <Button type="button" size="sm" onClick={() => setChoosing(true)}>
            {t("Choose devices")}
          </Button>
          {choosing ? (
            <EverydayDevicesDialog client={client} onClose={() => setChoosing(false)} />
          ) : null}
        </Row>
      ) : null}
    </>
  );
}
