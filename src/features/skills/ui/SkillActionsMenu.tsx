import type { DiscoveredSkill } from "../../../platform/tauri/fs";
import type { SkillMachine } from "../model/skillLibrary";
import { t, useLocale } from "../../../shared/i18n";
import { ContextMenu } from "../../../shared/ui/ContextMenu";
import { Copy, FolderOpen, Trash2, Ungroup } from "../../../shared/ui/icons";
import { canDeleteSkill } from "../model/deleteSkill";

export type SkillActionsTarget = {
  skill: DiscoveredSkill;
  machine: SkillMachine | null;
  anchor: HTMLElement;
};

/**
 * A row's rarely used actions. On/off and group membership sit on the row itself, so the menu
 * holds only the file actions.
 */
export function SkillActionsMenu({
  target,
  deleteBlocked,
  onRemoveFromGroup,
  onClose,
  onCopyPath,
  onReveal,
  onDelete,
}: {
  target: SkillActionsTarget;
  deleteBlocked: boolean;
  /** Offered while a group is open; the skill stays installed. */
  onRemoveFromGroup?: (name: string) => void;
  onClose: () => void;
  onCopyPath: (path: string) => void;
  onReveal: (path: string) => void;
  onDelete: (skill: DiscoveredSkill, machine: SkillMachine | null) => Promise<void>;
}) {
  useLocale();
  const { skill, machine } = target;
  return (
    <ContextMenu
      anchor={target.anchor}
      ariaLabel={t("Actions for {p0}", { p0: skill.name })}
      align="end"
      onClose={onClose}
      onPick={(id) => {
        if (id === "copy") onCopyPath(skill.path);
        else if (id === "reveal") onReveal(skill.path);
        else if (id === "ungroup") onRemoveFromGroup?.(skill.name);
        else if (id === "delete") void onDelete(skill, machine);
      }}
      items={[
        ...(onRemoveFromGroup
          ? [
              {
                kind: "item" as const,
                id: "ungroup",
                label: t("Remove from group"),
                icon: <Ungroup className="icon-sm" strokeWidth={1.5} />,
              },
              { kind: "sep" as const },
            ]
          : []),
        {
          kind: "item",
          id: "copy",
          label: t("Copy path"),
          icon: <Copy className="icon-sm" strokeWidth={1.5} />,
        },
        ...(!machine
          ? [
              {
                kind: "item" as const,
                id: "reveal",
                label: t("Reveal in file manager"),
                icon: <FolderOpen className="icon-sm" strokeWidth={1.5} />,
              },
            ]
          : []),
        ...(canDeleteSkill(skill)
          ? [
              { kind: "sep" as const },
              {
                kind: "item" as const,
                id: "delete",
                label: t("Delete"),
                title: t("Delete skill permanently"),
                danger: true,
                disabled: deleteBlocked,
                icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
              },
            ]
          : []),
      ]}
    />
  );
}
