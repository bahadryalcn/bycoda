import {
  PickerFooter,
  PickerList,
  usePickerList,
  type PickerOption,
} from "../../../shared/ui/picker";
import { Popover } from "../../../shared/ui/Popover";
import { LAYER } from "../../../shared/lib/layers";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { PopoverSearchHeader } from "../../../shared/ui/PopoverSearchHeader";
import { useT } from "../../../shared/i18n";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useTabGroupLogos } from "../hooks/useTabGroupLogos";
import { basename } from "../../../platform/tauri/fs";
import { prettyParent, projectKey, projectName, readablePath } from "../../../shared/lib/paths";
import { useProjectPlaces } from "../hooks/useProjectPlaces";
import {
  looksLikeProject,
  isLocalProject,
  projectRailItemsFrom,
  useProjectRailLayout,
  sameProjectPath,
  type RecentProject,
} from "../model/recents";
import {
  resolveExplicitTabGroupColor,
  resolveTabGroupLabel,
  useResolvedTabGroupLogo,
  useTabGroupColors,
  useTabGroupCustomColors,
} from "../../workspace/model/tabGroups";
import { useProjectLabels } from "../model/projectNames";
import { Folder, Plus } from "../../../shared/ui/icons";
import { ProjectLogoIcon } from "./ProjectLogoIcon";
import { ProjectMascot } from "./ProjectMascot";
import { PROJECT_WINDOW_THRESHOLD, ProjectOptionIcon } from "./ProjectOptionIcon";

const PROJECT_PICKER_WIDTH = 420;

