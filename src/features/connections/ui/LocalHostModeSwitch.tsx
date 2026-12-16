import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Row } from "../../../shared/ui/settings";
import { Switch } from "../../../shared/ui/Switch";
import { Text } from "../../../shared/ui/Text";
import { hostModeSwitchView, useHostLifecycleMode } from "../model/hostLifecycleMode";
import { hostRestartConsequences } from "./hostRestartConsequences";

/**
 * The "This computer" row's switch: keep the local Host running when bycoda is closed. While
 * running sessions block a change it shows the pending change, which applies when idle;
 * "Switch now" interrupts them after a confirmation.
 */
export function LocalHostModeSwitch({ variant = "inline" }: { variant?: "inline" | "row" } = {}) {
  useLocale();
  const { status, switching, failure, apply } = useHostLifecycleMode();
  const { confirm, dialog } = useConfirm();
  if (!status) return null;
  const view = hostModeSwitchView(status);
  const rawError = failure ?? view.lastError;
  const switchNow = async () => {
    if (!view.pending) return;
    const approved = await confirm({
      title: t("Switch this computer's host now?"),
      message: t("The host restarts to apply the change."),
      consequences: hostRestartConsequences(),
      confirmLabel: t("Stop and switch"),
      danger: true,
    });
    if (approved) await apply(view.pending, true);
  };
  const label = t("Keep this computer reachable when bycoda is closed");
  const checked = view.pending ? view.pending === "service" : view.checked;
  const disabled = view.unsupported || switching;
  const infoContent = (
    <>
      <Text as="p">
        {t(
          "Your phone and other computers can reach this computer's projects while bycoda is closed, and automations keep running. When off, this computer's host starts and stops with bycoda.",
        )}
      </Text>
      {view.unsupported ? (
        <Text as="p" tone="muted" className="mbs-2">
          {t("Update this computer's Host to change this.")}
        </Text>
      ) : null}
    </>
  );
  const statusLine =
    switching || view.pending ? (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        {switching ? (
          <LoadingText tone="muted">{t("Switching…")}</LoadingText>
        ) : (
          <Text tone="muted" as="span">
            {view.pending === "service"
              ? t("Turning on when running sessions finish")
              : t("Turning off when running sessions finish")}
          </Text>
        )}
        {!switching ? (
          <Button variant="link" size="sm" onClick={() => void switchNow()}>
            {t("Switch now")}
          </Button>
        ) : null}
      </div>
    ) : null;
  const errorLine = rawError ? (
    <InlineError details={rawError}>
      {t("Could not change how this computer runs the host.")}
    </InlineError>
  ) : view.mismatchNotice ? (
    <InlineMessage tone="danger">{view.mismatchNotice}</InlineMessage>
  ) : null;

  if (variant === "row") {
    const feedback =
      statusLine || errorLine ? (
        <div className="flex min-w-0 flex-col gap-1">
          {statusLine}
          {errorLine}
        </div>
      ) : undefined;
    return (
      <>
        <Row
          label={label}
          info={
            <InfoPopover label={t("About keeping this computer reachable")}>
              {infoContent}
            </InfoPopover>
          }
          disabled={disabled}
          disabledReason={
            view.unsupported
              ? t("Update this computer's Host to change this.")
              : switching
                ? t("Switching…")
                : undefined
          }
          feedback={feedback}
        >
          <Switch
            aria-label={label}
            checked={checked}
            disabled={disabled}
            onCheckedChange={(on) => void apply(on ? "service" : "app", false)}
          />
        </Row>
        {dialog}
      </>
    );
  }

  return (
    <div className="mbs-1 flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Switch
          label={label}
          checked={checked}
          disabled={disabled}
          onCheckedChange={(on) => void apply(on ? "service" : "app", false)}
        />
        <InfoPopover label={t("About keeping this computer reachable")} className="shrink-0">
          {infoContent}
        </InfoPopover>
      </div>
      {/* One status line: switching, or the change waiting for idle with its way to force it. */}
      {statusLine}
      {errorLine}
      {dialog}
    </div>
  );
}
