import { t, useLocale } from "../../../shared/i18n";
import { copyText } from "../../../platform/tauri/clipboard";
import { Button } from "../../../shared/ui/Button";
import { Copy, Trash2 } from "../../../shared/ui/icons";
import { reportFailure } from "../../../shared/ui/reportFailure";
import { useToast } from "../../../shared/ui/ToastRegion";

/**
 * Note actions, one click each: copy as Markdown and delete. The note's absolute file path is not
 * part of the Note type (the Host stores notes behind the slug), so copy-path and reveal are not
 * offered; a copy is not offered either because images belong to one note. The parent owns delete
 * confirmation.
 */
export function NoteActionsMenu({ body, onDelete }: { body: string; onDelete: () => void }) {
  useLocale();
  const toast = useToast();
  const fail = (error: unknown) => reportFailure(error, { toast }).catch(() => {});
  const empty = body.trim().length === 0;
  return (
    <>
      <Button
        variant="ghost"
        iconOnly
        label={t("Copy as Markdown")}
        tooltip={t("Copy as Markdown")}
        disabled={empty}
        disabledReason={t("Write something in the note first.")}
        onClick={() =>
          copyText(body)
            .then(() => toast.show({ tone: "success", message: t("Copied") }))
            .catch(fail)
        }
      >
        <Copy className="icon-sm" />
      </Button>
      <Button
        variant="ghost"
        iconOnly
        tone="danger"
        label={t("Delete")}
        tooltip={t("Delete")}
        onClick={onDelete}
      >
        <Trash2 className="icon-sm" />
      </Button>
    </>
  );
}
