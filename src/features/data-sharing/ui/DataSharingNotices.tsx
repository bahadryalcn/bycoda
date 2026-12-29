import { useState, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Toast } from "../../../shared/ui/ToastRegion";
import {
  dataTransfers,
  type CrashOrigin,
  type SharingKind,
  type SharingMode,
} from "../model/transfers";
import { SharingDetailsView, sharingTitle } from "./SharingDetailsView";

function sharingNoticeTitle(kind: SharingKind, crashOrigin?: CrashOrigin) {
  if (kind === "diagnostics" && crashOrigin === "app") return t("Bycoda closed unexpectedly");
  if (kind === "diagnostics" && crashOrigin === "host")
    return t("The Bycoda background service closed unexpectedly");
  return t("Approve data sharing");
}

function sharingPurpose(kind: SharingKind, crashOrigin?: CrashOrigin) {
  switch (kind) {
    case "diagnostics":
      if (crashOrigin === "app") {
        return t(
          "Bycoda closed unexpectedly. You can inspect the redacted crash report before sending it.",
        );
      }
      if (crashOrigin === "host") {
        return t(
          "The Bycoda background service closed unexpectedly. You can inspect the redacted crash report before sending it.",
        );
      }
      return t(
        "We use error logs only to understand problems and improve Bycoda. You can inspect the report before sending it.",
      );
    case "activity":
      return t("Sync daily active minutes to your Bycoda account.");
    case "statistics":
      return t("These statistics help Bycoda understand how many installations use each version.");
    case "tokens":
      return t("These totals help Bycoda understand aggregate token usage and estimated costs.");
  }
}

export function DataSharingNotices() {
  useLocale();
  const pending = useSyncExternalStore(dataTransfers.subscribe, dataTransfers.pending);
  const [openedId, setOpenedId] = useState<number | null>(null);
  const [failedSaveId, setFailedSaveId] = useState<number | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const openPending = pending && openedId === pending.id ? pending : null;
  const isActivityReview = openPending?.kind === "activity";
  const close = () => {
    setMenuAnchor(null);
    setOpenedId(null);
    setFailedSaveId(null);
  };
  // An answer moves the open details on to the next queued request, so one review answers every
  // request waiting at that moment and the notice closes with the last one.
  const answer = (decide: () => void) => {
    decide();
    const next = dataTransfers.pending();
    if (!next) {
      close();
      return;
    }
    setMenuAnchor(null);
    setFailedSaveId(null);
    setOpenedId(next.id);
  };
  // Always send and Never send persist the category's mode before deciding this transfer.
  const saveMode = (mode: Extract<SharingMode, "auto" | "off">) => {
    if (!openPending) return;
    if (!openPending.save(mode)) {
      setFailedSaveId(openPending.id);
      return;
    }
    answer(() => openPending.decide(mode === "auto"));
  };
  return (
    <>
      {pending && (
        <Toast
          key={`pending-${pending.id}`}
          tone="info"
          title={sharingNoticeTitle(pending.kind, pending.crashOrigin)}
          message={sharingTitle(pending.kind, pending.crashOrigin)}
          durationMs={null}
          action={{
            label: t("Details"),
            onClick: () => setOpenedId(pending.id),
          }}
          onDismiss={() => pending.decide(false, "user")}
        />
      )}
      {openPending && (
        <Modal
          key={`details-${openPending.id}`}
          title={sharingTitle(openPending.kind, openPending.crashOrigin)}
          description={sharingPurpose(openPending.kind, openPending.crashOrigin)}
          onClose={close}
          initialFocus="summary"
          size="md"
          fitViewport
          footer={
            <ModalActions
              start={
                isActivityReview && (
                  <>
                    <Button
                      variant="ghost"
                      aria-haspopup="menu"
                      aria-expanded={menuAnchor !== null}
                      onClick={(event) => setMenuAnchor(menuAnchor ? null : event.currentTarget)}
                    >
                      {t("More options")}
                    </Button>
                    {menuAnchor && (
                      <DropdownMenu
                        anchor={menuAnchor}
                        label={t("More options")}
                        side="top"
                        align="start"
                        items={[
                          { kind: "item", id: "later", label: t("Not today") },
                          { kind: "item", id: "never", label: t("Never send") },
                        ]}
                        onClose={() => setMenuAnchor(null)}
                        onPick={(id) => {
                          if (id === "never") saveMode("off");
                          if (id === "later") answer(() => openPending.decide(false, "user"));
                        }}
                      />
                    )}
                  </>
                )
              }
            >
              {!isActivityReview && (
                <Button
                  variant="ghost"
                  onClick={() => answer(() => openPending.decide(false, "user"))}
                >
                  {t("Do not send")}
                </Button>
              )}
              <Button
                variant="secondary"
                onClick={() => answer(() => openPending.decide(true, "user"))}
              >
                {t("Send once")}
              </Button>
              {openPending.allowToday && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    if (!openPending.allowToday?.()) {
                      setFailedSaveId(openPending.id);
                      return;
                    }
                    answer(() => openPending.decide(true));
                  }}
                >
                  {t("Send for today")}
                </Button>
              )}
              <Button variant="primary" onClick={() => saveMode("auto")}>
                {t("Always send")}
              </Button>
            </ModalActions>
          }
        >
          <div className="grid gap-4">
            {failedSaveId === openPending.id && (
              <InlineError>{t("Could not save changes")}</InlineError>
            )}
            <SharingDetailsView {...openPending} />
          </div>
        </Modal>
      )}
    </>
  );
}
