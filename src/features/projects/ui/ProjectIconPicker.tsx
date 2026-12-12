import { Text } from "../../../shared/ui/Text";
import { Select } from "../../../shared/ui/Select";
import { Button } from "../../../shared/ui/Button";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { LiveText } from "../../../shared/ui/LiveText";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { Folder } from "../../../shared/ui/icons";
import { useT } from "../../../shared/i18n";
import { useState } from "react";
import { PROJECT_ICON_CATEGORIES, type ProjectIconCategory } from "../model/projectCodeIcons";
import { filterProjectMascots, projectMascot } from "../model/projectMascots";
import { ProjectMascot } from "./ProjectMascot";

export function ProjectIconPicker({
  project,
  name,
  color,
  folder = false,
  onPick,
}: {
  project: string;
  name: string | null;
  color?: string;
  folder?: boolean;
  onPick: (name: string | null) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ProjectIconCategory | "All">("All");
  const selected = projectMascot(project, name);
  const icons = filterProjectMascots(query, category);
  return (
    <div className="flex flex-col gap-2 px-0.5" data-project-icon-picker>
      <div className="flex items-center gap-2">
        {folder && name === null ? (
          <Folder className="size-6 shrink-0" strokeWidth={1.5} aria-hidden />
        ) : (
          <ProjectMascot
            project={project}
            name={selected.name}
            color={color}
            className="size-6 shrink-0"
          />
        )}
        <Text truncate as="p" size="caption" tone="secondary" className="min-w-0 flex-1">
          {folder ? (name === null ? t("Folder") : selected.label) : t("Project icon")}
        </Text>
        <Button
          variant="ghost"
          size="sm"
          motion="none"
          type="button"
          aria-label={folder ? t("Use default") : t("Use automatic project icon")}
          aria-pressed={name === null}
          onClick={() => onPick(null)}
        >
          {folder ? t("Default") : t("Auto")}
        </Button>
      </div>
      <div className="flex min-w-0 items-center gap-1.5">
        <SearchInput
          standalone
          appearance="field"
          type="search"
          aria-label={folder ? t("Search icons…") : t("Search project icons")}
          placeholder={t("Search icons…")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          containerClassName="min-w-0 flex-1"
        />
        <Select
          hideLabel
          label={folder ? t("Category") : t("Project icon category")}
          value={category}
          onValueChange={(next) => setCategory(next as ProjectIconCategory | "All")}
          className="shrink-0"
          options={[
            { value: "All", label: t("All types") },
            ...PROJECT_ICON_CATEGORIES.map((group) => ({ value: group, label: group })),
          ]}
        />
      </div>
      <div className="max-h-44 overflow-y-auto overscroll-contain">
        <RadioGroup
          variant="tiles"
          label={folder ? t("Icon") : t("Project icons")}
          value={folder && name === null ? "" : selected.name}
          onValueChange={onPick}
          tile={{ motion: "none", layout: "stacked" }}
          tileLayout="portrait"
          className={folder ? "grid-cols-3" : "grid-cols-5"}
          options={icons.map((icon) => ({
            value: icon.name,
            ariaLabel: folder ? icon.label : t("Project icon: {p0}", { p0: icon.label }),
            content: (
              <>
                <ProjectMascot project={project} name={icon.name} className="size-6 shrink-0" />
                <Text truncate size="caption" tone="secondary" className="max-w-full">
                  {icon.label.split(" / ")[0]}
                </Text>
              </>
            ),
          }))}
        />
        {icons.length === 0 ? (
          <EmptyState
            size="inline"
            kind="filtered"
            inset="panel"
            className="justify-center"
            description={t("No matching icons")}
          />
        ) : null}
      </div>
      <p className="sr-only">
        <LiveText text={t("{p0} matching icons", { p0: icons.length })} />
      </p>
    </div>
  );
}
