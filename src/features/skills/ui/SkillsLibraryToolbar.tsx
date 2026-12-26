import { useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import {
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  Plus,
  SkillGroupIcon,
  SkillIcon,
  Search,
  Ungroup,
} from "../../../shared/ui/icons";
import type { SkillListFilter } from "../model/skillLibrary";
import type { SkillGroup } from "../index";
import styles from "./SkillsPage.module.css";
import { skillSourceLabel } from "./skillSourceLabel";

/** "all", "ungrouped" or a group id. */
export type SkillGroupFilter = string;

/**
 * The skills library's control rows: view (All skills / Groups / Remote machines) with a trailing "New" menu, then
 * in the All view the status filter as visible chips and, once groups exist, a group filter, so
 * narrowing the list never needs the search box.
 */
export function SkillsLibraryToolbar({
  counts,
  onMachines,
  sources,
  source,
  onSource,
  view,
  onView,
  filter,
  onFilter,
  groups,
  groupFilter,
  onGroupFilter,
  showMissing,
  busy,
  onNewSkill,
  onDiscover,
  onNewGroup,
  onFolders,
}: {
  counts: Record<"all" | "enabled" | "off", number> | null;
  onMachines: () => void;
  sources: string[];
  source: string;
  onSource: (value: string) => void;
  view: string;
  onView: (view: string) => void;
  filter: SkillListFilter;
  onFilter: (filter: SkillListFilter) => void;
  groups: readonly SkillGroup[];
  groupFilter: SkillGroupFilter;
  onGroupFilter: (filter: SkillGroupFilter) => void;
  showMissing: boolean;
  busy: boolean;
  onNewSkill: () => void;
  onDiscover: () => void;
  onNewGroup: () => void;
  onFolders: () => void;
}) {
  const [open, setOpen] = useState<"source" | "group" | "new" | null>(null);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const groupTrigger = useRef<HTMLButtonElement>(null);
  const newTrigger = useRef<HTMLButtonElement>(null);
  const all = { value: "all", label: t("All"), count: counts?.all || null };
  const enabled = { value: "enabled", label: t("Enabled"), count: counts?.enabled || null };
  const off = { value: "off", label: t("Off"), count: counts?.off || null };
  const filters = showMissing
    ? [all, enabled, off, { value: "missing", label: t("Missing") }]
    : [all, enabled, off];
  const groupLabel =
    groupFilter === "all"
      ? t("All groups")
      : groupFilter === "ungrouped"
        ? t("Ungrouped")
        : (groups.find((group) => group.id === groupFilter)?.name ?? t("All groups"));
  const close = () => setOpen(null);
  return (
    <>
      <div className="flex min-w-0 items-center gap-1">
        <SegmentedControl
          label={t("Skill view")}
          size="sm"
          value={view}
          onValueChange={(value) => (value === "machines" ? onMachines() : onView(value))}
          options={[
            { value: "all", label: t("All skills") },
            { value: "groups", label: t("Groups") },
            { value: "machines", label: t("Remote machines") },
          ]}
        />
        <span className="ms-auto" />
        <Button
          className="shrink-0"
          ref={newTrigger}
          size="sm"
          startIcon={<Plus className="icon-sm" strokeWidth={1.5} />}
          aria-haspopup="menu"
          aria-expanded={open === "new"}
          onClick={() => setOpen(open === "new" ? null : "new")}
        >
          {t("New")}
        </Button>
      </div>
      {view === "all" ? (
        <div className={styles.filterRow}>
          <SegmentedControl
            label={t("Show skills")}
            size="sm"
            value={filter}
            onValueChange={(value) => onFilter(value as SkillListFilter)}
            options={filters}
          />
          {sources.length > 1 ? (
            <Button
              ref={sourceTrigger}
              variant="ghost"
              size="sm"
              selected={!!source}
              aria-haspopup="menu"
              aria-expanded={open === "source"}
              onClick={() => setOpen(open === "source" ? null : "source")}
            >
              {source ? skillSourceLabel(source) : t("All sources")}
            </Button>
          ) : null}
          {groups.length ? (
            <Button
              ref={groupTrigger}
              variant="ghost"
              size="sm"
              selected={groupFilter !== "all"}
              aria-haspopup="menu"
              expanded={open === "group"}
              onClick={() => setOpen(open === "group" ? null : "group")}
            >
              {groupLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
      {open === "source" ? (
        <DropdownMenu
          anchor={sourceTrigger}
          returnFocusRef={sourceTrigger}
          label={t("Source")}
          onClose={close}
          onPick={onSource}
          items={["", ...sources].map((id) => ({
            kind: "item",
            id,
            label: id ? skillSourceLabel(id) : t("All sources"),
            checked: id === source,
            selectionRole: "radio",
          }))}
        />
      ) : null}
      {open === "group" ? (
        <DropdownMenu
          anchor={groupTrigger}
          label={t("Group")}
          returnFocusRef={groupTrigger}
          align="start"
          onClose={close}
          onPick={onGroupFilter}
          items={[
            {
              id: "all",
              label: t("All groups"),
              icon: <LayoutGrid className="icon-sm" strokeWidth={1.5} />,
            },
            {
              id: "ungrouped",
              label: t("Ungrouped"),
              icon: <Ungroup className="icon-sm" strokeWidth={1.5} />,
            },
            ...groups.map((group) => ({
              id: group.id,
              label: group.name,
              icon: <SkillGroupIcon className="icon-sm" strokeWidth={1.5} />,
            })),
          ].map((item) => ({
            kind: "item" as const,
            ...item,
            checked: item.id === groupFilter,
            selectionRole: "radio" as const,
          }))}
        />
      ) : null}
      {open === "new" ? (
        <DropdownMenu
          anchor={newTrigger}
          label={t("New")}
          returnFocusRef={newTrigger}
          align="end"
          onClose={close}
          onPick={(id) => {
            if (id === "skill") onNewSkill();
            else if (id === "group") onNewGroup();
            else if (id === "folders") onFolders();
            else onDiscover();
          }}
          items={[
            {
              kind: "item",
              id: "skill",
              label: t("New skill"),
              icon: <SkillIcon className="icon-sm" strokeWidth={1.5} />,
              disabled: busy,
            },
            {
              kind: "item",
              id: "group",
              label: t("New group"),
              icon: <FolderPlus className="icon-sm" strokeWidth={1.5} />,
            },
            {
              kind: "item",
              id: "discover",
              label: t("Discover skills"),
              icon: <Search className="icon-sm" strokeWidth={1.5} />,
            },
            { kind: "sep" },
            {
              kind: "item",
              id: "folders",
              label: t("Skill folders"),
              icon: <FolderOpen className="icon-sm" strokeWidth={1.5} />,
            },
          ]}
        />
      ) : null}
    </>
  );
}
