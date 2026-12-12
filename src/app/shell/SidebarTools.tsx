import { useContext, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  openAssistantRoom,
  useAssistantRoomLabel,
} from "../../features/assistant/model/assistantClient";
import { useKeybindingShortcut } from "../../features/settings/model/useKeybindingShortcut";
import { useWorkspaceFeatures } from "../../features/settings/model/workspaceFeatures";
import { useExperimentalFeature } from "../../features/settings/public/experimentalFeatures";
import { SOCIAL_PANEL_EVENT } from "../../features/social/model/socialNavigation";
import { SocialBusyContext } from "../../features/social/ui/socialContext";
import { useT } from "../../shared/i18n";
import { observeResize } from "../../shared/lib/observeResize";
import { Button } from "../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../shared/ui/DropdownMenu";
import {
  DashboardSquare,
  Globe,
  Inbox,
  MoreHorizontal,
  Server,
  StickyNote,
  VoiceRoom,
} from "../../shared/ui/icons";
import type { ToolId } from "../model/toolWindows";
import { preloadToolSurface } from "../workspace/surfaces/lazySurfaces";
import { RailToolGroup, type RailTool } from "./RailToolGroup";

type SidebarTool = Omit<RailTool, "id" | "icon"> & {
  id: ToolId;
  icon: typeof Inbox;
  command?: string;
  available: boolean;
};

type SidebarToolOptions = {
  cwd: string;
  inboxUnseen?: boolean;
  inboxActive?: boolean;
  notesActive?: boolean;
  serversActive?: boolean;
  tasksActive?: boolean;
  socialActive?: boolean;
  assistantActive?: boolean;
  onOpenInbox?: () => void;
  onOpenServers?: () => void;
  onOpenNotes?: () => void;
  onOpenTasks?: () => void;
  onOpenInboxMenu: NonNullable<RailTool["onOpenContextMenu"]>;
};

const inboxCommand = "App: Open Inbox";
const notesCommand = "App: Open Notes";
const workCommand = "App: Open Tasks";

export function useSidebarTools({
  cwd,
  inboxUnseen = false,
  inboxActive = false,
  notesActive = false,
  serversActive = false,
  tasksActive = false,
  socialActive = false,
  assistantActive = false,
  onOpenInbox,
  onOpenServers,
  onOpenNotes,
  onOpenTasks,
  onOpenInboxMenu,
}: SidebarToolOptions): SidebarTool[] {
  const t = useT();
  const features = useWorkspaceFeatures();
  const socialExperimental = useExperimentalFeature("social");
  const socialBusy = useContext(SocialBusyContext);
  const assistantLabel = useAssistantRoomLabel();
  const inboxShortcut = useKeybindingShortcut(inboxCommand);
  const notesShortcut = useKeybindingShortcut(notesCommand);
  const workShortcut = useKeybindingShortcut(workCommand);
  // The owner's set and order, the same in the expanded sidebar, its header and the compact rail.
  // Crews opens from its shortcut and the command palette, not from here.
  const tools: SidebarTool[] = [
    {
      id: "servers",
      label: t("Servers"),
      icon: Server,
      active: serversActive,
      available: Boolean(onOpenServers),
      onSelect: onOpenServers,
    },
    {
      id: "inbox",
      label: t("Inbox"),
      icon: Inbox,
      active: inboxActive,
      available: features.inbox || inboxActive,
      command: inboxCommand,
      shortcut: inboxShortcut,
      dot: inboxUnseen ? t("New items") : undefined,
      guide: "rail-inbox",
      onSelect: onOpenInbox,
      onOpenContextMenu: onOpenInboxMenu,
    },
    {
      id: "notes",
      label: t("Notes"),
      icon: StickyNote,
      active: notesActive,
      available: Boolean(onOpenNotes),
      command: notesCommand,
      shortcut: notesShortcut,
      guide: "rail-notes",
      onSelect: onOpenNotes,
    },
    {
      id: "social",
      label: t("Social Media"),
      icon: Globe,
      active: socialActive,
      available: socialExperimental && (features.social || socialActive),
      disabledReason: socialBusy
        ? t("Wait for the current Social Media action to finish.")
        : undefined,
      onSelect: socialBusy
        ? undefined
        : () => window.dispatchEvent(new CustomEvent(SOCIAL_PANEL_EVENT, { detail: { cwd } })),
    },
    {
      id: "tasks",
      label: t("Workflows"),
      icon: DashboardSquare,
      active: tasksActive,
      available: features.tasks || tasksActive,
      command: workCommand,
      shortcut: workShortcut,
      guide: "rail-tasks",
      onSelect: onOpenTasks,
    },
    {
      id: "assistant",
      label: assistantLabel,
      icon: VoiceRoom,
      active: assistantActive,
      available: true,
      guide: "rail-assistant",
      onSelect: () => openAssistantRoom(),
    },
  ];
  return tools
    .filter((tool) => tool.available)
    .map((tool) => ({
      ...tool,
      onIntent: tool.onSelect && !tool.active ? () => preloadToolSurface(tool.id) : undefined,
    }));
}

