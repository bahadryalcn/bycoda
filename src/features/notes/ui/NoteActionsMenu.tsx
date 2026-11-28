import { useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { copyText } from "../../../platform/tauri/clipboard";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { Copy, MoreHorizontal, Trash2 } from "../../../shared/ui/icons";
import { reportFailure } from "../../../shared/ui/reportFailure";
import { useToast } from "../../../shared/ui/ToastRegion";

/**
 * Note actions menu. The note's absolute file path is not part of the Note type (the Host stores
 * notes behind the slug), so copy-path and reveal are not offered; a copy is not offered either
 * because images belong to one note. The parent owns delete confirmation.
 */
export function NoteActionsMenu({ body, onDelete }: { body: string; onDelete: () => void }) {
  useLocale();
  const toast = useToast();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const fail = (error: unknown) => reportFailure(error, { toast }).catch(() => {});
  const pick = (id: string) => {
    setOpen(false);
    if (id === "delete") {
      onDelete();
    } else if (id === "copy-markdown") {
      copyText(body)
        .then(() => toast.show({ tone: "success", message: t("Copied") }))
        .catch(fail);
    }
  };
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        iconOnly
        label={t("Note actions")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreHorizontal className="icon-sm" />
      </Button>
      {open ? (
        <DropdownMenu
          anchor={trigger}
          returnFocusRef={trigger}
          label={t("Note actions")}
          items={[
            {
              kind: "item",
              id: "copy-markdown",
              label: t("Copy as Markdown"),
              icon: <Copy className="icon-sm" />,
            },
            { kind: "sep" },
            {
              kind: "item",
              id: "delete",
              label: t("Delete"),
              danger: true,
              icon: <Trash2 className="icon-sm" />,
            },
          ]}
          onPick={pick}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
