import { useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { LAYER } from "../../../shared/lib/layers";
import { FilterTrigger } from "../../../shared/ui/FilterTrigger";
import { Popover } from "../../../shared/ui/Popover";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { epicKey } from "../model/epicClient";
import { TASK_COLUMNS } from "../model/hostTasks";
import { ALL_EPICS } from "./TaskEpics";
import { columnLabel } from "../model/taskColumnLabel";
import { WORK_SOURCES, workSourceLabel } from "../model/workSource";
import { NO_SPRINT } from "./TasksViewFilter";

type Option = { value: string; label: string; description?: string; pinned?: boolean };

export type TaskToolbarFilterProps = {
  values: {
    project: string;
    status?: string;
    machine: string;
    epic: string;
    sprint: string;
    source: string;
    crew: string;
  };
  activeCount: number;
  machines: readonly { id: string; name: string }[];
  projects: Option[];
  epics: readonly { machineId: string; id: string; title: string }[];
  sprints: readonly { id: string; name: string }[];
  /** Crew definitions work on the board runs with. */
  crews: readonly { id: string; name: string }[];
  /** Show task-only filters (Status, Source, Team, Show epic). False on the Sprint catalog. */
  showTaskFilters?: boolean;
  /** Show the Sprint selector inside the Filter popover. False on the Sprints tab. */
  showSprintFilter?: boolean;
  onSource: (value: string) => void;
  onCrew: (value: string) => void;
  onProject: (value: string) => void;
  onMachine: (value: string) => void;
  onStatus: (value: string) => void;
  onEpic: (value: string) => void;
  onSprint: (value: string) => void;
  onReset: () => void;
};

/** A single scope and status filter, with one count and reset. */
export function TaskToolbarFilters({
  values,
  activeCount,
  machines,
  projects,
  epics,
  sprints,
  crews,
  showTaskFilters = true,
  showSprintFilter = true,
  onSource,
  onCrew,
  onProject,
  onMachine,
  onStatus,
  onEpic,
  onSprint,
  onReset,
}: TaskToolbarFilterProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <FilterTrigger
        ref={trigger}
        label={t("Filter")}
        activeCount={activeCount}
        onReset={onReset}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      />
      {open ? (
        <Popover
          kind="dialog"
          aria-label={t("Filter")}
          anchor={trigger}
          align="end"
          width={288}
          flow="scroll"
          variant="panel"
          onDismiss={() => setOpen(false)}
        >
          <div className="task-filter-popover">
            {machines.length > 1 ? (
              <SearchableSelect
                label={t("Server")}
                layer={LAYER.submenu}
                value={values.machine}
                options={[
                  { value: "all", label: t("All servers"), pinned: true },
                  ...machines.map((machine) => ({ value: machine.id, label: machine.name })),
                ]}
                onChange={onMachine}
              />
            ) : null}
            <SearchableSelect
              label={t("Project")}
              layer={LAYER.submenu}
              value={values.project}
              options={projects}
              onChange={onProject}
            />
            {showTaskFilters && values.status !== undefined ? (
              <SearchableSelect
                label={t("Status")}
                layer={LAYER.submenu}
                value={values.status}
                options={[
                  { value: "all", label: t("All") },
                  ...TASK_COLUMNS.map((status) => ({
                    value: status,
                    label: columnLabel(status),
                  })),
                  ...(values.status === "verifying"
                    ? [{ value: "verifying", label: t("Verifying") }]
                    : []),
                ]}
                onChange={onStatus}
              />
            ) : null}
            {showSprintFilter && (sprints.length > 0 || values.sprint) ? (
              <SearchableSelect
                label={t("Sprint")}
                layer={LAYER.submenu}
                value={values.sprint}
                options={[
                  { value: "", label: t("All sprints"), pinned: true },
                  { value: NO_SPRINT, label: t("No sprint"), pinned: true },
                  ...sprints.map((sprint) => ({ value: sprint.id, label: sprint.name })),
                ]}
                onChange={onSprint}
              />
            ) : null}
            {showTaskFilters ? (
              <>
                <SearchableSelect
                  label={t("Source")}
                  layer={LAYER.submenu}
                  searchable={false}
                  value={values.source}
                  options={[
                    { value: "all", label: t("All sources") },
                    ...WORK_SOURCES.map((source) => ({
                      value: source,
                      label: workSourceLabel(source),
                    })),
                  ]}
                  onChange={onSource}
                />
                {crews.length > 0 || values.crew !== "all" ? (
                  <SearchableSelect
                    label={t("Team")}
                    layer={LAYER.submenu}
                    value={values.crew}
                    options={[
                      { value: "all", label: t("All teams"), pinned: true },
                      ...crews.map((crew) => ({ value: crew.id, label: crew.name })),
                      ...(values.crew !== "all" && !crews.some((crew) => crew.id === values.crew)
                        ? [{ value: values.crew, label: values.crew }]
                        : []),
                    ]}
                    onChange={onCrew}
                  />
                ) : null}
                <SearchableSelect
                  label={t("Show epic")}
                  layer={LAYER.submenu}
                  value={values.epic}
                  options={[
                    { value: ALL_EPICS, label: t("All tasks") },
                    ...epics.map((epic) => ({
                      value: epicKey(epic.machineId, epic.id),
                      label: epic.title,
                    })),
                  ]}
                  onChange={onEpic}
                />
              </>
            ) : null}
          </div>
        </Popover>
      ) : null}
    </>
  );
}
