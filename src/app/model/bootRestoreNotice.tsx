import { createElement, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useT } from "../../shared/i18n";
import { useConfirm } from "../../shared/ui/ConfirmDialog";
import { Toast } from "../../shared/ui/ToastRegion";

interface BootRestoreActions {
  /** One more read of the saved layout; true when it can be read now. */
  canRead: () => Promise<boolean>;
  /** The person chose to work in the seed layout. */
  startFresh: () => void;
  /** Optional signal fired when the local Host comes online so tabs can restore automatically. */
  subscribeRecovery?: (listener: () => void) => () => void;
  /** Reload hook for tests; defaults to reloading the window. */
  reload?: () => void;
}

function defaultReload(): void {
  window.location.reload();
}

function BootRestoreNotice({
  canRead,
  startFresh,
  subscribeRecovery,
  reload = defaultReload,
  onClose,
}: BootRestoreActions & { onClose: () => void }) {
  const t = useT();
  const { confirm, dialog } = useConfirm();
  const [pending, setPending] = useState(false);
  const [stillFailing, setStillFailing] = useState(false);
  const closedRef = useRef(false);
  const confirmingRef = useRef(false);
  const checkingRef = useRef(false);
  const close = () => {
    closedRef.current = true;
    onClose();
  };
  const retry = async () => {
    if (pending || checkingRef.current) return;
    setPending(true);
    checkingRef.current = true;
    try {
      const readable = await canRead();
      if (readable && !closedRef.current) {
        // A fresh start reads the saved layout again, before anything is saved.
        reload();
        return;
      }
      if (!closedRef.current) setStillFailing(true);
    } finally {
      checkingRef.current = false;
      if (!closedRef.current) setPending(false);
    }
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to local Host recovery events while the notice is mounted so saved tabs restore automatically
  useEffect(() => {
    if (!subscribeRecovery) return;
    let active = true;
    const unsubscribe = subscribeRecovery(() => {
      if (!active || closedRef.current || confirmingRef.current || checkingRef.current) return;
      checkingRef.current = true;
      void canRead()
        .then((readable) => {
          if (readable && active && !closedRef.current && !confirmingRef.current) {
            reload();
          }
        })
        .catch(() => {})
        .finally(() => {
          checkingRef.current = false;
        });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [canRead, reload, subscribeRecovery]);
  // Starting fresh lets this window save over the layout it could not read, so it is confirmed.
  const confirmStartFresh = async () => {
    confirmingRef.current = true;
    try {
      const accepted = await confirm({
        title: t("Replace your saved layout?"),
        message: null,
        consequences: [
          {
            tone: "danger",
            content: t("Your saved tabs and layout cannot be recovered once this window saves."),
          },
        ],
        confirmLabel: t("Start fresh"),
      });
      if (!accepted) return;
      startFresh();
      close();
    } finally {
      confirmingRef.current = false;
    }
  };
  return (
    <>
      <Toast
        tone="warning"
        title={t("Could not restore your tabs")}
        message={stillFailing ? t("The saved layout is still unreadable.") : undefined}
        durationMs={null}
        action={{ label: t("Retry"), onClick: () => void retry(), pending }}
        actions={[
          {
            label: t("Start fresh"),
            disabled: pending,
            onClick: () => void confirmStartFresh(),
          },
        ]}
        onDismiss={close}
      />
      {dialog}
    </>
  );
}

/** Mounted on its own: it must show even when the workspace itself is not up yet. */
export function showBootRestoreNotice(actions: BootRestoreActions): () => void {
  if (typeof document === "undefined") return () => {};
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let unmounted = false;
  const close = () => {
    if (unmounted) return;
    unmounted = true;
    queueMicrotask(() => {
      root.unmount();
      host.remove();
    });
  };
  root.render(createElement(BootRestoreNotice, { ...actions, onClose: close }));
  return close;
}
