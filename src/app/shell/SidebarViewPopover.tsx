import type { ReactNode } from "react";
import { useT } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { Divider } from "../../shared/ui/Divider";
import type { DropdownMenuAction, DropdownMenuItem } from "../../shared/ui/DropdownMenu";
import { Popover, type PopoverAnchor } from "../../shared/ui/Popover";
import { SegmentedControl } from "../../shared/ui/SegmentedControl";
import { Text } from "../../shared/ui/Text";
import {
  Bot,
  CheckCircle,
  GitBranch,
  ListFilter,
  ListTree,
  ShieldCheck,
  Zap,
} from "../../shared/ui/icons";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import type { HarnessId } from "../../features/sessions/model/session";
import type { SessionMenuSection } from "../../features/sessions/ui/SessionFiltersMenu";
import { GlobalProjectScopeBar, type GlobalScopeProject } from "./GlobalProjectScopeBar";

/** Project scope filter shown inside Filters when viewing All sessions. */
export type SidebarViewProjectScope = {
  projects: readonly GlobalScopeProject[];
  hasProjectless: boolean;
  scopedProjects: readonly string[];
  hiddenActiveProject: { key: string; label: string } | null;
  onChange: (next: string[]) => void;
};

/** A one-click choice row in the View panel (group by, sort). */
export type SidebarViewChoice = {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};

/** A row in the View panel's action list; picking it closes the panel. */
export type SidebarViewAction = {
  id: string;
  label: string;
  icon: ReactNode;
  pressed?: boolean;
};

const STATUS_ICONS: Record<string, typeof Zap> = {
  working: Zap,
  needsApproval: ShieldCheck,
  done: CheckCircle,
};

const DENSITY_IDS = ["compact", "standard", "detailed"] as const;
const FIELD_ICONS: Record<string, ReactNode> = {
  stateHeaders: <ListTree aria-hidden className="icon-xs" strokeWidth={1.5} />,
  workingSection: <ListTree aria-hidden className="icon-xs" strokeWidth={1.5} />,
  showModel: <Bot aria-hidden className="icon-xs" strokeWidth={1.5} />,
  showBranch: <GitBranch aria-hidden className="icon-xs" strokeWidth={1.5} />,
};

function groupItems(items: DropdownMenuItem[], id: string): DropdownMenuAction[] {
  for (const item of items) if (item.kind === "group" && item.id === id) return item.items;
  return [];
}

function actionItems(items: DropdownMenuItem[]): DropdownMenuAction[] {
  return items.flatMap((item) => (item.kind === "item" ? [item] : []));
}

/** Non-default filters: a checked Show or Status chip, a narrower time, each hidden provider. */
export function activeSessionFilterCount(items: DropdownMenuItem[]): number {
  const checked = (id: string) => groupItems(items, id).filter((item) => item.checked).length;
  const time = groupItems(items, "time").some((item) => item.checked && item.id !== "time:all")
    ? 1
    : 0;
  const hidden = groupItems(items, "provider").filter((item) => !item.checked).length;
  return checked("show") + checked("status") + time + hidden;
}

/**
 * The session list's View panel: grouping and row display, the filters as one-click chips that
 * keep the panel open, then the list actions. Filters and layout come from the shared session
 * menu sections so the picks stay in one place.
 */
