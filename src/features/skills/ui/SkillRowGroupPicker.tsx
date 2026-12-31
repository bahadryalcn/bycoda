import { useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { InlineAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { FolderPlus, SkillGroupIcon } from "../../../shared/ui/icons";
import { addSkillsToGroup, removeSkillFromGroup, type SkillGroup } from "../index";
import styles from "./SkillsPage.module.css";

/**
 * A row's group membership in one click: the group name (or a reveal-on-hover add icon when the
 * skill has none) opens a checklist of every group plus "New group…". Checking stays open so
 * several groups can be set in one visit.
 */
export function SkillRowGroupPicker({
  name,
  groups,
  openGroupId,
  onNewGroup,
  onError,
}: {
  name: string;
  groups: readonly SkillGroup[];
  /** The group on screen: every row is in it, so only a skill's other groups are named. */
  openGroupId?: string;
  onNewGroup: () => void;
  onError: (message: string | null) => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const member = groups.filter((group) => group.skillNames.includes(name));
  const named = member.filter((group) => group.id !== openGroupId);
  const toggle = () => setOpen((value) => !value);
  return (
    <span data-no-drag="" className={styles.groupSlot}>
      {named.length ? (
        // The first group's name ends in an ellipsis; a "+N" count for the rest always shows.
        <Button
          ref={trigger}
          variant="ghost"
          size="sm"
          inset="text"
          data-action-inline=""
          aria-label={t("Group: {p0}", { p0: named.map((group) => group.name).join(", ") })}
          aria-haspopup="menu"
          aria-expanded={open}
          className={styles.groupChip}
          onClick={toggle}
        >
          <Text as="span" size="inherit" tone="inherit" truncate>
            {named[0].name}
          </Text>
          {named.length > 1 ? (
            <Text as="span" size="inherit" tone="secondary" className="flex-none">
              +{named.length - 1}
            </Text>
          ) : null}
        </Button>
      ) : (
        <InlineAction
          ref={trigger}
          label={t("Add to group")}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggle}
        >
          <FolderPlus className="icon-sm" strokeWidth={1.5} aria-hidden />
        </InlineAction>
      )}
      {open ? (
        <DropdownMenu
          anchor={trigger}
          label={t("Move to group")}
          returnFocusRef={trigger}
          align="end"
          closeOnSelect={false}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            if (id === "new") {
              setOpen(false);
              onNewGroup();
              return;
            }
            try {
              if (member.some((group) => group.id === id)) removeSkillFromGroup(id, name);
              else addSkillsToGroup(id, [name]);
              onError(null);
            } catch (cause) {
              onError(String(cause));
            }
          }}
          items={[
            ...groups.map((group) => ({
              kind: "item" as const,
              id: group.id,
              label: group.name,
              icon: <SkillGroupIcon className="icon-sm" strokeWidth={1.5} />,
              checked: member.some((entry) => entry.id === group.id),
              selectionRole: "checkbox" as const,
            })),
            ...(groups.length ? [{ kind: "sep" as const }] : []),
            {
              kind: "item" as const,
              id: "new",
              label: t("New group…"),
              icon: <FolderPlus className="icon-sm" strokeWidth={1.5} />,
              closeOnSelect: true,
            },
          ]}
        />
      ) : null}
    </span>
  );
}
