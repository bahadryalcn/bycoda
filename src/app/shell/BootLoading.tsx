import { useSyncExternalStore } from "react";
import { useColorScheme } from "../../shared/hooks/useColorScheme";
import { useDelayedVisible } from "../../shared/hooks/useDelayedVisible";
import { useT } from "../../shared/i18n";
import { brandSrc } from "../../shared/ui/BrandMark";
import { Button } from "../../shared/ui/Button";
import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { LiveText } from "../../shared/ui/LiveText";
import {
  BOOT_HOST_NOTICE_DELAY_MS,
  continueWithoutBootLocalHost,
  readBootHostWait,
  retryBootLocalHost,
  subscribeBootHostWait,
} from "../model/bootLocalHost";

/** A normal boot never shows the recovery text or Retry; they appear once the workspace read is this slow. */
export const BOOT_SLOW_AFTER_MS = 10_000;

/**
 * First React frame under the HTML splash: the same centred mark and wordmark on the themed canvas.
 * Status and Reload appear below them only when the wait is slow or this computer's Host is still
 * starting, so the lockup never moves.
 */
export function BootLoading({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  const scheme = useColorScheme();
  const hostWait = useSyncExternalStore(subscribeBootHostWait, readBootHostWait, readBootHostWait);
  const slow = useDelayedVisible(true, { delay: BOOT_SLOW_AFTER_MS });
  const hostPending = hostWait.phase === "starting" || hostWait.phase === "updating";
  const showHostPending = useDelayedVisible(hostPending, { delay: BOOT_HOST_NOTICE_DELAY_MS });
  const hostFailed = hostWait.phase === "failed";
  const detailsVisible = hostFailed || showHostPending || slow;
  return (
    <div className="bycoda-boot-loading">
      <img
        src={
          scheme === "light"
            ? "/brand/bycoda/mark-tea-red-loading-light.svg"
            : "/brand/bycoda/mark-tea-red-loading.svg"
        }
        alt=""
        aria-hidden="true"
        width={72}
        height={72}
        draggable={false}
      />
      <img
        className="bycoda-boot-loading-wordmark"
        src={brandSrc("wordmark", scheme)}
        alt=""
        aria-hidden="true"
        width={120}
        height={24}
        draggable={false}
      />
      {detailsVisible ? (
        <div className="bycoda-boot-loading-details px-4">
          {hostFailed ? (
            <>
              <LiveText mode="assertive" text={t("Could not start host.")} />
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button motion="none" onClick={retryBootLocalHost}>
                  {t("Retry")}
                </Button>
                <Button variant="secondary" motion="none" onClick={continueWithoutBootLocalHost}>
                  {t("Continue")}
                </Button>
                {hostWait.error ? (
                  <ErrorDetails title={t("Could not start host.")} detail={hostWait.error} />
                ) : null}
              </div>
            </>
          ) : hostPending ? (
            <>
              <LiveText
                text={hostWait.phase === "updating" ? t("Updating host…") : t("Starting host…")}
              />
              {slow ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button motion="none" onClick={onRetry}>
                    {t("Reload")}
                  </Button>
                  <Button variant="secondary" motion="none" onClick={continueWithoutBootLocalHost}>
                    {t("Continue")}
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <LiveText text={t("Restoring your workspace and saved drafts…")} />
              <Button motion="none" onClick={onRetry}>
                {t("Reload")}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