export function SidebarViewPopover({
  anchor,
  filters,
  layout,
  grouping,
  sort,
  projectScope,
  actions,
  onAction,
  onClose,
}: {
  anchor: PopoverAnchor;
  filters: SessionMenuSection;
  layout: SessionMenuSection;
  grouping?: SidebarViewChoice;
  sort?: SidebarViewChoice;
  projectScope?: SidebarViewProjectScope;
  actions: SidebarViewAction[];
  onAction: (id: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const layoutRows = actionItems(layout.items);
  const densityRows = layoutRows.filter((item) =>
    (DENSITY_IDS as readonly string[]).includes(item.id),
  );
  const density = densityRows.find((item) => item.checked)?.id ?? "standard";
  const fieldRows = layoutRows.filter((item) => item.id in FIELD_ICONS);
  const groupingRows = groupItems(layout.items, "grouping");
  const showRows = groupItems(filters.items, "show");
  const statusRows = groupItems(filters.items, "status");
  const timeRows = groupItems(filters.items, "time");
  const providerRows = groupItems(filters.items, "provider");
  const showProjectScope = Boolean(
    projectScope &&
    (projectScope.projects.length ||
      projectScope.hasProjectless ||
      projectScope.scopedProjects.length),
  );
  const hasProjectScope = Boolean(projectScope && projectScope.scopedProjects.length > 0);
  const activeCount = activeSessionFilterCount(filters.items) + (hasProjectScope ? 1 : 0);
  const canClear =
    actionItems(filters.items).some((item) => item.id === "clear") || hasProjectScope;
  const allProvidersEnabled =
    providerRows.length > 0 && providerRows.every((item) => Boolean(item.checked));
  const pickFilter = (id: string) => void filters.pick(id);
  const clearAllFilters = () => {
    if (actionItems(filters.items).some((item) => item.id === "clear")) pickFilter("clear");
    if (hasProjectScope) projectScope?.onChange([]);
  };
  const pickLayout = (id: string) => void layout.pick(id);

  const chip = (
    item: DropdownMenuAction,
    icon: ReactNode,
    options?: {
      label?: string;
      onPick?: (id: string) => void;
      /** Active narrowing filters earn accent emphasis; default-on layout/provider chips stay calm. */
      accentWhenChecked?: boolean;
      stretch?: boolean;
    },
  ) => {
    const label = options?.label ?? item.label;
    const onPick = options?.onPick ?? pickFilter;
    const checked = Boolean(item.checked);
    const tone = checked && options?.accentWhenChecked ? "accent" : "neutral";
    return (
      <Button
        key={item.id}
        variant="outline"
        tone={tone}
        size="xs"
        motion="none"
        pressed={checked}
        startIcon={icon}
        data-view-option={item.id}
        className={options?.stretch ? "min-w-0 flex-auto" : "max-w-full"}
        onClick={() => onPick(item.id)}
      >
        <Text as="span" size="inherit" tone="inherit" truncate>
          {label}
        </Text>
      </Button>
    );
  };

  const choice = (row: SidebarViewChoice) => (
    <ViewRow label={row.label}>
      <SegmentedControl
        size="sm"
        label={row.label}
        value={row.value}
        onValueChange={row.onChange}
        options={row.options}
      />
    </ViewRow>
  );

  const selectedTime = timeRows.find((item) => item.checked)?.id ?? "time:all";

  return (
    <Popover
      anchor={anchor}
      side="bottom"
      align="end"
      width={444}
      flow="scroll"
      kind="dialog"
      variant="panel"
      aria-label={t("View")}
      data-session-view-popover=""
      data-session-selection-keep
      ignore="[data-session-view-trigger]"
      onDismiss={onClose}
    >
      <div className="flex flex-col gap-3">
        {canClear ? (
          <div
            className="-mb-1 flex items-center justify-between gap-2"
            data-view-filter-summary=""
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <ListFilter aria-hidden className="icon-xs" strokeWidth={1.5} />
              <Text as="span" size="caption" tone="secondary">
                {t("{p0} active", { p0: activeCount })}
              </Text>
            </span>
            <Button
              variant="ghost"
              size="xs"
              motion="none"
              data-view-option="clear"
              onClick={clearAllFilters}
            >
              {t("Clear filters")}
            </Button>
          </div>
        ) : null}

        <section className="flex flex-col gap-2" aria-label={t("Layout")}>
          {groupingRows.length > 0 ? (
            <ViewRow label={t("Group by")} group>
              {groupingRows.map((item) => chip(item, item.icon, { onPick: pickLayout }))}
            </ViewRow>
          ) : grouping ? (
            choice(grouping)
          ) : null}
          {sort ? choice(sort) : null}
          {densityRows.length > 0
            ? choice({
                label: t("Density"),
                value: density,
                options: densityRows.map((item) => ({ value: item.id, label: item.label })),
                onChange: pickLayout,
              })
            : null}
          {fieldRows.length > 0 ? (
            <ViewRow label={t("Details")} group>
              {fieldRows.map((item) =>
                chip(item, FIELD_ICONS[item.id], {
                  label: item.label,
                  onPick: pickLayout,
                }),
              )}
            </ViewRow>
          ) : null}
        </section>

        <Divider />

        <section className="flex flex-col gap-2.5" aria-label={t("Filters")}>
          {showProjectScope && projectScope ? (
            <ViewRow label={t("Project")}>
              <GlobalProjectScopeBar {...projectScope} inline />
            </ViewRow>
          ) : null}
          {timeRows.length > 0
            ? choice({
                label: t("Time"),
                value: selectedTime,
                options: timeRows.map((item) => ({ value: item.id, label: item.label })),
                onChange: pickFilter,
              })
            : null}
          <FilterGroup label={t("Status")}>
            {statusRows.map((item) => {
              const Icon = STATUS_ICONS[item.id];
              return chip(
                item,
                Icon ? <Icon aria-hidden className="icon-xs" strokeWidth={1.5} /> : undefined,
                { accentWhenChecked: true, stretch: true },
              );
            })}
          </FilterGroup>
          <FilterGroup label={t("Show")}>
            {showRows.map((item) =>
              chip(item, undefined, {
                label: item.id === "background" ? t("Background") : item.label,
                accentWhenChecked: true,
                stretch: true,
              }),
            )}
          </FilterGroup>
          {providerRows.length > 0 ? (
            <FilterGroup label={t("Provider")}>
              {providerRows.map((item) =>
                chip(
                  item,
                  <HarnessIcon harness={item.id.slice("harness:".length) as HarnessId} />,
                  { accentWhenChecked: !allProvidersEnabled, stretch: true },
                ),
              )}
            </FilterGroup>
          ) : null}
        </section>

        {actions.length > 0 ? (
          <>
            <Divider />
            <div className="-mx-1 flex flex-col gap-0.5" data-view-actions="">
              {actions.map((action) => (
                <Button
                  key={action.id}
                  variant="item"
                  size="sm"
                  motion="none"
                  align="start"
                  fullWidth
                  startIcon={action.icon}
                  pressed={action.pressed}
                  data-view-action={action.id}
                  onClick={() => {
                    onClose();
                    onAction(action.id);
                  }}
                >
                  {action.label}
                </Button>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </Popover>
  );
}

/** Label pinned left, control pinned right so both edges form clean vertical rails. */
function ViewRow({
  label,
  group = false,
  children,
}: {
  label: string;
  group?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <Text
        as="span"
        size="caption"
        tone="muted"
        className="shrink-0"
        aria-hidden={group || undefined}
      >
        {label}
      </Text>
      {group ? (
        <div className="flex min-w-0 flex-wrap justify-end gap-1.5" role="group" aria-label={label}>
          {children}
        </div>
      ) : (
        <div className="flex min-w-0 justify-end">{children}</div>
      )}
    </div>
  );
}

/** Full-width chip strip so multi-option filters span edge-to-edge without ragged right gaps. */
function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Text as="span" size="caption" tone="muted" aria-hidden>
        {label}
      </Text>
      <div className="flex min-w-0 flex-wrap gap-1.5" role="group" aria-label={label}>
        {children}
      </div>
    </div>
  );
}
