import { useAutomationAttentionCount } from "../../automations";
import type { ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { ShortcutKeys } from "../../../shared/ui/ShortcutKbd";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Heading } from "../../../shared/ui/Heading";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { SplitButton } from "../../../shared/ui/SplitButton";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { TabStrip } from "../../../shared/ui/Tabs";
import { TextField } from "../../../shared/ui/TextField";
import {
  Bot,
  CalendarDays,
  ChartBreakoutSquare,
  CheckList,
  Clock,
  LayoutGrid,
  ListBullet,
  Plus,
  FolderTree,
} from "../../../shared/ui/icons";
import { projectDisplayName } from "../../projects/public/projectNames";
import { sprintProjectKey } from "../model/hostSprints";
import { TaskToolbarFilters, type TaskToolbarFilterProps } from "./TaskToolbarFilters";
import { TaskBoardProblem, type TaskBoardProblemProps } from "./TasksViewDialogs";

/** Automations and Crews follow the workspace routes. */
export type TaskSection = "backlog" | "repeats" | "sprints" | "crews";
/** The retained tab; "reports" is the former name of Sprints. */
export type RetainedTaskSection = "backlog" | "sprints" | "reports";

export function normalizeTaskSection(section: RetainedTaskSection): "backlog" | "sprints" {
  return section === "reports" ? "sprints" : section;
}

type ProjectScope = { key: string; name: string; machineName: string; cwd: string };

/** Options of the project picker: all projects, the scoped path, then each known project. */
export function projectScopeOptions({
  t,
  projectLabels,
  projectFilter,
  selectedProject,
  projectScopes,
  currentSprint,
  cwd,
}: {
  t: (key: string) => string;
  projectLabels?: Record<string, string>;
  projectFilter: string;
  selectedProject: ProjectScope | undefined;
  projectScopes: readonly ProjectScope[];
  currentSprint: { projects: readonly { environmentId: string; projectId: string }[] } | undefined;
  cwd: string | undefined;
}) {
  const pathScope = projectFilter.startsWith("path:");
  return [
    { value: "all", label: t("All projects"), pinned: true },
    ...(pathScope && !selectedProject
      ? [{ value: projectFilter, label: projectDisplayName(cwd || "", projectLabels) }]
      : []),
    ...projectScopes
      .filter(
        (project) =>
          !currentSprint ||
          currentSprint.projects.some((member) => sprintProjectKey(member) === project.key) ||
          project.key === projectFilter,
      )
      .map((project) => ({
        value: project.key,
        label: `${project.name}, ${project.machineName}`,
        description: project.cwd,
      })),
    ...(selectedProject && pathScope
      ? [
          {
            value: projectFilter,
            label: `${selectedProject.name}, ${selectedProject.machineName}`,
          },
        ]
      : []),
  ];
}

type TaskToolbarProps = {
  statusControl: ReactNode;
  jumpRef: React.Ref<HTMLButtonElement>;
  onJump: () => void;
  section: TaskSection;
  onSection: (value: TaskSection) => void;
  search: { visible: boolean; value: string; onChange: (value: string) => void };
  view: { visible: boolean; list: boolean; onList: (list: boolean) => void };
  newReviewNotes: number;
  /** Compact active server/project scope label when narrowed in the filter popover. */
  scopeLabel?: string;
  filters: TaskToolbarFilterProps & { visible: boolean };
  select: { visible: boolean; active: boolean; disabled: boolean; onToggle: () => void };
  menu: { onPick: (id: string) => void };
  phase: string;
  problem: TaskBoardProblemProps | null;
  create: { visible: boolean; disabled: boolean; onCreate: () => void };
  epic: { disabled: boolean; onCreate: () => void };
  onCreateRepeat?: () => void;
  addSteward?: { disabled: boolean; onCreate: () => void };
};

export function TaskCreationSplit({
  create,
  epic,
  onCreateRepeat,
}: Pick<TaskToolbarProps, "create" | "epic" | "onCreateRepeat">) {
  const t = useT();
  return (
    <SplitButton
      variant="primary"
      size="sm"
      type="button"
      label={t("New work")}
      menuLabel={t("More creation options")}
      startIcon={<Plus className="icon-sm" />}
      onClick={create.onCreate}
      disabled={create.disabled}
      menuDisabled={epic.disabled && (!onCreateRepeat || create.disabled)}
      actions={[
        {
          id: "epic",
          label: t("New epic"),
          disabled: epic.disabled,
          icon: <FolderTree className="icon-sm" />,
          popup: "dialog",
          onSelect: epic.onCreate,
        },
        ...(onCreateRepeat
          ? [
              {
                id: "automation",
                label: t("New automation"),
                icon: <Clock className="icon-sm" />,
                popup: "dialog" as const,
                disabled: create.disabled,
                onSelect: onCreateRepeat,
              },
            ]
          : []),
      ]}
    />
  );
}