function ProjectPickerResults({
  choices,
  selected,
  searchRef,
  onPick,
}: {
  choices: readonly (PickerOption & { searchText: string })[];
  selected?: string;
  searchRef: RefObject<HTMLInputElement | null>;
  onPick: (path: string) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const list = usePickerList({
    options: needle ? choices.filter((choice) => choice.searchText.includes(needle)) : choices,
    value: selected,
    inputRef: searchRef,
    resetKey: query,
    onChange: onPick,
  });
  return (
    <>
      <PopoverSearchHeader
        {...list.searchProps}
        size="md"
        autoFocus={false}
        label={t("Search projects")}
        placeholder={t("Search projects…")}
        value={query}
        onValueChange={setQuery}
        headerClassName="shrink-0"
      />
      <PickerList
        label={t("Project picker")}
        controller={list}
        query={query}
        emptyLabel={t("No projects found")}
        windowed={choices.length > PROJECT_WINDOW_THRESHOLD}
        className="min-h-0 flex-1 overflow-y-auto overscroll-none"
      />
    </>
  );
}

type Props = {
  cwd: string;
  recents: RecentProject[];
  /** Project whose rail supplies the choices when it differs from `cwd`. */
  railCwd?: string;
  busy?: boolean;
  disabled?: boolean;
  /** Why the picker is disabled, shown as its tooltip; defaults to a generic reason. */
  disabledReason?: string;
  /** Hide targets unsupported by desktop-only filesystem integrations. */
  localOnly?: boolean;
  /** The caller reads from the project's computer, so projects of one that cannot be asked are unavailable. */
  needsMachine?: boolean;
  mode?: "switch" | "move";
  /** Accessible name before a project is selected. */
  chooseLabel?: string;
  /** Accessible action paired with the current project name. */
  actionLabel?: string;
  className?: string;
  buttonClassName?: string;
  appearance?: "ghost" | "filled";
  compact?: boolean;
  onSelectProject: (path: string) => void;
  onOpenProject?: () => void;
  /** Label of the `onOpenProject` row; defaults to "New project". */
  openProjectLabel?: string;
  /** Offers a "Standalone chats" row (a scratch workspace); it is marked while no project is chosen. */
  onSelectNoProject?: () => void;
  /** Opens the project's context menu; the search input receives focus back. */
  onProjectContextMenu?: (path: string, x: number, y: number, trigger: HTMLElement | null) => void;
  /** Keeps the dropdown open while the project's context menu or its dialogs show. */
  projectMenuActive?: boolean;
  /** Opens the dropdown once on mount, for a caller that just asked the user to choose. */
  openOnMount?: boolean;
  /** The dropdown closed without a project being picked (Escape, outside click, toggle). */
  onDismiss?: () => void;
};

export function SearchableProjectPicker({
  cwd,
  recents,
  railCwd,
  busy = false,
  disabled = false,
  disabledReason,
  localOnly = false,
  needsMachine = false,
  mode = "switch",
  chooseLabel,
  actionLabel,
  className,
  buttonClassName,
  appearance = "ghost",
  compact = false,
  onSelectProject,
  onOpenProject,
  openProjectLabel,
  onSelectNoProject,
  onProjectContextMenu,
  projectMenuActive = false,
  openOnMount = false,
  onDismiss,
}: Props) {
  const t = useT();
  const [layer, setLayer] = useState<number | null>(null);
  const open = layer !== null;
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const wasProjectMenuActive = useRef(projectMenuActive);
  const groupLabels = useProjectLabels();
  const groupColors = useTabGroupColors();
  const groupCustomColors = useTabGroupCustomColors();
  const groupLogos = useTabGroupLogos();
  const inProject = looksLikeProject(cwd);
  const seed = projectName(cwd);
  const key = projectKey(cwd);
  const label = inProject
    ? resolveTabGroupLabel(key, groupLabels, basename(cwd) || seed)
    : t("Choose project");
  const explicitColor = resolveExplicitTabGroupColor(key, groupColors, groupCustomColors);
  const railLayout = useProjectRailLayout();
  const logoPath = useResolvedTabGroupLogo(key, groupLogos);
  const railProjects = open ? projectRailItemsFrom(recents, railCwd ?? cwd, railLayout) : [];
  const currentProject = railProjects.find((item) => sameProjectPath(item.path, cwd));
  const selected = currentProject?.path ?? (inProject ? cwd : undefined);
  const others = railProjects.filter((item) => item !== currentProject).map((item) => item.path);
  const places = useProjectPlaces(
    [...(open && selected ? [selected] : []), ...others].filter(
      (path) => !localOnly || isLocalProject(path),
    ),
    open,
  );
  // The chosen project stays on top, so a long list of another computer never hides the rest.
  const isCurrent = (path: string) => path === selected;
  const paths = [
    ...places.ordered.filter(isCurrent),
    ...places.ordered.filter((path) => !isCurrent(path)),
  ];

  const closePicker = () => setLayer(null);
  const dismissPicker = () => {
    closePicker();
    onDismiss?.();
  };

  const openPicker = () => {
    if (disabled) return;
    setLayer(pickerRef.current?.closest('[role="dialog"]') ? LAYER.dialogPopover : LAYER.popover);
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- open after mount so the popover anchors to the placed trigger
  useEffect(() => {
    if (openOnMount)
      setLayer(pickerRef.current?.closest('[role="dialog"]') ? LAYER.dialogPopover : LAYER.popover);
  }, [openOnMount]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- focus search on open and again after the anchored popover is placed
  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const frame = window.requestAnimationFrame(() => {
      searchRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- restore search focus once the project context menu or dialog closes
  useEffect(() => {
    if (open && !projectMenuActive && wasProjectMenuActive.current) {
      searchRef.current?.focus({ preventScroll: true });
    }
    wasProjectMenuActive.current = projectMenuActive;
  }, [open, projectMenuActive]);

  const pickProject = (path: string) => {
    if (disabled || (localOnly && !isLocalProject(path))) return;
    closePicker();
    if (!sameProjectPath(path, cwd)) onSelectProject(path);
  };

  const openContextMenu = useStableCallback(
    (path: string, event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      onProjectContextMenu?.(
        path,
        event.clientX,
        event.clientY,
        searchRef.current ?? event.currentTarget,
      );
    },
  );

  const choices = paths.map((path) => {
    const itemKey = projectKey(path);
    const seed = projectName(path);
    const title = resolveTabGroupLabel(itemKey, groupLabels, basename(path) || seed);
    const place = places.placeOf(path);
    return {
      value: path,
      title,
      searchText: [title, readablePath(path), isLocalProject(path) ? path : "", place.computer]
        .join("\n")
        .toLocaleLowerCase(),
      meta: prettyParent(path),
      group: places.grouped ? (isCurrent(path) ? t("Current project") : place.heading) : undefined,
      disabled: needsMachine && !isCurrent(path) && !!place.unavailable,
      disabledReason: needsMachine ? place.unavailable : undefined,
      icon: (
        <ProjectOptionIcon
          project={itemKey}
          seed={title}
          logos={groupLogos}
          color={resolveExplicitTabGroupColor(itemKey, groupColors, groupCustomColors)}
          logoClassName="icon-md"
          mascotClassName="icon-md"
        />
      ),
      onContextMenu: onProjectContextMenu
        ? (event: React.MouseEvent<HTMLButtonElement>) => openContextMenu(path, event)
        : undefined,
    };
  });

  const choose = chooseLabel ?? t("Choose project for note");
  const action = actionLabel ?? (mode === "move" ? t("Move note to project") : t("Switch project"));

  return (
    <div
      ref={pickerRef}
      className={`relative flex h-full min-w-0 items-center${className ? ` ${className}` : ""}`}
    >
      <Button
        ref={triggerRef}
        variant="item"
        iconOnly={compact}
        label={choose}
        motion="none"
        type="button"
        disabled={disabled}
        disabledReason={disabled ? (disabledReason ?? t("Not available right now.")) : undefined}
        tooltip={inProject ? (isLocalProject(cwd) ? cwd : readablePath(cwd)) : undefined}
        aria-label={inProject ? t("{p0}, current project {p1}", { p0: action, p1: label }) : choose}
        selected={open || appearance === "filled"}
        expanded={compact ? undefined : open}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-tauri-drag-region="false"
        onClick={() => (open ? dismissPicker() : openPicker())}
        onKeyDown={(event) => {
          if (open) return;
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          openPicker();
        }}
        leading="none"
        className={`flex min-w-0 items-center ${compact ? "justify-center" : "gap-2"}${
          buttonClassName ? ` ${buttonClassName}` : ""
        }`}
      >
        {!inProject ? (
          compact ? (
            <Folder className="icon-sm shrink-0" />
          ) : null
        ) : logoPath ? (
          <ProjectLogoIcon
            path={logoPath}
            className="icon-md shrink-0 rounded-sm"
            imageClassName="icon-md"
          />
        ) : (
          <ProjectMascot
            project={label}
            color={explicitColor}
            className="icon-md shrink-0"
            active={busy}
          />
        )}
        {compact ? null : (
          // The truncating label clips what leaves its line box, so it needs room for g and p.
          <Text
            truncate
            size="inherit"
            tone="primary"
            weight="medium"
            leading="tight"
            className="min-w-0"
          >
            {label}
          </Text>
        )}
      </Button>
      {open && !disabled ? (
        <Popover
          anchor={pickerRef}
          side="bottom"
          align="start"
          gap={4}
          width={PROJECT_PICKER_WIDTH}
          maxHeight={380}
          constrainHeight
          layer={layer}
          role="dialog"
          aria-label={t("Project picker")}
          data-dialog-popover=""
          onDismiss={
            projectMenuActive
              ? undefined
              : (reason) => {
                  dismissPicker();
                  if (reason === "escape") triggerRef.current?.focus({ preventScroll: true });
                }
          }
          className="bycoda-arc bycoda-arc-menu flex flex-col overflow-hidden"
        >
          <ProjectPickerResults
            choices={choices}
            selected={selected}
            searchRef={searchRef}
            onPick={pickProject}
          />
          {onSelectNoProject || onOpenProject ? (
            <PickerFooter layout="column">
              {onSelectNoProject ? (
                <Button
                  variant="item"
                  motion="none"
                  type="button"
                  fullWidth
                  align="start"
                  selected={!inProject}
                  onClick={() => {
                    closePicker();
                    if (inProject) onSelectNoProject();
                  }}
                >
                  <span>{t("Standalone chats")}</span>
                </Button>
              ) : null}
              {onOpenProject ? (
                <Button
                  variant="item"
                  motion="none"
                  type="button"
                  fullWidth
                  align="start"
                  startIcon={<Plus className="icon-sm shrink-0" strokeWidth={1.5} />}
                  onClick={() => {
                    closePicker();
                    onOpenProject();
                  }}
                >
                  <span>{openProjectLabel ?? t("New project")}</span>
                </Button>
              ) : null}
            </PickerFooter>
          ) : null}
        </Popover>
      ) : null}
    </div>
  );
}
