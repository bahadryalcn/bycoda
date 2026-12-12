import { useState } from "react";
import { useFormat, useT } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../shared/ui/DropdownMenu";
import { Text } from "../../shared/ui/Text";
import { ChevronsUpDown, Folder, StandaloneChat, X } from "../../shared/ui/icons";
import { PROJECTLESS_GROUP_KEY } from "../../features/sessions/model/globalSessionSections";
import { SessionProjectIcon } from "../../features/projects/ui/useSessionProjectAppearance";

export type GlobalScopeProject = {
  /** Primary scope key stored in `GlobalSessionListPrefs.scopedProjects` (`projectKey(cwd)` or `~`). */
  key: string;
  /** Stored path for displaying the project's icon and name; empty for `No project`. */
  cwd: string;
  /** Localized display name of the project. */
  label: string;
};

/**
 * Compact project-scope filter control for All sessions: lets the owner focus on one or several
 * projects without leaving the All sessions inbox, and reveals an active session's project if
 * it lies outside the chosen scope.
 */
export function GlobalProjectScopeBar({
  projects,
  hasProjectless,
  scopedProjects,
  hiddenActiveProject,
  onChange,
  inline = false,
}: {
  projects: readonly GlobalScopeProject[];
  hasProjectless: boolean;
  scopedProjects: readonly string[];
  /** Set when the currently active conversation belongs to a project excluded by the scope. */
  hiddenActiveProject: { key: string; label: string } | null;
  onChange: (next: string[]) => void;
  /** Renders flush inside a filter row (SidebarViewPopover) without standalone bar padding. */
  inline?: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  if (!projects.length && !hasProjectless && !scopedProjects.length) return null;

  const selectedSet = new Set(scopedProjects);
  const selectedProjects = projects.filter((project) => selectedSet.has(project.key));
  const includesProjectless = selectedSet.has(PROJECTLESS_GROUP_KEY);
  const activeCount = selectedProjects.length + (includesProjectless ? 1 : 0);

  const singleProject =
    activeCount === 1 && selectedProjects.length === 1 ? selectedProjects[0] : null;
  const triggerLabel =
    activeCount === 0
      ? t("All projects")
      : singleProject
        ? singleProject.label
        : activeCount === 1 && includesProjectless
          ? t("Standalone chats")
          : t("{p0} projects", { p0: format.formatNumber(activeCount) });

  const startIcon = singleProject ? (
    <SessionProjectIcon cwd={singleProject.cwd} />
  ) : activeCount === 1 && includesProjectless ? (
    <StandaloneChat className="icon-xs shrink-0" strokeWidth={1.5} />
  ) : (
    <Folder className="icon-xs shrink-0" strokeWidth={1.5} />
  );

  const toggleProject = (key: string) => {
    const next = new Set(scopedProjects);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange([...next]);
  };

  const items: DropdownMenuItem[] = [
    {
      kind: "item",
      id: "__all__",
      label: t("All projects"),
      icon: <Folder className="icon-sm" strokeWidth={1.5} />,
      checked: activeCount === 0,
      selectionRole: "radio",
    },
    ...(projects.length || hasProjectless ? [{ kind: "sep" as const }] : []),
    ...projects.map((project): DropdownMenuItem => ({
      kind: "item",
      id: `project:${project.key}`,
      label: project.label,
      icon: <SessionProjectIcon cwd={project.cwd} />,
      checked: selectedSet.has(project.key),
    })),
    ...(hasProjectless
      ? [
          {
            kind: "item" as const,
            id: `project:${PROJECTLESS_GROUP_KEY}`,
            label: t("Standalone chats"),
            icon: <StandaloneChat className="icon-sm shrink-0" strokeWidth={1.5} />,
            checked: includesProjectless,
          },
        ]
      : []),
  ];

  return (
    <div
      data-global-project-scope=""
      className={
        inline
          ? "inline-flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1"
          : "flex shrink-0 items-center gap-1 px-2 pt-1.5 pb-0.5"
      }
    >
      <Button
        variant={inline ? "outline" : "chip"}
        tone={inline && activeCount > 0 ? "accent" : "neutral"}
        size="xs"
        motion="none"
        selected={activeCount > 0}
        startIcon={startIcon}
        endIcon={<ChevronsUpDown className="icon-xs shrink-0" strokeWidth={1.5} />}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-label={t("Filter by project")}
        className="max-w-full"
        onClick={(event) => setAnchor((current) => (current ? null : event.currentTarget))}
      >
        <Text as="span" size="inherit" tone="inherit" truncate>
          {triggerLabel}
        </Text>
      </Button>
      {activeCount > 0 ? (
        <Button
          variant="ghost"
          size="xs"
          motion="none"
          iconOnly
          label={t("All projects")}
          onClick={() => onChange([])}
        >
          <X className="icon-xs shrink-0" strokeWidth={1.5} />
        </Button>
      ) : null}
      {hiddenActiveProject ? (
        <Button
          variant="ghost"
          size="xs"
          motion="none"
          className={inline ? "min-w-0" : "ms-auto min-w-0"}
          onClick={() => onChange([...scopedProjects, hiddenActiveProject.key])}
        >
          {t("Include {p0}", { p0: hiddenActiveProject.label })}
        </Button>
      ) : null}
      {anchor ? (
        <DropdownMenu
          anchor={anchor}
          label={t("Filter by project")}
          items={items}
          size="sm"
          align={inline ? "end" : "start"}
          closeOnSelect={false}
          onPick={(id) => {
            if (id === "__all__") {
              onChange([]);
              setAnchor(null);
              return;
            }
            if (id.startsWith("project:")) toggleProject(id.slice("project:".length));
          }}
          onClose={() => setAnchor(null)}
        />
      ) : null}
    </div>
  );
}
