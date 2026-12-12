import { useDeferredValue, useState } from "react";
import { usePendingDialogDismiss } from "../../../shared/hooks/usePendingDialogDismiss";

/** Keep the Suspense boundary mounted. Its lazy child opens in the deferred
 * render, so the trigger can show progress without mounting a temporary dialog. */
export function useDeferredGitDialog<T extends string | true>() {
  const [requested, request] = useState<T | null>(null);
  const ready = useDeferredValue(requested);
  const pending = requested !== null && requested !== ready;

  usePendingDialogDismiss(pending, () => request(null));
  return { request, pending: pending ? requested : null, open: pending ? null : requested };
}
