import { useLayoutEffect, useEffectEvent } from "react";

/** Let the user move on before a lazy dialog mounts and takes over dismissal. */
export function usePendingDialogDismiss(pending: boolean, onDismiss: () => void) {
  const cancel = useEffectEvent(onDismiss);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listen for Escape and changes of focus or pointer target only while the dialog is pending.
  useLayoutEffect(() => {
    if (!pending) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    const leave = () => cancel();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", leave, true);
    window.addEventListener("focusin", leave, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", leave, true);
      window.removeEventListener("focusin", leave, true);
    };
  }, [pending]);
}
