import { Button } from "../../../shared/ui/Button";
import {
  type ExpandingButtonGroupItem,
  type ExpandingButtonGroupTriggerProps,
} from "../../../shared/ui/ButtonGroup";
import { useT } from "../../../shared/i18n";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { openExternal } from "../../../platform/tauri/openExternal";
import {
  listExternalEditors,
  openInExternalEditor,
  revealPath,
  type ExternalEditor,
} from "../../../platform/tauri/fs";
import { IS_MAC } from "../../../platform/tauri/platform";
import { isLocalProject } from "../model/recents";
import { ExplorerMenu, type ExplorerMenuItem } from "../../files/public/ExplorerMenu";

import { Modal } from "../../../shared/ui/Modal";
import { ExternalEditorIcon } from "./ExternalEditorIcon";
import { ProjectActionDialog } from "./ProjectActionDialog";
import { lazySurface } from "../../../shared/ui/lazySurface";
import type { DevServerStart, DevServerStartResult } from "../../host-tools/devServerTypes";
import { hostFeatureRequest } from "../../connections/public/hostFeatureClient";
import { RemoteActionError } from "../../connections/public/RemoteActionError";
import { describeRemoteError, type RemoteErrorView } from "../../connections/public/remoteFailure";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { hasActiveOverlay } from "../../../shared/ui/overlay";
import { shortcutMatches } from "../../settings/public/settings";
import { quickComposerShortcutLabel } from "../../quick-composer/model/quickComposerShortcut";
import {
  CodeBlock,
  FolderOpen,
  Globe,
  CheckList,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Search,
  Terminal,
  Wrench,
} from "../../../shared/ui/icons";
import {
  actionExpectedPort,
  loadProjectActions,
  saveProjectActions,
  projectActionShortcutError,
  PROJECT_ACTIONS_CHANGED,
  type ProjectAction,
} from "../model/projectActions";

const DevServersPanel = lazySurface(async () => ({
  default: (await import("../../host-tools/DevServersPanel")).DevServersPanel,
}));

const ICONS = {
  play: Play,
  terminal: Terminal,
  code: CodeBlock,
  globe: Globe,
  wrench: Wrench,
};
const emptyAction = (): ProjectAction => ({
  id: crypto.randomUUID(),
  name: "",
  icon: "play",
  command: "",
  url: "",
});
export type ProjectQuickActionsOverflow = {
  items: readonly DropdownMenuItem[];
  onPick: (id: string, anchor: HTMLElement | null) => void;
};

type ProjectQuickActionsProps = {
  cwd: string;
  actionsCwd?: string;
  onRun?: (action: ProjectAction) => void;
  shortcutsEnabled?: boolean;
  /** Frequent actions shown as header buttons, after the run action. */
  additionalItems?: readonly ExpandingButtonGroupItem[];
  /** Occasional actions listed in the "More actions" menu, above the project menus. Each needs `onSelect`. */
  overflowItems?: readonly ExpandingButtonGroupItem[];
  /** Structural control kept outside the action group, after a gap. */
  trailing?: ReactNode;
  /**
   * When provided, the parent hosts the overflow (`More actions`) menu inside its own single
   * `...` trigger instead of rendering a second `...` button beside it.
   */
  onOverflowMenu?: (read: (() => ProjectQuickActionsOverflow) | null) => void;
};

export function ProjectQuickActions(props: ProjectQuickActionsProps) {
  const { cwd, actionsCwd = cwd } = props;
  // Another project starts with closed menus, no draft or error, and no launch.
  return <ProjectQuickActionsFor key={JSON.stringify([cwd, actionsCwd])} {...props} />;
}

