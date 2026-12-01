import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { t } from "../../../shared/i18n";
import { pathKey } from "../../../shared/lib/paths";
import { Button } from "../../../shared/ui/Button";
import { Folder, FolderTree } from "../../../shared/ui/icons";
import {
  PickerFooter,
  PickerList,
  PopoverSearchHeader,
  pickerOptionText,
  usePickerList,
  type PickerOption,
} from "../../../shared/ui/picker";
import { Popover } from "../../../shared/ui/Popover";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Text } from "../../../shared/ui/Text";
import { useRemoteMachines } from "../../connections/public/connections";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import {
  isWorkspaceProjectGroup,
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupTree,
  projectOwnerGroupId,
  type ProjectGroup,
} from "../../projects/public/projectGroups";
import { projectDisplayName } from "../../projects/public/projectNames";
import {
  looksLikeProject,
  subscribeProjectPathsChanged,
  type RecentProject,
} from "../../projects/public/recents";
import {
  defaultsTargetLabel,
  isDefaultsTargetProtected,
  parseTargetValue,
  targetValue,
  type DefaultsTarget,
} from "../model/providerDefaultsDraft";

// Groups and their members are read from storage; the rail announces every change to them.
let groupsRevision = 0;
const groupsSnapshot = () => groupsRevision;
const subscribeGroups = (listener: () => void) =>
  subscribeProjectPathsChanged(() => {
    groupsRevision += 1;
    listener();
  });

const iconClass = "icon-sm shrink-0";

/**
 * Groups first, each followed by its workspaces, then projects: the open one, recent ones and
 * every grouped one. A project row names its group or workspace, and a project on another machine
 * names that machine instead of its address.
 */
export function defaultsTargetOptions(
  cwd: string | undefined,
  recents: readonly RecentProject[],
  groups: readonly ProjectGroup[],
  assignments: Record<string, string>,
  machineName: (environmentId: string) => string | undefined,
): PickerOption[] {
  const members = new Map<string, number>();
  for (const owner of Object.values(assignments)) members.set(owner, (members.get(owner) ?? 0) + 1);
  const tree = projectGroupTree(groups, assignments);
  const hasWorkspaces = tree.some(({ workspace }) => workspace);
  const options: PickerOption[] = tree.map(({ group, workspace, label }) => {
    const count = members.get(group.id) ?? 0;
    return {
      value: targetValue({ kind: "group", id: group.id }),
      title: label,
      icon: workspace ? (
        <FolderTree className={iconClass} aria-hidden />
      ) : (
        <Folder className={iconClass} aria-hidden />
      ),
      meta: count === 1 ? t("1 project") : t("{p0} projects", { p0: count }),
      group: hasWorkspaces ? t("Groups and workspaces") : t("Groups"),
    };
  });
  const names = new Map(tree.map(({ group, label }) => [group.id, label]));
  const seen = new Set<string>();
  for (const path of [cwd, ...recents.map((entry) => entry.path), ...Object.keys(assignments)]) {
    if (!path || !looksLikeProject(path) || seen.has(pathKey(path))) continue;
    seen.add(pathKey(path));
    const remote = parseRemotePath(path);
    const owner = names.get(projectOwnerGroupId(path, groups, assignments) ?? "");
    const machine = remote
      ? (machineName(remote.environmentId) ?? t("Another computer"))
      : undefined;
    options.push({
      value: targetValue({ kind: "project", path }),
      title: projectDisplayName(path),
      textValue: `${projectDisplayName(path)} ${remote?.hostPath ?? path}`,
      meta: [owner, machine].filter(Boolean).join(" · ") || undefined,
      group: t("Projects"),
    });
  }
  return options;
}

/** "All projects", one target's name, or how many groups and projects are chosen. */
export function defaultsTargetsSummary(targets: readonly DefaultsTarget[]): string {
  const chosen = targets.filter((target) => target.kind !== "global");
  if (!chosen.length) return t("All projects");
  if (chosen.length === 1) return defaultsTargetLabel(chosen[0]!);
  // Workspaces are not counted as groups; the open list says which is which.
  const groupIds = new Set(chosen.flatMap((target) => (target.kind === "group" ? target.id : [])));
  if (loadProjectGroups().some((g) => groupIds.has(g.id) && isWorkspaceProjectGroup(g)))
    return t("{p0} selected", { p0: chosen.length });
  const groups = groupIds.size;
  const projects = chosen.length - groups;
  const parts = [
    groups === 1 ? t("1 group") : groups ? t("{p0} groups", { p0: groups }) : "",
    projects === 1 ? t("1 project") : projects ? t("{p0} projects", { p0: projects }) : "",
  ];
  return parts.filter(Boolean).join(", ");
}

