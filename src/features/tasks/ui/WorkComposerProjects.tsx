import { t, useFormat, useLocale } from "../../../shared/i18n";
import { ActionHost, InlineAction } from "../../../shared/ui/ActionHost";
import { SearchableSelect, type SearchableSelectOption } from "../../../shared/ui/SearchableSelect";
import { Text } from "../../../shared/ui/Text";
import { X } from "../../../shared/ui/icons";
import { WORK_DRAFT_MAX_PROJECTS } from "../../../shared/model/host-contracts/work-draft";
import { TaskFormRow } from "./TaskFormFields";

/**
 * A plan's other projects, after the lead project chosen in the chips; all on the lead's machine,
 * at most `WORK_DRAFT_MAX_PROJECTS` in all. Each runs in its project's own checkout.
 */
export function WorkComposerProjects({
  projects,
  options,
  labelFor,
  disabled,
  onChange,
}: {
  projects: readonly string[];
  /** The lead's machine's projects that are not chosen yet. */
  options: SearchableSelectOption[];
  labelFor: (cwd: string) => string;
  disabled?: boolean;
  onChange: (projects: string[]) => void;
}) {
  useLocale();
  const format = useFormat();
  if (!projects.length && !options.length) return null;
  const full = projects.length + 1 >= WORK_DRAFT_MAX_PROJECTS;
  return (
    <>
      <TaskFormRow label={t("Other projects")}>
        {full ? (
          <Text size="caption" tone="muted">
            {t("Up to {p0} projects", { p0: format.formatNumber(WORK_DRAFT_MAX_PROJECTS) })}
          </Text>
        ) : (
          <SearchableSelect
            hideLabel
            menuWidth={420}
            variant="pill"
            align="end"
            label={t("Add project")}
            placeholder={t("Add project")}
            value=""
            disabled={disabled || options.length === 0}
            options={options}
            onChange={(cwd) => onChange([...projects, cwd])}
          />
        )}
      </TaskFormRow>
      {projects.map((cwd) => {
        const label = labelFor(cwd);
        return (
          <ActionHost
            key={cwd}
            role="group"
            aria-label={label}
            data-plan-project={cwd}
            className="composer-project-row"
          >
            <Text truncate size="secondary" tone="primary">
              {label}
            </Text>
            <InlineAction
              reveal="always"
              label={t("Remove {p0}", { p0: label })}
              onClick={() => onChange(projects.filter((entry) => entry !== cwd))}
            >
              <X />
            </InlineAction>
          </ActionHost>
        );
      })}
    </>
  );
}
