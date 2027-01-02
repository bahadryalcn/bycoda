import { MetaLine } from "../../../shared/ui/MetaLine";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { t, useFormat, useLocale } from "../../../shared/i18n";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { CircleAlert, ListFilter, Pause, Play, Plus, Zap } from "../../../shared/ui/icons";
import { ListRow } from "../../../shared/ui/ListRow";
import { Modal } from "../../../shared/ui/Modal";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Text } from "../../../shared/ui/Text";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import { resolveTabGroupLabel } from "../../workspace/public/tabGroups";
import { automationKey } from "../model/automationKey";
import {
  automationLastRunSkipped,
  automationNeedsAttention,
  type AutomationOverviewCounts,
  type AutomationStatusFilter,
} from "../model/automationOverview";
import type { Automation } from "../model/automations";

export type AutomationCommandDialogProps = {
  automations: readonly Automation[];
  groupLabels: Record<string, string>;
  counts: AutomationOverviewCounts;
  statusFilter: AutomationStatusFilter;
  onSelectAutomation: (automation: Automation) => void;
  onSelectStatus: (status: AutomationStatusFilter) => void;
  onNewAutomation: () => void;
  onClose: () => void;
};

type CommandItem = {
  id: string;
  label: string;
  meta?: string[];
  keywords: string;
  icon: ReactNode;
  selected?: boolean;
  onSelect: () => void;
};

type CommandGroup = {
  id: string;
  label: string;
  items: CommandItem[];
};

function statusHint(automation: Automation): string {
  if (automation.host?.stale) return t("offline, last known");
  if (automation.host?.needsInput) return t("Needs input");
  if (automation.lastRunStatus === "failed") return t("Failed");
  if (automationLastRunSkipped(automation)) return t("Skipped");
  if (!automation.enabled) return t("Paused");
  return "";
}

/**
 * Keyboard quick-jump palette (`Mod+K`) for Automations.
 * Searches unlocked automations (with machine + project disambiguation when duplicate IDs exist),
 * status filter shortcuts, and quick actions while preserving draft discard guards.
 */