/** What the scope control decides, for the information popover beside its group's title. */
export function defaultsScopeInfo(scoped: boolean, projectsOnlyChats: boolean): ReactNode {
  return (
    <InfoPopover label={t("Where these settings apply")}>
      <Text as="p" size="caption">
        {scoped
          ? t(
              "These settings apply to the chosen groups and projects. A group's settings also apply to projects added to it later; a project's own value wins. A row with a reset button differs from what it inherits.",
            )
          : t(
              "Every new conversation starts with these settings. A group or project uses them for each setting it does not change.",
            )}
      </Text>
      {scoped && projectsOnlyChats ? (
        <Text as="p" size="caption">
          {t(
            "Global settings apply to chats and unattended work. Project, group and workspace settings apply to chats only.",
          )}
        </Text>
      ) : null}
    </InfoPopover>
  );
}

/**
 * Where the edits below apply: all projects, or any mix of groups and projects at once. It sits
 * in the heading of the first group it governs, so the targets are read before a value is
 * changed. A group saves its own layer, so projects added to it later follow it.
 *
 * Locked and hidden groups and projects are never listed, named or counted. One that was chosen
 * before it was protected stays chosen until the owner switches to All projects.
 */
export function ProviderDefaultsScope({
  targets,
  cwd,
  recents,
  onTargetsChange,
}: {
  targets: readonly DefaultsTarget[];
  /** The open project; it is offered even before it is in the recents. */
  cwd?: string;
  recents?: RecentProject[];
  onTargetsChange: (targets: DefaultsTarget[]) => void;
}) {
  useSyncExternalStore(subscribeGroups, groupsSnapshot, groupsSnapshot);
  const lock = useLockSnapshot();
  const { machines } = useRemoteMachines();
  const anchor = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const countId = useId();
  const [open, setOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [query, setQuery] = useState("");
  const chosen = targets.filter((target) => target.kind !== "global");
  const concealed = chosen.filter((target) => isDefaultsTargetProtected(target, lock));
  const shown = chosen.filter((target) => !concealed.includes(target));
  const values = shown.map(targetValue);
  const scoped = choosing || chosen.length > 0;
  const groups = loadProjectGroups().filter((group) => !lock.lockedGroupIds.has(group.id));
  const assignments = Object.fromEntries(
    Object.entries(loadProjectGroupAssignments(groups)).filter(
      ([path]) => !isProjectLockedIn(lock, path),
    ),
  );
  const options = defaultsTargetOptions(
    cwd && !isProjectLockedIn(lock, cwd) ? cwd : undefined,
    (recents ?? []).filter((entry) => !isProjectLockedIn(lock, entry.path)),
    groups,
    assignments,
    (environmentId) => machines.find((machine) => machine.environmentId === environmentId)?.name,
  );
  const needle = query.trim().toLocaleLowerCase();
  const visible = needle
    ? options.filter((option) => pickerOptionText(option).toLocaleLowerCase().includes(needle))
    : options;
  const offered = new Set(options.map((option) => option.value));
  const change = (next: string[]) =>
    onTargetsChange([
      ...next.filter((value) => offered.has(value)).map(parseTargetValue),
      ...concealed,
    ]);
  const list = usePickerList({
    options: visible,
    multiple: true,
    value: values,
    onChange: change,
    inputRef: search,
    resetKey: `${open}:${query}`,
  });
  const close = () => {
    setOpen(false);
    setQuery("");
    if (!values.length) setChoosing(false);
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <SegmentedControl
        label={t("Where these settings apply")}
        value={scoped ? "scoped" : "global"}
        options={[
          { value: "global", label: t("All projects") },
          { value: "scoped", label: t("Groups and projects") },
        ]}
        onValueChange={(next) => {
          if (next === "scoped") {
            setChoosing(true);
            setOpen(true);
            return;
          }
          setChoosing(false);
          if (chosen.length) onTargetsChange([{ kind: "global" }]);
        }}
      />
      {scoped ? (
        <Button
          ref={anchor}
          size="sm"
          aria-haspopup="dialog"
          expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
        >
          {values.length ? defaultsTargetsSummary(shown) : t("Choose groups or projects")}
        </Button>
      ) : null}
      {open ? (
        <Popover
          anchor={anchor}
          side="bottom"
          align="start"
          maxHeight={520}
          flow="auto"
          kind="dialog"
          aria-label={t("Choose groups or projects")}
          onDismiss={close}
          variant="panel"
        >
          <PopoverSearchHeader
            {...list.searchProps}
            label={t("Search groups and projects")}
            value={query}
            onValueChange={setQuery}
          />
          <PickerList
            label={t("Choose groups or projects")}
            controller={list}
            className="min-h-0 overflow-y-auto"
          />
          <PickerFooter align="between">
            <Text size="caption" tone="secondary" id={countId}>
              {values.length
                ? t("{p0} selected", { p0: values.length })
                : t("Choose at least one group or project.")}
            </Text>
            <Button onClick={close} aria-describedby={countId}>
              {t("Done")}
            </Button>
          </PickerFooter>
        </Popover>
      ) : null}
    </div>
  );
}
