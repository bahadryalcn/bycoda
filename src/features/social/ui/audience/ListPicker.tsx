import { useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import {
  DropdownMenu,
  type DropdownMenuAction,
  type DropdownMenuItem,
} from "../../../../shared/ui/DropdownMenu";
import {
  ChevronDown,
  ListBullet,
  ListFilter,
  Plus,
  UserRound,
  Zap,
} from "../../../../shared/ui/icons";
import type { SocialList } from "../../model/audience";
import { collectionKind, listDisplayName } from "./audienceModel";

export type ListPickerProps = {
  lists: readonly SocialList[];
  /** null means "All people". */
  selectedId: string | null;
  onSelect: (listId: string | null) => void;
  onNewList: () => void;
  onNewSmartList: () => void;
};

const ALL_ID = "__all";
const NEW_LIST_ID = "__new_list";
const NEW_SMART_LIST_ID = "__new_smart_list";

function listIcon(list: SocialList | undefined) {
  if (!list) return <UserRound className="icon-sm" aria-hidden="true" />;
  const kind = collectionKind(list);
  if (kind === "segment") return <ListFilter className="icon-sm" aria-hidden="true" />;
  if (kind === "commenters") return <Zap className="icon-sm" aria-hidden="true" />;
  return <ListBullet className="icon-sm" aria-hidden="true" />;
}

/**
 * Compact toolbar selector for All people, static lists (including Commenters) and smart lists,
 * with creation actions at the bottom of the menu so they live in one place.
 */
export function ListPicker({
  lists,
  selectedId,
  onSelect,
  onNewList,
  onNewSmartList,
}: ListPickerProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  const active = lists.find((list) => list.id === selectedId);
  const currentName = active ? listDisplayName(active) : t("All people");
  const statics = lists.filter((list) => collectionKind(list) !== "segment");
  const smartLists = lists.filter((list) => collectionKind(list) === "segment");

  const toAction = (list: SocialList): DropdownMenuAction => {
    const kind = collectionKind(list);
    return {
      kind: "item",
      id: list.id,
      label: listDisplayName(list),
      icon: listIcon(list),
      value: kind === "commenters" ? t("Automatic") : undefined,
      checked: selectedId === list.id,
      selectionRole: "radio",
    };
  };

  const items: DropdownMenuItem[] = [
    {
      kind: "item",
      id: ALL_ID,
      label: t("All people"),
      icon: <UserRound className="icon-sm" aria-hidden="true" />,
      checked: selectedId === null,
      selectionRole: "radio",
    },
    ...(statics.length
      ? [
          {
            kind: "group" as const,
            id: "lists",
            label: t("Lists"),
            items: statics.map(toAction),
          },
        ]
      : []),
    ...(smartLists.length
      ? [
          {
            kind: "group" as const,
            id: "smart-lists",
            label: t("Smart lists"),
            items: smartLists.map(toAction),
          },
        ]
      : []),
    { kind: "sep" },
    {
      kind: "item",
      id: NEW_LIST_ID,
      label: t("New list…"),
      icon: <Plus className="icon-sm" aria-hidden="true" />,
    },
    {
      kind: "item",
      id: NEW_SMART_LIST_ID,
      label: t("New smart list…"),
      icon: <ListFilter className="icon-sm" aria-hidden="true" />,
    },
  ];

  function pick(id: string) {
    setOpen(false);
    if (id === ALL_ID) onSelect(null);
    else if (id === NEW_LIST_ID) onNewList();
    else if (id === NEW_SMART_LIST_ID) onNewSmartList();
    else onSelect(id);
  }

  return (
    <>
      <Button
        ref={trigger}
        variant="chip"
        size="sm"
        className="shrink-0"
        selected={selectedId !== null || open}
        expanded={open}
        aria-haspopup="menu"
        aria-label={t("List: {p0}", { p0: currentName })}
        startIcon={listIcon(active)}
        endIcon={<ChevronDown className="icon-xs" aria-hidden="true" />}
        tooltip={active && collectionKind(active) === "commenters" ? t("Automatic") : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {currentName}
      </Button>
      {open ? (
        <DropdownMenu
          anchor={trigger}
          label={t("Lists")}
          returnFocusRef={trigger}
          onClose={() => setOpen(false)}
          items={items}
          onPick={pick}
        />
      ) : null}
    </>
  );
}
