import { useRef, useState, type ReactNode, type Ref } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ClampText } from "../../../shared/ui/ClampText";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { Heading } from "../../../shared/ui/Heading";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Text } from "../../../shared/ui/Text";
import {
  ArrowLeft,
  FolderOpen,
  Gauge,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  SkillIcon,
  Trash2,
} from "../../../shared/ui/icons";
import { skillGroupInvocation, type SkillGroup } from "../index";
import type { SkillListFilter } from "../model/skillLibrary";
import { skillSourceLabel } from "./skillSourceLabel";
import type { GroupEdit } from "./SkillGroupDialogs";
import styles from "./SkillsPage.module.css";

/** One icon or text button that opens a menu under itself. */
function HeaderMenu({
  label,
  icon,
  text,
  selected,
  items,
  onPick,
}: {
  label: string;
  icon?: ReactNode;
  /** Visible label; without it the button shows only `icon`. */
  text?: string;
  selected?: boolean;
  items: DropdownMenuItem[];
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const shared = {
    ref: trigger,
    size: "sm" as const,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    onClick: () => setOpen(!open),
  };
  return (
    <>
      {text ? (
        <Button
          {...shared}
          className="shrink-0"
          variant={icon ? "secondary" : "ghost"}
          selected={selected}
          startIcon={icon}
        >
          {text}
        </Button>
      ) : (
        <Button {...shared} variant="ghost" iconOnly label={label}>
          {icon}
        </Button>
      )}
      {open ? (
        <DropdownMenu
          anchor={trigger}
          returnFocusRef={trigger}
          label={label}
          align="end"
          onClose={() => setOpen(false)}
          onPick={onPick}
          items={items}
        />
      ) : null}
    </>
  );
}

/**
 * Two bands over the list: what is on screen with its actions, then the search and filters that
 * narrow it. A group also says how to run it and names members that are no longer installed.
 */
export function SkillLibraryHeader({
  title,
  group,
  missing,
  onRemoveMissing,
  onEditMembers,
  onEditGroup,
  onBrowse,
  onNewSkill,
  onDiscover,
  onFolders,
  onStartCost,
  busy,
  searchRef,
  query,
  onQuery,
  filter,
  onFilter,
  counts,
  showMissing,
  sources,
  source,
  onSource,
}: {
  title: string;
  /** The open group; without one the header offers the library's own actions. */
  group: SkillGroup | null;
  /** Members of the group that no computer has. */
  missing: string[];
  onRemoveMissing: () => void;
  onEditMembers: () => void;
  onEditGroup: (edit: GroupEdit) => void;
  /** Shows the groups and computers on a narrow page, where they do not fit beside the list. */
  onBrowse: () => void;
  onNewSkill: () => void;
  onDiscover: () => void;
  onFolders: () => void;
  onStartCost: () => void;
  busy: boolean;
  searchRef: Ref<HTMLInputElement>;
  query: string;
  onQuery: (query: string) => void;
  filter: SkillListFilter;
  onFilter: (filter: SkillListFilter) => void;
  /** Sizes within what is on screen; null while loading. */
  counts: Record<"all" | "enabled" | "off", number> | null;
  /** Offers "Missing" when more than one computer is listed. */
  showMissing: boolean;
  sources: string[];
  source: string;
  onSource: (source: string) => void;
}) {
  useLocale();
  const icon = "icon-sm";
  const all = { value: "all", label: t("All"), count: counts?.all || null };
  const enabled = { value: "enabled", label: t("Enabled"), count: counts?.enabled || null };
  const off = { value: "off", label: t("Off"), count: counts?.off || null };
  const filters = showMissing
    ? [all, enabled, off, { value: "missing", label: t("Missing") }]
    : [all, enabled, off];
  return (
    <header className={styles.libraryHeader}>
      <div className={styles.headingRow}>
        <span className={styles.browse}>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Show groups and computers")}
            onClick={onBrowse}
          >
            <ArrowLeft className={icon} strokeWidth={1.5} aria-hidden />
          </Button>
        </span>
        <Heading size="page" level={2} truncate>
          {title}
        </Heading>
        {group ? (
          <>
            <Button size="sm" className="shrink-0" onClick={onEditMembers}>
              {t("Choose skills")}
            </Button>
            <HeaderMenu
              label={t("Actions for {p0}", { p0: group.name })}
              icon={<MoreHorizontal className={icon} strokeWidth={1.5} aria-hidden />}
              onPick={(id) => onEditGroup({ kind: id === "rename" ? "rename" : "delete", group })}
              items={[
                {
                  kind: "item",
                  id: "rename",
                  label: t("Rename"),
                  icon: <Pencil className={icon} strokeWidth={1.5} />,
                },
                {
                  kind: "item",
                  id: "delete",
                  label: t("Delete group"),
                  danger: true,
                  icon: <Trash2 className={icon} strokeWidth={1.5} />,
                },
              ]}
            />
          </>
        ) : (
          <>
            <HeaderMenu
              label={t("New")}
              text={t("New")}
              icon={<Plus className={icon} strokeWidth={1.5} />}
              onPick={(id) => (id === "skill" ? onNewSkill() : onDiscover())}
              items={[
                {
                  kind: "item",
                  id: "skill",
                  label: t("New skill"),
                  icon: <SkillIcon className={icon} strokeWidth={1.5} />,
                  disabled: busy,
                },
                {
                  kind: "item",
                  id: "discover",
                  label: t("Discover skills"),
                  icon: <Search className={icon} strokeWidth={1.5} />,
                },
              ]}
            />
            <HeaderMenu
              label={t("More")}
              icon={<MoreHorizontal className={icon} strokeWidth={1.5} aria-hidden />}
              onPick={(id) => (id === "folders" ? onFolders() : onStartCost())}
              items={[
                {
                  kind: "item",
                  id: "cost",
                  label: t("Start cost"),
                  icon: <Gauge className={icon} strokeWidth={1.5} />,
                },
                {
                  kind: "item",
                  id: "folders",
                  label: t("Skill folders"),
                  icon: <FolderOpen className={icon} strokeWidth={1.5} />,
                },
              ]}
            />
          </>
        )}
      </div>
      {group ? (
        <div className="-mt-2 flex min-w-0 items-center gap-1">
          <Text size="secondary" tone="secondary">
            {t("Type /{p0} in a message to use this group.", { p0: skillGroupInvocation(group) })}
          </Text>
          <CopyButton
            size="sm"
            iconOnly
            label={t("Copy command")}
            text={`/${skillGroupInvocation(group)}`}
            resetKeys={[group.id]}
          />
        </div>
      ) : null}
      {missing.length ? (
        <div className={styles.headingRow}>
          <ClampText as="p" lines={1} size="caption" tone="secondary">
            {t("No longer installed: {p0}", { p0: missing.join(", ") })}
          </ClampText>
          <Button variant="ghost" size="sm" className="shrink-0" onClick={onRemoveMissing}>
            {t("Remove missing")}
          </Button>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <div className="min-w-0 grow basis-40">
          <SearchInput
            ref={searchRef}
            appearance="field"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder={t("Search skills")}
            aria-label={t("Filter skills")}
            aria-keyshortcuts="Meta+K Control+K"
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <SegmentedControl
          label={t("Show skills")}
          size="sm"
          value={filter}
          onValueChange={(value) => onFilter(value as SkillListFilter)}
          options={filters}
        />
        {sources.length > 1 ? (
          <HeaderMenu
            label={t("Source")}
            text={source ? skillSourceLabel(source) : t("All sources")}
            selected={!!source}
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
      </div>
    </header>
  );
}
