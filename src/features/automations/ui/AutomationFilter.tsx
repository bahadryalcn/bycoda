import { useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { FilterTrigger } from "../../../shared/ui/FilterTrigger";
import { Popover } from "../../../shared/ui/Popover";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { TextField } from "../../../shared/ui/TextField";

/** Search, project and status in one popover with a single reset. */
export function AutomationFilter({
  query,
  status,
  project,
  projects,
  onQueryChange,
  onStatusChange,
  onProjectChange,
  onReset,
}: {
  query: string;
  status: string;
  project: string;
  projects: ReadonlyMap<string, string>;
  onQueryChange: (query: string) => void;
  onStatusChange: (status: string) => void;
  onProjectChange: (project: string) => void;
  onReset: () => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const activeCount = Number(!!query.trim()) + Number(status !== "all") + Number(project !== "all");
  return (
    <>
      <FilterTrigger
        ref={button}
        type="button"
        label={t("Filter automations")}
        activeCount={activeCount}
        onReset={onReset}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      />
      {open ? (
        <Popover
          anchor={button}
          kind="dialog"
          aria-label={t("Filter automations")}
          onDismiss={() => setOpen(false)}
          size="md"
          variant="panel"
          className="space-y-2"
        >
          <TextField
            label={t("Filter automations")}
            type="search"
            autoFocus
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
          {projects.size > 1 || project !== "all" ? (
            <SearchableSelect
              hideLabel
              label={t("Project")}
              value={project}
              options={[
                { value: "all", label: t("All projects"), pinned: true },
                ...Array.from(projects, ([value, label]) => ({ value, label })),
              ]}
              onChange={onProjectChange}
            />
          ) : null}
          <SearchableSelect
            hideLabel
            label={t("Status")}
            value={status}
            searchable={false}
            options={[
              { value: "all", label: t("All") },
              { value: "active", label: t("Active") },
              { value: "paused", label: t("Paused") },
              { value: "attention", label: t("Needs attention") },
            ]}
            onChange={onStatusChange}
          />
        </Popover>
      ) : null}
    </>
  );
}
