import { useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { MoreHorizontal } from "../../../../shared/ui/icons";

/** The "⋯" of an account: everything that is not its next step. `label` names the account. */
export function MoreActions({
  label = t("More actions"),
  items,
  onPick,
}: {
  label?: string;
  items: DropdownMenuItem[];
  onPick(id: string): void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        iconOnly
        label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreHorizontal className="icon-sm" aria-hidden />
      </Button>
      {open ? (
        <DropdownMenu
          anchor={trigger}
          label={label}
          items={items}
          returnFocusRef={trigger}
          onPick={(id) => {
            setOpen(false);
            onPick(id);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
