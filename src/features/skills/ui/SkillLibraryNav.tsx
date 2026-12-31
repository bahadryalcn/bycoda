import { useId, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { CollectionRow } from "../../../shared/ui/CollectionRow";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { Plus, TriangleAlert } from "../../../shared/ui/icons";
import { sameSkillScope, type SkillScope } from "../model/skillScope";
import type { SkillGroup } from "../index";
import styles from "./SkillsPage.module.css";

export type SkillNavMachine = {
  id: string;
  name: string;
  /** Skills found there; null while unknown. */
  count: number | null;
  /** Its list could not be read; the page names the cause. */
  failed: boolean;
};

/**
 * Where to look: every skill, the ones in no group, each group and, once another computer is
 * connected, each computer. The chosen row decides what the list beside it shows.
 */
export function SkillLibraryNav({
  scope,
  onSelect,
  total,
  ungrouped,
  groups,
  machines,
  onNewGroup,
  grouping,
}: {
  scope: SkillScope;
  onSelect: (scope: SkillScope) => void;
  /** Library sizes; null until this computer's list has loaded. */
  total: number | null;
  ungrouped: number | null;
  /** `count` is the group's installed skills; null while loading. */
  groups: readonly (SkillGroup & { count: number | null })[];
  machines: readonly SkillNavMachine[];
  onNewGroup: () => void;
  /** The "Group with AI" entry. */
  grouping: ReactNode;
}) {
  useLocale();
  const machinesLabel = useId();
  const row = (target: SkillScope, name: string, trailing: ReactNode, status?: string) => {
    const selected = sameSkillScope(scope, target);
    return (
      <CollectionRow
        as="li"
        key={"id" in target ? target.id : target.kind}
        selected={selected}
        title={
          <OverflowTooltip label={name}>
            <span>{name}</span>
          </OverflowTooltip>
        }
        titleWeight="regular"
        trailing={trailing}
        onOpen={() => onSelect(target)}
        primary={{
          "aria-current": selected ? "true" : undefined,
          "aria-label": status ? t("{p0}, {p1}", { p0: name, p1: status }) : undefined,
        }}
      />
    );
  };
  return (
    <nav
      {...surfaceAttributes(
        { variant: "workspace-panel", frame: "pane", edge: "responsive-end" },
        styles.nav,
      )}
      aria-label={t("Skill library")}
    >
      <ScrollArea
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-4"
        gutter="stable"
      >
        <ul className="m-0 list-none p-0">
          {row({ kind: "all" }, t("All skills"), total)}
          {groups.length ? row({ kind: "ungrouped" }, t("Ungrouped"), ungrouped) : null}
        </ul>
        <section className="mt-4">
          <SectionLabel
            className="ps-3"
            actions={
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                label={t("New group")}
                onClick={onNewGroup}
              >
                <Plus className="icon-sm" strokeWidth={1.5} aria-hidden />
              </Button>
            }
          >
            {t("Groups")}
          </SectionLabel>
          {groups.length ? (
            <ul aria-label={t("Skill groups")} className="m-0 list-none p-0">
              {groups.map((group) => row({ kind: "group", id: group.id }, group.name, group.count))}
            </ul>
          ) : (
            <EmptyState
              size="inline"
              inset="row"
              description={t("Groups run several skills with one command.")}
            />
          )}
          <div className="mt-1 flex flex-wrap items-center gap-1">{grouping}</div>
        </section>
        {machines.length ? (
          <section className="mt-4" aria-labelledby={machinesLabel}>
            <SectionLabel className="ps-3" labelId={machinesLabel}>
              {t("Computers")}
            </SectionLabel>
            <ul className="m-0 list-none p-0">
              {machines.map((machine) =>
                row(
                  { kind: "machine", id: machine.id },
                  machine.name,
                  machine.failed ? (
                    <TriangleAlert className="icon-xs" strokeWidth={1.5} aria-hidden />
                  ) : (
                    machine.count
                  ),
                  machine.failed ? t("Needs attention") : undefined,
                ),
              )}
            </ul>
          </section>
        ) : null}
      </ScrollArea>
    </nav>
  );
}