function ProjectQuickActionsFor({
  cwd,
  actionsCwd = cwd,
  onRun,
  shortcutsEnabled = true,
  additionalItems = [],
  overflowItems = [],
  trailing,
  onOverflowMenu,
}: ProjectQuickActionsProps) {
  const t = useT();
  const [menu, setMenu] = useState<{
    kind: "open" | "actions" | "more";
    anchor: HTMLElement;
  } | null>(null);
  const [editors, setEditors] = useState<ExternalEditor[]>([]);
  const [loading, setLoading] = useState(false);
  const [actions, setActions] = useState(() => loadProjectActions(actionsCwd));
  const [draft, setDraft] = useState<ProjectAction | null>(null);
  const [error, setError] = useState<RemoteErrorView | null>(null);
  const fail = (reason: unknown) => setError(describeRemoteError(reason));
  const [editing, setEditing] = useState(false);
  const [launch, setLaunch] = useState<{
    input: DevServerStart;
    result?: DevServerStartResult;
    pending?: boolean;
  }>();
  const pendingLaunch = useRef(false);
  const launchGeneration = useRef(0);
  const local = isLocalProject(cwd);
  const moreTrigger = useRef<HTMLButtonElement>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to project-action storage events and invalidates outstanding launches when the checkout changes.
  useEffect(() => {
    const reload = () => setActions(loadProjectActions(actionsCwd));
    reload();
    window.addEventListener(PROJECT_ACTIONS_CHANGED, reload);
    window.addEventListener("storage", reload);
    return () => {
      launchGeneration.current++;
      window.removeEventListener(PROJECT_ACTIONS_CHANGED, reload);
      window.removeEventListener("storage", reload);
    };
  }, [cwd, actionsCwd]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the native installed-editor inventory while its picker is open and retires the request when it closes.
  useEffect(() => {
    if (menu?.kind !== "open") return;
    let active = true;
    setLoading(true);
    void listExternalEditors()
      .then((values) => {
        if (active) setEditors(values);
      })
      .catch((reason: unknown) => {
        if (active) {
          setEditors([]);
          setError(describeRemoteError(reason));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [menu?.kind]);

  // The parent passes a new `onRun` as its own state changes (every streamed frame
  // for a session pane); a stable wrapper keeps `run` and the keyboard
  // listener below from being rebuilt for it.
  const onRunLatest = useStableCallback(onRun);
  const canRun = !!onRun;
  const run = useStableCallback((action: ProjectAction) => {
    setMenu(null);
    setError(null);
    if (action.devServer && action.command.trim()) {
      if (pendingLaunch.current) return;
      pendingLaunch.current = true;
      const revision = launchGeneration.current;
      const expectedPort = actionExpectedPort(action.url);
      const input = {
        name: action.name,
        command: action.command.trim(),
        cwd: parseRemotePath(cwd)?.hostPath ?? cwd,
        expectedPort,
      };
      setLaunch({ input, pending: true });
      void hostFeatureRequest<DevServerStartResult>(cwd, "dev.servers", "devServers.start", input)
        .then((result) => {
          if (revision === launchGeneration.current)
            setLaunch((current) => (current ? { input, result } : current));
        })
        .catch((reason: unknown) => {
          if (revision === launchGeneration.current) {
            setLaunch((current) => (current ? { input } : current));
            setError(describeRemoteError(reason));
          }
        })
        .finally(() => {
          if (revision === launchGeneration.current) pendingLaunch.current = false;
        });
      return;
    }
    if (action.command.trim()) onRunLatest?.(action);
    if (action.url.trim() && action.openUrlOnRun !== false)
      void openExternal(action.url.trim()).catch(fail);
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers a window keyboard listener for enabled project action shortcuts.
  useEffect(() => {
    if (!shortcutsEnabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || hasActiveOverlay()) return;
      const action = actions.find(
        (value) =>
          value.shortcut &&
          shortcutMatches(value.shortcut, event) &&
          !projectActionShortcutError(value.shortcut, actions, value.id),
      );
      if (!action || (action.command.trim() && !action.devServer && !canRun)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      run(action);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [actions, canRun, run, shortcutsEnabled]);

  const persist = (values: ProjectAction[], keepAdding = false) => {
    try {
      saveProjectActions(actionsCwd, values);
    } catch (reason) {
      // A browser storage failure, not a remote one: no Host text to disclose.
      setError({
        message: t("Could not save actions: {p0}", { p0: String(reason) }),
        details: "",
      });
      return false;
    }
    setActions(values);
    if (!keepAdding) setDraft(null);
    setError(null);
    return true;
  };
  const openItems: ExplorerMenuItem[] = [
    ...editors.map((editor) => ({
      kind: "item" as const,
      id: editor.id,
      label: editor.name,
      icon: <ExternalEditorIcon id={editor.id} />,
    })),
    ...(loading
      ? [
          {
            kind: "item" as const,
            id: "loading",
            label: t("Finding installed editors…"),
            icon: <Search className="icon-sm" strokeWidth={1.5} />,
            disabled: true,
          },
        ]
      : []),
    ...(editors.length || loading ? [{ kind: "sep" as const }] : []),
    {
      kind: "item",
      id: "folder",
      label: IS_MAC ? t("Finder") : t("File Explorer"),
      icon: <FolderOpen tone="warning" className="icon-sm" strokeWidth={1.5} />,
    },
  ];
  const actionItems: ExplorerMenuItem[] = [
    // One click runs an action; editing is a separate submenu below.
    ...actions.map((action) => {
      const Icon = ICONS[action.icon];
      return {
        kind: "item" as const,
        id: `run:${action.id}`,
        label: action.name,
        description: action.command || action.url,
        shortcut: action.shortcut ? quickComposerShortcutLabel(action.shortcut) : undefined,
        icon: <Icon className="icon-sm" strokeWidth={1.5} />,
        disabled: Boolean(action.command.trim() && !action.devServer && !onRun),
      };
    }),
    ...(actions.length ? [{ kind: "sep" as const }] : []),
    {
      kind: "item",
      id: "add",
      label: t("Add action…"),
      icon: <Plus className="icon-sm" strokeWidth={1.5} />,
    },
    ...(actions.length
      ? [
          {
            kind: "item" as const,
            id: "edit-menu",
            label: t("Edit action"),
            icon: <Pencil className="icon-sm" strokeWidth={1.5} />,
            submenu: actions.map((action) => {
              const Icon = ICONS[action.icon];
              return {
                kind: "item" as const,
                id: `edit:${action.id}`,
                label: action.name,
                icon: <Icon className="icon-sm" strokeWidth={1.5} />,
              };
            }),
          },
        ]
      : []),
  ];
  const selected = actions[0];
  const SelectedIcon = selected ? ICONS[selected.icon] : Play;
  const actionsLabel = selected ? t("Project actions") : t("Add action…");
  const actionsIcon = selected ? (
    <CheckList className="icon-sm" strokeWidth={1.5} />
  ) : (
    <Plus className="icon-sm" strokeWidth={1.5} />
  );
  const openActions = (anchor: HTMLElement) => {
    if (selected) setMenu({ kind: "actions", anchor });
    else {
      setMenu(null);
      setEditing(false);
      setDraft(emptyAction());
    }
  };
  const onlyActions = !local && overflowItems.length === 0;
  const hostOverflow = Boolean(onOverflowMenu);
  const items: readonly ExpandingButtonGroupItem[] = [
    ...(selected
      ? [
          {
            id: "run-project-action",
            label: selected.name,
            shortcut: selected.shortcut ? quickComposerShortcutLabel(selected.shortcut) : undefined,
            ariaLabel: t("Run {p0}", { p0: selected.name }),
            // The name is the visible label; the tooltip adds only what it runs.
            tooltip: selected.command || selected.url,
            icon: <SelectedIcon className="icon-md" strokeWidth={1.5} />,
            disabled:
              Boolean(selected.command.trim() && !selected.devServer && !onRun) ||
              !!launch?.pending,
            onSelect: () => run(selected),
          },
        ]
      : []),
    ...additionalItems,
    ...(hostOverflow
      ? []
      : [
          {
            id: "more-actions",
            label: onlyActions ? actionsLabel : t("More actions"),
            icon: onlyActions ? (
              actionsIcon
            ) : (
              <MoreHorizontal className="icon-sm" strokeWidth={1.5} />
            ),
            render: (renderTrigger: (props: ExpandingButtonGroupTriggerProps) => ReactNode) =>
              renderTrigger({
                ref: moreTrigger,
                "aria-haspopup": onlyActions && !selected ? "dialog" : "menu",
                "aria-expanded": onlyActions && !selected ? undefined : menu != null,
                onSelect: () => {
                  setError(null);
                  const anchor = moreTrigger.current;
                  if (!anchor) return;
                  if (menu) setMenu(null);
                  else if (onlyActions) openActions(anchor);
                  else setMenu({ kind: "more", anchor });
                },
              }),
          },
        ]),
  ];
  // The project menus open in place of this one, at the same trigger.
  const moreItems: ExplorerMenuItem[] = [
    ...overflowItems.map((item) => ({
      kind: "item" as const,
      id: `item:${item.id}`,
      label: item.label,
      icon: item.icon,
      shortcut: item.shortcut ?? undefined,
      disabled: item.disabled,
      checked: item.active || undefined,
    })),
    ...(overflowItems.length ? [{ kind: "sep" as const }] : []),
    {
      kind: "item",
      id: "menu:actions",
      label: actionsLabel,
      icon: actionsIcon,
    },
    ...(local
      ? [
          {
            kind: "item" as const,
            id: "menu:open",
            label: t("Open project in"),
            icon: <FolderOpen className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
  ];
  const pickMore = (id: string, explicitAnchor?: HTMLElement | null) => {
    const anchor = explicitAnchor ?? menu?.anchor ?? null;
    if (id === "menu:actions" || id === "menu:open") {
      if (anchor && id === "menu:actions") openActions(anchor);
      else if (anchor) setMenu({ kind: "open", anchor });
      return;
    }
    setMenu(null);
    const item = overflowItems.find((value) => `item:${value.id}` === id);
    void Promise.resolve()
      .then(() => item?.onSelect?.())
      .catch(fail);
  };
  const mergedMenuItems: DropdownMenuItem[] = [
    ...overflowItems.map((item) => ({
      kind: "item" as const,
      id: `item:${item.id}`,
      label: item.label,
      icon: item.icon,
      shortcut: item.shortcut ?? undefined,
      disabled: item.disabled,
      checked: item.active || undefined,
    })),
    ...(overflowItems.length ? [{ kind: "sep" as const }] : []),
    {
      kind: "item",
      id: "menu:actions",
      label: actionsLabel,
      icon: actionsIcon,
    },
    ...(local
      ? [
          {
            kind: "item" as const,
            id: "menu:open",
            label: t("Open project in"),
            icon: <FolderOpen className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
  ];
  const overflowSnapshotRef = useRef<ProjectQuickActionsOverflow>({
    items: mergedMenuItems,
    onPick: pickMore,
  });
  const overflowRegisterRef = useRef(onOverflowMenu);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the hosted title-bar overflow reader pointing at the latest items and handlers without re-rendering the title bar on every stream frame.
  useLayoutEffect(() => {
    overflowSnapshotRef.current = { items: mergedMenuItems, onPick: pickMore };
    if (onOverflowMenu) overflowRegisterRef.current = onOverflowMenu;
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers and unregisters this pane's overflow reader with the title bar's single `...` menu.
  useEffect(() => {
    if (!hostOverflow) return;
    const register = overflowRegisterRef.current;
    register?.(() => overflowSnapshotRef.current);
    return () => {
      (overflowRegisterRef.current ?? register)?.(null);
    };
  }, [hostOverflow]);
  return (
    <div
      className="flex shrink-0 items-center gap-1 empty:hidden"
      data-no-drag
      data-tauri-drag-region="false"
      // Portal menus still bubble through this React owner into the draggable header.
      onPointerDown={(event) => event.stopPropagation()}
    >
      <ProjectQuickActionButtons items={items} onError={fail} />
      {trailing ? <div className="ms-1 flex items-center">{trailing}</div> : null}
      {menu ? (
        <ExplorerMenu
          key={menu.kind}
          anchor={menu.anchor}
          ariaLabel={
            menu.kind === "open"
              ? t("Open project in")
              : menu.kind === "more"
                ? t("More actions")
                : t("Project actions")
          }
          items={menu.kind === "open" ? openItems : menu.kind === "more" ? moreItems : actionItems}
          onClose={() => setMenu(null)}
          onPick={(id) => {
            if (menu.kind === "more") {
              pickMore(id);
            } else if (menu.kind === "open") {
              setMenu(null);
              void (id === "folder" ? revealPath(cwd) : openInExternalEditor(id, cwd)).catch(fail);
            } else if (id === "add") {
              setMenu(null);
              setEditing(false);
              setDraft(emptyAction());
            } else {
              const action = actions.find((value) => value.id === id.replace(/^(run|edit):/, ""));
              if (!action) return;
              if (id.startsWith("edit:")) {
                // `edit-menu` is only the submenu parent and never reaches here.
                setMenu(null);
                setEditing(true);
                setDraft({ ...action });
              } else run(action);
            }
          }}
        />
      ) : null}
      {error && !draft && !launch ? (
        <Modal title={t("Project action failed")} onClose={() => setError(null)} size="sm">
          <RemoteActionError error={error} />
        </Modal>
      ) : null}
      {launch ? (
        <Modal
          padding="none"
          title={t("Development servers")}
          size="lg"
          onClose={() => {
            setLaunch(undefined);
            setError(null);
          }}
        >
          <div className="host-tools host-tools-content">
            {error ? <RemoteActionError error={error} /> : null}
            <DevServersPanel cwd={cwd} launch={launch} />
          </div>
        </Modal>
      ) : null}
      {draft ? (
        <ProjectActionDialog
          key={draft.id}
          action={draft}
          actions={actions}
          cwd={cwd}
          editing={editing}
          error={error}
          onClose={() => {
            setDraft(null);
            setError(null);
          }}
          onDelete={() => persist(actions.filter((action) => action.id !== draft.id))}
          onSave={(saved) =>
            persist(
              editing
                ? actions.map((action) => (action.id === saved.id ? saved : action))
                : [...actions, saved],
              !editing,
            )
          }
        />
      ) : null}
    </div>
  );
}

function ProjectQuickActionButtons({
  items,
  onError,
}: {
  items: readonly ExpandingButtonGroupItem[];
  onError: (reason: unknown) => void;
}) {
  return items.map((item) => {
    const renderTrigger = (trigger: ExpandingButtonGroupTriggerProps = {}) => (
      <ProjectQuickActionTrigger key={item.id} {...trigger} item={item} onError={onError} />
    );
    return item.render ? item.render(renderTrigger) : renderTrigger();
  });
}

function ProjectQuickActionTrigger({
  item,
  onError,
  ref,
  ariaLabel,
  disabled,
  onSelect,
  ...props
}: ExpandingButtonGroupTriggerProps & {
  item: ExpandingButtonGroupItem;
  onError: (reason: unknown) => void;
}) {
  const t = useT();
  return (
    <Button
      ref={ref}
      iconOnly
      label={ariaLabel ?? item.ariaLabel ?? item.label}
      tooltip={item.tooltip ?? item.label}
      shortcut={item.shortcut}
      variant="ghost"
      size="sm"
      motion="none"
      selected={item.active}
      tone={item.tone}
      disabled={disabled ?? item.disabled}
      disabledReason={(disabled ?? item.disabled) ? t("Not available right now.") : undefined}
      aria-haspopup={props["aria-haspopup"]}
      aria-expanded={props["aria-expanded"]}
      data-tauri-drag-region="false"
      onClick={async () => {
        const select = onSelect ?? item.onSelect;
        if (!select) return;
        try {
          await select();
        } catch (reason) {
          onError(reason);
        }
      }}
      onContextMenu={
        item.onOpenContextMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              item.onOpenContextMenu?.(event.clientX, event.clientY);
            }
          : undefined
      }
      onKeyDown={
        item.onOpenContextMenu
          ? (event) => {
              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              item.onOpenContextMenu?.(rect.left, rect.bottom);
            }
          : undefined
      }
    >
      {item.icon}
    </Button>
  );
}
