import { withRoomPrivacyMutation } from "../../group-lock/model/roomPrivacyProjection";
import { getGroupLockView } from "../../group-lock/public/projectLock";
import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { TextField } from "../../../shared/ui/TextField";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { pathKey } from "../../../shared/lib/paths";
import { Popover } from "../../../shared/ui/Popover";
import {
  ArrowDown,
  ArrowUp,
  CheckCheck,
  Folder,
  FolderPlus,
  Trash2,
  Ungroup,
  X,
} from "../../../shared/ui/icons";
import { ExplorerMenu, type ExplorerMenuItem } from "../../files/public/ExplorerMenu";

import { selectProjectRange } from "../model/projectSelection";
import {
  assignProjectsToNamedGroup,
  isNamedGroupTarget,
  loadProjectGroups,
  loadProjectGroupAssignments,
  projectGroupEntries,
  projectGroupLabel,
  saveProjectGroupAssignments,
  type ProjectGroup,
} from "../model/projectGroups";
import { RemoveProjectDialog } from "./RemoveProjectDialog";

type Selection = {
  active: boolean;
  selected: ReadonlySet<string>;
  toggle: (path: string, range?: boolean, includeAnchor?: boolean) => void;
  rememberAnchor: (path: string) => void;
  clear: () => void;
  selectAll: () => void;
  openActions: (anchor: HTMLElement, point?: { x: number; y: number }) => void;
};
const Context = createContext<Selection | null>(null);
export const useProjectMultiSelect = () => useContext(Context);

type Props = {
  paths: string[];
  activePath?: string | null;
  rangePaths?: () => string[];
  groups: ProjectGroup[];
  busy: (path: string) => boolean;
  onMove: (selected: ReadonlySet<string>, step: -1 | 1) => void;
  canMove: (selected: ReadonlySet<string>, step: -1 | 1) => boolean;
  onRemove?: (paths: string[]) => void | Promise<void>;
  children: ReactNode;
};

/** The part of `list` that is still among the `current` project paths. */
function stillListed(list: string[], current: string[]): string[] {
  const available = new Set(current.map(pathKey));
  return list.filter((path) => available.has(pathKey(path)));
}

function remainingOrNull(list: string[], current: string[]): string[] | null {
  const remaining = stillListed(list, current);
  return remaining.length ? remaining : null;
}

