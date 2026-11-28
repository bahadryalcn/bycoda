import { t, useLocale } from "../../../shared/i18n/technical";
import { Toast } from "../../../shared/ui/ToastRegion";

export function FileActionError({
  title,
  details,
  onDismiss,
}: {
  /** The failed action; defaults to opening the file in its default app. */
  title?: string;
  details: string;
  onDismiss: () => void;
}) {
  useLocale();
  // Shared notice: portalled to the body so a transformed or contained
  // ancestor cannot clip it. Routine file errors dismiss themselves.
  return (
    <Toast
      tone="danger"
      message={title ?? t("Couldn’t open the file in its default app")}
      detail={details}
      onDismiss={onDismiss}
    />
  );
}
