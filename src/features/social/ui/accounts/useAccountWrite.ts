import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { useSocialPending } from "../../hooks/useSocialPending";

/**
 * One write at a time for a settings card: which action is pending and the last failed write.
 * `failureTitle` is the translated `failure` title (empty when nothing failed, or when the machine
 * connection failure is already shown centrally); `details` is the Host's own text when it gave
 * one. Render both: `<InlineError details={details}>{failureTitle}</InlineError>`. `setError` replaces
 * the title with a caller-owned sentence and drops the details. An action pressed while another one
 * is saving is not made, and `failureTitle` says so; pressing the same action twice is ignored.
 */
export function useAccountWrite(failure: string) {
  const pending = useSocialPending();
  const [state, setState] = useState<{ error: string; details?: string }>({
    error: "",
  });
  const setError = (error: string) => setState({ error });
  const write = async <T>(key: string, work: () => Promise<T>): Promise<T | undefined> => {
    const running = pending.running();
    if (running !== undefined) {
      if (running !== key)
        setError(t("Another change was still being saved, so this one was not made. Try again."));
      return undefined;
    }
    setState({ error: "" });
    try {
      return await pending.run(key, work);
    } catch (cause) {
      const raw =
        cause instanceof Error && cause.message
          ? presentRemoteError(cause, { explicit: true })
          : undefined;
      setState({ error: raw === "" ? "" : failure, details: raw || undefined });
      return undefined;
    }
  };
  return {
    failureTitle: state.error,
    details: state.details,
    setError,
    is: pending.is,
    write,
  };
}
