import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Toast } from "../../../shared/ui/ToastRegion";

/**
 * A saved message that waits for its machine's connection. Show it only once the message is
 * saved. It stays until the message goes on or the owner takes it back.
 */
export function WaitingSend({
  hostLabel,
  name,
  onTakeBack,
}: {
  hostLabel: string;
  /** The message, for screen readers. */
  name: string;
  onTakeBack: () => void;
}) {
  useLocale();
  return (
    <Toast
      tone="info"
      durationMs={null}
      message={t("Your message is saved. It will be sent when {p0} is connected.", {
        p0: hostLabel,
      })}
    >
      <Button size="sm" aria-description={name} onClick={onTakeBack}>
        {t("Take back")}
      </Button>
    </Toast>
  );
}