export function AutomationCommandDialog({
  automations,
  groupLabels,
  counts,
  statusFilter,
  onSelectAutomation,
  onSelectStatus,
  onNewAutomation,
  onClose,
}: AutomationCommandDialogProps) {
  useLocale();
  const { formatNumber } = useFormat();
  const lock = useLockSnapshot();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const keyboardNav = useRef(false);

  const unlocked = automations.filter((automation) => !isProjectLockedIn(lock, automation.cwd));
  const idCounts = new Map<string, number>();
  for (const automation of unlocked) {
    idCounts.set(automation.id, (idCounts.get(automation.id) ?? 0) + 1);
  }

  const automationItems: CommandItem[] = unlocked.map((automation) => {
    const project = automation.cwd
      ? resolveTabGroupLabel(projectKey(automation.cwd), groupLabels, projectName(automation.cwd))
      : t("General");
    const machineName = automation.host?.machineName;
    const duplicateId = (idCounts.get(automation.id) ?? 0) > 1;
    const hint = statusHint(automation);
    const metaParts = duplicateId
      ? [machineName ?? t("This computer"), project, hint]
      : [project, machineName, hint];
    const meta = metaParts.filter((part): part is string => !!part);
    const attention = automationNeedsAttention(automation);
    return {
      id: `automation:${automationKey(automation)}`,
      label: automation.name,
      meta,
      keywords: [
        automation.id,
        automation.prompt,
        automation.cwd,
        project,
        machineName ?? "",
        hint,
      ].join(" "),
      icon: attention ? (
        <CircleAlert className="icon-sm" tone="warning" aria-hidden />
      ) : (
        <Zap className="icon-sm" aria-hidden />
      ),
      onSelect: () => {
        // Close the command modal before opening so confirmDiscard never stacks under it.
        onClose();
        onSelectAutomation(automation);
      },
    };
  });

  const statusItems: CommandItem[] = [
    {
      id: "status:all",
      label: t("All"),
      meta: counts.all ? [formatNumber(counts.all)] : undefined,
      keywords: "all status filter reset",
      icon: <ListFilter className="icon-sm" aria-hidden />,
      selected: statusFilter === "all",
      onSelect: () => {
        onSelectStatus("all");
        onClose();
      },
    },
    {
      id: "status:active",
      label: t("Active"),
      meta: counts.active ? [formatNumber(counts.active)] : undefined,
      keywords: "active enabled running status filter",
      icon: <Play className="icon-sm" aria-hidden />,
      selected: statusFilter === "active",
      onSelect: () => {
        onSelectStatus("active");
        onClose();
      },
    },
    {
      id: "status:paused",
      label: t("Paused"),
      meta: counts.paused ? [formatNumber(counts.paused)] : undefined,
      keywords: "paused disabled stopped status filter",
      icon: <Pause className="icon-sm" aria-hidden />,
      selected: statusFilter === "paused",
      onSelect: () => {
        onSelectStatus("paused");
        onClose();
      },
    },
    {
      id: "status:attention",
      label: t("Needs attention"),
      meta: counts.needsAttention ? [formatNumber(counts.needsAttention)] : undefined,
      keywords: "needs attention failed error input status filter",
      icon: <CircleAlert className="icon-sm" aria-hidden />,
      selected: statusFilter === "attention",
      onSelect: () => {
        onSelectStatus("attention");
        onClose();
      },
    },
  ];

  const actionItems: CommandItem[] = [
    {
      id: "action:new-automation",
      label: t("New automation"),
      keywords: "create new automation repeat schedule",
      icon: <Plus className="icon-sm" aria-hidden />,
      onSelect: () => {
        onClose();
        onNewAutomation();
      },
    },
  ];

  const needle = query.trim().toLocaleLowerCase();
  const matches = (item: CommandItem) => {
    if (!needle) return true;
    return (
      item.label.toLocaleLowerCase().includes(needle) ||
      (item.meta?.some((part) => part.toLocaleLowerCase().includes(needle)) ?? false) ||
      item.keywords.toLocaleLowerCase().includes(needle)
    );
  };

  const groups: CommandGroup[] = [
    { id: "automations", label: t("Automations"), items: automationItems.filter(matches) },
    { id: "status", label: t("Status"), items: statusItems.filter(matches) },
    { id: "actions", label: t("Quick actions"), items: actionItems.filter(matches) },
  ].filter((group) => group.items.length > 0);

  const flatItems = groups.flatMap((group) => group.items);
  const clampedIndex = flatItems.length ? Math.min(activeIndex, flatItems.length - 1) : -1;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Scroll the active command row into view during keyboard navigation.
  useEffect(() => {
    if (!keyboardNav.current || clampedIndex < 0) return;
    keyboardNav.current = false;
    const target = listRef.current?.querySelector<HTMLElement>(
      `[data-command-index="${clampedIndex}"]`,
    );
    target?.scrollIntoView({ block: "nearest" });
  }, [clampedIndex]);

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (flatItems.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      keyboardNav.current = true;
      setActiveIndex((current) => (current + 1) % flatItems.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      keyboardNav.current = true;
      setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
    } else if (event.key === "Enter") {
      const target = flatItems[clampedIndex];
      if (!target) return;
      event.preventDefault();
      target.onSelect();
    }
  };

  let runningIndex = 0;

  return (
    <Modal
      title={t("Jump to…")}
      size="md"
      fitViewport={false}
      motion="none"
      initialFocus="[data-automation-command-search]"
      onClose={onClose}
    >
      <div
        className="flex min-h-0 min-w-0 flex-col gap-(--space-3)"
        data-automation-command-dialog=""
      >
        <SearchInput
          appearance="field"
          fieldSize="md"
          value={query}
          placeholder={t("Search automations, statuses, or actions…")}
          aria-label={t("Jump to…")}
          data-automation-command-search=""
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
        />
        <div
          ref={listRef}
          className="automation-command-list flex min-h-0 min-w-0 flex-col gap-(--space-3) overflow-y-auto"
        >
          {groups.length > 0 ? (
            groups.map((group) => (
              <div
                key={group.id}
                className="flex min-h-0 min-w-0 shrink-0 flex-none flex-col gap-(--space-1)"
              >
                <SectionLabel as="div" variant="inline">
                  {group.label}
                </SectionLabel>
                {group.items.map((item) => {
                  const index = runningIndex;
                  runningIndex += 1;
                  return (
                    <ListRow
                      key={item.id}
                      data-command-index={index}
                      active={index === clampedIndex}
                      selected={item.selected}
                      icon={item.icon}
                      trailing={item.meta ? <MetaLine items={item.meta} /> : undefined}
                      onMouseEnter={() => {
                        keyboardNav.current = false;
                        setActiveIndex(index);
                      }}
                      onClick={() => item.onSelect()}
                    >
                      <span className="flex min-w-0 flex-auto items-center gap-(--space-2)">
                        <Text size="secondary" tone="inherit" truncate>
                          {item.label}
                        </Text>
                      </span>
                    </ListRow>
                  );
                })}
              </div>
            ))
          ) : (
            <EmptyState
              size="inline"
              kind="filtered"
              description={t("No matches")}
              onReset={() => {
                setQuery("");
                setActiveIndex(0);
              }}
              resetLabel={t("Clear search")}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
