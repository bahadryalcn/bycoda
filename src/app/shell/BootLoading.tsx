import { useColorScheme } from "../../shared/hooks/useColorScheme";
import { useDelayedVisible } from "../../shared/hooks/useDelayedVisible";
import { useT } from "../../shared/i18n";
import { brandSrc } from "../../shared/ui/BrandMark";
import { Button } from "../../shared/ui/Button";
import { LiveText } from "../../shared/ui/LiveText";

/** A normal boot never shows the recovery text or Retry; they appear once the workspace read is this slow. */
export const BOOT_SLOW_AFTER_MS = 10_000;

/**
 * First React frame under the HTML splash: the same centred mark and wordmark on the themed canvas.
 * Status and Reload appear below them only when the wait is slow, so the lockup never moves.
 */
export function BootLoading({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  const scheme = useColorScheme();
  const slow = useDelayedVisible(true, { delay: BOOT_SLOW_AFTER_MS });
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
      {slow ? (
        <div className="bycoda-boot-loading-details">
          <LiveText text={t("Restoring your workspace and saved drafts…")} />
          <Button motion="none" onClick={onRetry}>
            {t("Reload")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
