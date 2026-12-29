import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { sanitizeConnectionError } from "../../connections/model/remoteConnection";
import { localizeSyncError } from "../../connections/model/syncSummary";

/** Refusals that clear once another window lets go of a sync cycle. */
function isOwnerBusy(error: unknown): boolean {
  const message = String(error);
  return message.includes("SYNC_OWNER_HELD") || message.includes("NATIVE_CONTROL_WINDOW_BUSY");
}

/** What a refused cycle begin or completion means for the person; owner codes are for
 * programs. Any other failure localizes known app-owned causes before embedding them. */
export function syncOwnerFailureText(error: unknown, outcome = t("Sync could not start")): string {
  const message = errorText(error);
  if (isOwnerBusy(message)) return t("Another window is still finishing a sync. It will retry.");
  if (message.includes("SYNC_OWNER_UNKNOWN"))
    return t(
      "Sync is waiting until an earlier run of bycoda has fully stopped. It will retry; if this continues, quit and reopen bycoda.",
    );
  if (/SYNC_OWNER_[A-Z_]+/.test(message))
    return t("Sync could not start in this window. It will retry.");
  return t("{p0}: {p1}", {
    p0: outcome,
    p1: localizeSyncError(sanitizeConnectionError(message)),
  });
}