export function ProjectMultiSelect({
  paths,
  activePath = null,
  rangePaths,
  groups,
  busy,
  onMove,
  canMove,
  onRemove,
  children,
}: Props) {
  const t = useT();
  const [stored, setStored] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [previousPath, setPreviousPath] = useState(activePath);
  if (previousPath !== activePath) {
    setPreviousPath(activePath);
    if (!stored.size) setAnchor(null);
  }
  const [menu, setMenu] = useState<{
    anchor: HTMLElement;
    point?: { x: number; y: number };
    /** Read when the menu opens, because React cannot see the saved assignments change. */
    assignments: Record<string, string>;
  } | null>(null);
  const [newGroupAnchor, setNewGroupAnchor] = useState<HTMLElement | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState(false);
  // A name that matches a group the user cannot see here; shown on the field, not as a save failure.
  const [nameTaken, setNameTaken] = useState(false);
  const [groupPending, setGroupPending] = useState(false);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const latestPaths = useStableCallback(() => paths);
  const [deletionStarted, setDeletionStarted] = useState(false);
  // A bulk removal can succeed for some projects before another fails. Keep
  // the failed/unprocessed part selected and retryable as the rail updates.
  if (deleting && deletionStarted) {
    const remaining = stillListed(deleting, paths);
    if (remaining.length !== deleting.length) setDeleting(remaining.length ? remaining : null);
  }
  const chosen = paths.filter((path) => stored.has(pathKey(path)));
  const active = chosen.length > 0;
  const selected = new Set(chosen.map(pathKey));
  const reset = () => {
    setDeletionStarted(false);
    setStored(new Set());
    setAnchor(null);
    setMenu(null);
    setNewGroupAnchor(null);
    setDeleting(null);
    setError(false);
    setNameTaken(false);
  };
  const selectAll = () => {
    setStored(new Set(paths.map(pathKey)));
  };
  const toggle = (path: string, range = false, includeAnchor = range) => {
    const allowed = new Set(paths.map(pathKey));
    if (!allowed.has(pathKey(path))) return;
    // Nested groups can interleave projects and subgroups. Follow the rendered order.
    const order =
      range && rangePaths ? rangePaths().filter((item) => allowed.has(pathKey(item))) : paths;
    const visible = (candidate: string | null) =>
      candidate && order.some((item) => pathKey(item) === pathKey(candidate)) ? candidate : null;
    const start = visible(anchor) ?? (range && !active ? visible(activePath) : null);
    setStored((current) => {
      const initial =
        !active && !range && includeAnchor && start != null ? new Set([pathKey(start)]) : current;
      return selectProjectRange(order, initial, start, path, range);
    });
    setAnchor(range ? (start ?? path) : path);
  };
  const moveTo = (groupId: string | null) => {
    void withRoomPrivacyMutation(() => {
      const assignments = loadProjectGroupAssignments();
      if (groupId && !loadProjectGroups().some((group) => group.id === groupId)) return false;
      for (const path of chosen) {
        if (groupId == null) delete assignments[pathKey(path)];
        else assignments[pathKey(path)] = groupId;
      }
      return saveProjectGroupAssignments(assignments, chosen);
    }).then(
      (saved) => setError(!saved),
      () => setError(true),
    );
  };
  const groupItems: ExplorerMenuItem[] = [
    {
      kind: "item",
      id: "new",
      label: t("New group…"),
      icon: <FolderPlus className="icon-sm" strokeWidth={1.5} />,
    },
    { kind: "sep" },
    ...projectGroupEntries(groups, menu?.assignments ?? {}).map((entry) => ({
      kind: "item" as const,
      id: `group:${entry.group.id}`,
      label: projectGroupLabel(entry, t),
      icon: <Folder className="icon-sm" strokeWidth={1.5} />,
    })),
    {
      kind: "item",
      id: "ungrouped",
      label: t("Ungrouped"),
      icon: <Ungroup className="icon-sm" strokeWidth={1.5} />,
    },
  ];
  const canDelete = chosen.length > 0 && !chosen.some(busy);
  const actionItems: ExplorerMenuItem[] = [
    {
      kind: "item",
      id: "all",
      label: t("Select all"),
      icon: <CheckCheck className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "clear",
      label: t("Clear selection"),
      disabled: !chosen.length,
      icon: <X className="icon-sm" strokeWidth={1.5} />,
    },
    { kind: "sep" },
    {
      kind: "item",
      id: "group",
      label: t("Move to group"),
      disabled: !chosen.length,
      icon: <Folder className="icon-sm" strokeWidth={1.5} />,
      submenu: groupItems,
    },
    {
      kind: "item",
      id: "up",
      label: t("Move up"),
      disabled: !canMove(selected, -1),
      icon: <ArrowUp className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "down",
      label: t("Move down"),
      disabled: !canMove(selected, 1),
      icon: <ArrowDown className="icon-sm" strokeWidth={1.5} />,
    },
    ...(onRemove
      ? [
          { kind: "sep" } as const,
          {
            kind: "item" as const,
            id: "delete",
            label: t("Delete selected"),
            danger: true,
            disabled: !canDelete,
            icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
            title: chosen.some(busy)
              ? t("Working projects cannot be deleted together.")
              : undefined,
          },
        ]
      : []),
  ];
  const openActions = useStableCallback((anchor: HTMLElement, point?: { x: number; y: number }) =>
    setMenu({ anchor, point, assignments: loadProjectGroupAssignments() }),
  );
  const pick = (id: string) => {
    const trigger = menu?.anchor ?? null;
    setMenu(null);
    if (id === "all") selectAll();
    else if (id === "clear") reset();
    else if (id === "up" || id === "down") onMove(selected, id === "up" ? -1 : 1);
    else if (id === "delete" && canDelete) {
      setDeletionStarted(false);
      setDeleting([...chosen]);
    } else if (id === "ungrouped") moveTo(null);
    else if (id.startsWith("group:")) moveTo(id.slice(6));
    else if (id === "new") {
      setName("");
      setError(false);
      setNameTaken(false);
      setNewGroupAnchor(trigger);
    }
  };
  const deletionValid =
    deleting != null && deleting.every((path) => selected.has(pathKey(path)) && !busy(path));
  return (
    <Context.Provider
      value={{
        active,
        selected,
        toggle,
        rememberAnchor: setAnchor,
        clear: reset,
        selectAll,
        openActions,
      }}
    >
      {error && !newGroupAnchor ? (
        <Alert tone="danger">{t("Could not save project changes. Try again.")}</Alert>
      ) : null}
      {children}
      {menu ? (
        <ExplorerMenu
          {...(menu.point ? { x: menu.point.x, y: menu.point.y } : { anchor: menu.anchor })}
          ariaLabel={t("Project options")}
          items={actionItems}
          onPick={pick}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {newGroupAnchor ? (
        <Popover
          anchor={newGroupAnchor}
          width={240}
          variant="compact"
          kind="dialog"
          aria-label={t("New group name")}
          onDismiss={() => {
            if (!groupPending) setNewGroupAnchor(null);
          }}
        >
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (groupPending || !chosen.length || !name.trim()) return;
              const { lockedGroupIds } = getGroupLockView().lock;
              const sameName = loadProjectGroups().filter(
                (group) => group.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
              );
              const reusable = sameName.some(
                (group) =>
                  isNamedGroupTarget(group, lockedGroupIds) &&
                  groups.some((allowed) => allowed.id === group.id),
              );
              if (sameName.length && !reusable) {
                setNameTaken(true);
                return;
              }
              setNameTaken(false);
              setGroupPending(true);
              void withRoomPrivacyMutation(
                () =>
                  !!assignProjectsToNamedGroup(
                    name,
                    chosen,
                    getGroupLockView().lock.lockedGroupIds,
                  ),
              )
                .then(
                  (saved) => {
                    setError(!saved);
                    if (saved) setNewGroupAnchor(null);
                  },
                  () => setError(true),
                )
                .finally(() => setGroupPending(false));
            }}
          >
            <TextField
              label={t("New group name")}
              id="project-selection-group-name"
              disabled={groupPending}
              autoFocus
              className="min-w-0"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setNameTaken(false);
              }}
              error={nameTaken ? t("A group with this name already exists") : undefined}
            />
            {error ? (
              <Alert tone="danger">{t("Could not save project changes. Try again.")}</Alert>
            ) : null}
            <div className="flex justify-end gap-1">
              <Button
                variant="ghost"
                size="sm"
                motion="none"
                type="button"
                onClick={() => setNewGroupAnchor(null)}
                disabled={groupPending}
                disabledReason={
                  groupPending ? t("Wait for the current operation to finish") : undefined
                }
              >
                {t("Cancel")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                motion="none"
                type="submit"
                disabled={groupPending || !chosen.length || !name.trim()}
                disabledReason={
                  groupPending
                    ? t("Wait for the current operation to finish")
                    : !chosen.length
                      ? t("Choose at least one project.")
                      : t("Enter a name.")
                }
                loading={groupPending}
              >
                {t("Group")}
              </Button>
            </div>
          </form>
        </Popover>
      ) : null}
      {deleting ? (
        <RemoveProjectDialog
          name={t("{p0} projects", { p0: deleting.length })}
          path={deleting[0]}
          paths={deleting}
          onCancel={() => setDeleting(null)}
          confirmDisabled={!deletionValid}
          onConfirm={async () => {
            if (!deletionValid) return;
            setDeletionStarted(true);
            try {
              if (onRemove) await onRemove([...deleting]);
            } catch (reason) {
              setDeleting(remainingOrNull(deleting, latestPaths()));
              throw reason;
            }
            reset();
          }}
        />
      ) : null}
    </Context.Provider>
  );
}
