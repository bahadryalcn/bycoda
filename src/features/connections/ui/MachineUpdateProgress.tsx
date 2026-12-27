import { useState, useSyncExternalStore } from "react";
import { formatNumber, useT } from "../../../shared/i18n";
import { openSettingsSection } from "../../settings/public/settingsLink";
import { Button } from "../../../shared/ui/Button";
import { ArrowDownCircle } from "../../../shared/ui/icons";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Spinner } from "../../../shared/ui/Spinner";
import { isBundledHostUpgradeActive, useBundledHostStatus } from "../model/bundledHostStatus";
import { localHostVersionMismatch } from "../model/localHostNotice";
import {
  dismissMachineUpdates,
  readMachineUpdates,
  retryMachineUpdate,
  subscribeMachineUpdates,
  type MachineUpdate,
  type MachineUpdateState,
} from "../model/machineUpdates";
import { MachineUpdateList, type MachineUpdateItem } from "./MachineUpdateList";

/**
 * Footer action while the computers of an app update are brought to its version, and its dialog.
 * It is gone when nothing runs or failed: a computer that is off updates quietly on its return.
 */
export function MachineUpdateProgress({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const updates = useSyncExternalStore(subscribeMachineUpdates, readMachineUpdates);
  const running = updates.some(({ state }) => state === "waiting" || state === "updating");
  const failed = updates.some(({ state }) => state === "failed");
  if (!running && !failed && !open) return null;

  const done = updates.filter(({ state }) => state === "updated").length;
  const label = running
    ? t("Updating computers {p0}/{p1}", {
        p0: formatNumber(done),
        p1: formatNumber(updates.length),
      })
    : failed
      ? t("Update failed")
      : t("Computers updated");
  return (
    <>
      <Button
        {...(compact ? { iconOnly: true as const, label } : { label })}
        revealLabel={!compact}
        startIcon={
          running ? (
            <Spinner size="md" className="shrink-0" />
          ) : (
            <ArrowDownCircle className="icon-md shrink-0" strokeWidth={1.5} aria-hidden />
          )
        }
        variant="ghost"
        tone={failed && !running ? "warning" : "neutral"}
        motion="none"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="min-w-0"
      >
        {compact ? undefined : label}
      </Button>
      {open ? (
        <MachineUpdateDialog updates={updates} running={running} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function MachineUpdateDialog({
  updates,
  running,
  onClose,
}: {
  updates: readonly MachineUpdate[];
  running: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const bundled = useBundledHostStatus();
  const status: Record<MachineUpdateState, string> = {
    waiting: t("Waiting"),
    updating: t("Updating…"),
    updated: t("Updated"),
    offline: t("Updates when it is back"),
    failed: t("Failed"),
  };
  // Its own prompt offers the way out when this computer's Host could not be replaced.
  const local: MachineUpdateState = isBundledHostUpgradeActive(bundled)
    ? "updating"
    : localHostVersionMismatch(bundled)
      ? "failed"
      : "updated";
  const items: MachineUpdateItem[] = [
    {
      id: "this-computer",
      name: "",
      local: true,
      state: local,
      status: status[local],
    },
    ...updates.map(({ environmentId, name, state, error, needsSignIn }) => ({
      id: environmentId,
      name,
      local: false,
      state,
      status: needsSignIn ? t("Needs sign-in") : status[state],
      // What to do about a sign-in is already said; only another cause needs its own text.
      extra: error && !needsSignIn ? <ErrorDetails title={name} detail={error} /> : undefined,
    })),
  ];
  const failures = updates.filter(({ state }) => state === "failed");
  const retryable = failures.filter(({ needsSignIn }) => !needsSignIn);
  const title = running
    ? t("Updating your computers")
    : failures.length === 1
      ? t("{p0} was not updated", { p0: failures[0].name })
      : failures.length
        ? t("Some computers were not updated")
        : t("Computers updated");
  return (
    <Modal
      title={title}
      size="sm"
      onClose={onClose}
      footer={
        failures.length && !running ? (
          <ModalActions>
            <Button
              variant="ghost"
              onClick={() => {
                dismissMachineUpdates();
                onClose();
              }}
            >
              {t("Dismiss")}
            </Button>
            {retryable.length ? (
              <Button
                variant="primary"
                onClick={() =>
                  retryable.forEach(({ environmentId }) => retryMachineUpdate(environmentId))
                }
              >
                {t("Try again")}
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => {
                  onClose();
                  openSettingsSection("connections");
                }}
              >
                {t("Open {p0}", { p0: t("Devices & sharing") })}
              </Button>
            )}
          </ModalActions>
        ) : undefined
      }
    >
      <MachineUpdateList items={items} />
    </Modal>
  );
}