export function TaskToolbar({
  statusControl,
  jumpRef,
  onJump,
  section,
  onSection,
  search,
  view,
  newReviewNotes,
  scopeLabel,
  filters,
  select,
  menu,
  phase,
  problem,
  create,
  epic,
  onCreateRepeat,
  addSteward,
}: TaskToolbarProps) {
  const t = useT();
  const attention = useAutomationAttentionCount();
  return (
    <header
      {...surfaceAttributes({ frame: "pane", edge: "block-end" }, "task-board-toolbar")}
      data-remote-data-state={phase}
      data-compact-toolbar={!search.visible && !view.visible ? "" : undefined}
    >
      <Heading size="page" className="sr-only">
        {t("Workflows")}
      </Heading>
      <div className="task-board-navigation">
        <TabStrip
          label={t("Workflows sections")}
          value={section}
          items={[
            {
              value: "backlog",
              label: t("Work items"),
              icon: <CheckList aria-hidden className="icon-sm" />,
              count: newReviewNotes || undefined,
              countLabel:
                newReviewNotes === 1
                  ? t("{p0} new review note", { p0: newReviewNotes })
                  : t("{p0} new review notes", { p0: newReviewNotes }),
            },
            {
              value: "sprints",
              label: t("Sprints"),
              icon: <CalendarDays aria-hidden className="icon-sm" />,
            },
            {
              value: "repeats",
              label: t("Automations"),
              count: attention || undefined,
              countLabel: attention ? t("{p0} need attention", { p0: attention }) : undefined,
              icon: <Clock aria-hidden className="icon-sm" />,
            },
            {
              value: "crews",
              label: t("Crews"),
              icon: <Bot aria-hidden className="icon-sm" />,
            },
          ]}
          onValueChange={onSection}
        />
        {section === "repeats" && addSteward ? (
          <div className="task-board-commands">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              aria-haspopup="dialog"
              onClick={addSteward.onCreate}
              disabled={addSteward.disabled}
              disabledReason={t("Finish or close the open steward form first.")}
              tooltip={t("A steward scans its project on a schedule and suggests work.")}
              startIcon={<Plus className="icon-sm" />}
            >
              {t("Add steward")}
            </Button>
          </div>
        ) : null}
        {section !== "repeats" && section !== "crews" ? (
          <div className="task-board-commands">
            <Button
              ref={jumpRef}
              variant="chip"
              size="sm"
              aria-haspopup="dialog"
              onClick={onJump}
              label={t("Quick jump")}
            >
              {t("Quick jump")}
              <ShortcutKeys shortcut="Mod+K" size="xs" className="shrink-0" />
            </Button>
            {select.visible ? (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                label={t("Select tasks")}
                tooltip={t("Select tasks")}
                pressed={select.active}
                disabled={select.disabled}
                disabledReason={t("Wait for the current operation to finish")}
                onClick={select.onToggle}
              >
                <CheckList className="icon-sm" />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              label={t("Compare accepted results")}
              tooltip={t("Compare accepted results")}
              aria-haspopup="dialog"
              onClick={() => menu.onPick("metrics")}
            >
              <ChartBreakoutSquare className="icon-sm" />
            </Button>
            {create.visible ? (
              <TaskCreationSplit create={create} epic={epic} onCreateRepeat={onCreateRepeat} />
            ) : null}
          </div>
        ) : null}
      </div>
      {problem || statusControl || search.visible || filters.visible || view.visible ? (
        <div className="task-board-actions">
          {problem ? <TaskBoardProblem {...problem} /> : null}
          {search.visible ? (
            <TextField
              fieldClassName="task-search-field"
              label={t("Search tasks")}
              hideLabel
              placeholder={t("Search tasks")}
              type="search"
              value={search.value}
              onChange={(event) => search.onChange(event.currentTarget.value)}
            />
          ) : null}
          {statusControl}
          {scopeLabel ? (
            <Badge tone="neutral" size="sm" data-scope-badge="">
              {scopeLabel}
            </Badge>
          ) : null}
          {filters.visible ? <TaskToolbarFilters {...filters} /> : null}
          {view.visible ? (
            <SegmentedControl
              label={t("Task view")}
              value={view.list ? "list" : "board"}
              options={[
                {
                  value: "list",
                  label: t("List view"),
                  icon: <ListBullet className="icon-sm" />,
                  iconOnly: true,
                },
                {
                  value: "board",
                  label: t("Board view"),
                  icon: <LayoutGrid className="icon-sm" />,
                  iconOnly: true,
                },
              ]}
              onValueChange={(value) => view.onList(value === "list")}
            />
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