export function countVisibleSidebarTools(toolCount: number, slots: number): number {
  return slots >= toolCount ? toolCount : Math.max(0, slots - 1);
}

export function sidebarToolColumns(width: number, cellWidth: number): number {
  // Layout and button bounds can round independently under fractional scaling.
  return Math.floor((width + 0.04) / cellWidth);
}

export function SidebarToolRow({ tools, fill = false }: { tools: SidebarTool[]; fill?: boolean }) {
  const t = useT();
  const rowRef = useRef<HTMLDivElement>(null);
  const overflowRef = useRef<HTMLButtonElement>(null);
  const [columns, setColumns] = useState(tools.length);
  const [open, setOpen] = useState(false);
  const rows = fill ? 2 : 1;
  const visibleCount = countVisibleSidebarTools(tools.length, columns * rows);
  const visible = tools.slice(0, visibleCount);
  const overflow = tools.slice(visibleCount);
  const label = t("Workspace tools");
  const actionCount = visibleCount + Number(overflow.length > 0);
  const layoutColumns = actionCount > columns ? Math.ceil(actionCount / rows) : actionCount;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- measure the row and button as their DOM sizes change
  useLayoutEffect(() => {
    const row = rowRef.current;
    const trigger = overflowRef.current;
    if (!row || !trigger) return;
    const measure = () => {
      const width = row.getBoundingClientRect().width;
      const buttonWidth = trigger.getBoundingClientRect().width;
      if (!buttonWidth) return;
      const nextColumns = sidebarToolColumns(width, fill ? 28 : buttonWidth);
      setColumns(nextColumns);
      if (nextColumns * rows >= tools.length) setOpen(false);
    };
    measure();
    const stopRow = observeResize(row, measure);
    const stopTrigger = observeResize(trigger, measure);
    return () => {
      stopRow();
      stopTrigger();
    };
  }, [fill, rows, tools.length]);

  const items: DropdownMenuItem[] = overflow.map(({ icon: Icon, ...tool }) => ({
    kind: "item",
    id: tool.id,
    label: tool.dot ? t("Inbox, new items") : tool.label,
    icon: <Icon className="icon-sm" strokeWidth={1.5} />,
    shortcut: tool.shortcut ?? undefined,
    checked: tool.active || undefined,
    selectionRole: "radio",
    disabled: !tool.onSelect,
    disabledReason: tool.disabledReason,
  }));

  return (
    <div
      ref={rowRef}
      className="sidebar-tool-row"
      style={
        {
          "--sidebar-tool-count": tools.length,
          "--sidebar-tool-columns": Math.max(1, layoutColumns),
        } as CSSProperties
      }
      data-sidebar-tool-row
      data-sidebar-tool-fill={fill || undefined}
    >
      <RailToolGroup
        label={label}
        tools={visible.map(({ icon: Icon, ...tool }) => ({
          ...tool,
          icon: <Icon className="icon-md" strokeWidth={1.5} />,
        }))}
        overflow={
          <Button
            ref={overflowRef}
            variant="ghost"
            size="sm"
            motion="none"
            iconOnly
            label={t("More tools")}
            aria-haspopup="menu"
            aria-expanded={Boolean(open && overflow.length)}
            selected={overflow.some((tool) => tool.active)}
            // Joined-group Buttons set an unlayered `position: relative`; `!` keeps the idle
            // trigger out of the grid so it never opens an empty second row.
            className={overflow.length ? "max-w-full justify-self-center" : "invisible absolute!"}
            inert={!overflow.length}
            data-usage-guide-overflow={
              overflow
                .map((tool) => tool.guide)
                .filter(Boolean)
                .join(" ") || undefined
            }
            onClick={() => setOpen(!open)}
          >
            <MoreHorizontal className="icon-md" strokeWidth={1.5} />
          </Button>
        }
      />
      {open && overflow.length ? (
        <DropdownMenu
          anchor={overflowRef}
          label={label}
          items={items}
          onPick={(id) => overflow.find((tool) => tool.id === id)?.onSelect?.()}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
