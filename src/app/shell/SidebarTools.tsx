import { useContext, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  openAssistantRoom,
  useAssistantRoomLabel,
} from "../../features/assistant/model/assistantClient";
import { useKeybindingShortcut } from "../../features/settings/model/useKeybindingShortcut";
import { useWorkspaceFeatures } from "../../features/settings/model/workspaceFeatures";
import { SOCIAL_PANEL_EVENT } from "../../features/social/model/socialNavigation";
import { SocialBusyContext } from "../../features/social/ui/socialContext";
import { useT } from "../../shared/i18n";
import { observeResize } from "../../shared/lib/observeResize";
import { Button } from "../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../shared/ui/DropdownMenu";
import {
  Bot,
  DashboardSquare,
  Globe,
  Inbox,
  MoreHorizontal,
  Server,
  Sparkles,
  StickyNote,
} from "../../shared/ui/icons";
import type { ToolId } from "../model/toolWindows";
import { RailToolGroup, type RailTool } from "./RailToolGroup";

type SidebarTool = Omit<RailTool, "id" | "icon"> & {
  id: ToolId;
  icon: typeof Inbox;
  command?: string;
  disabledReason?: string;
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
  onOpenCrews?: () => void;
  onOpenServers?: () => void;
  onOpenNotes?: () => void;
  onOpenTasks?: () => void;
  onOpenInboxMenu: NonNullable<RailTool["onOpenContextMenu"]>;
};

const inboxCommand = "App: Open Inbox";
const crewsCommand = "App: Open Crews";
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
  onOpenCrews,
  onOpenServers,
  onOpenNotes,
  onOpenTasks,
  onOpenInboxMenu,
}: SidebarToolOptions): SidebarTool[] {
  const t = useT();
  const features = useWorkspaceFeatures();
  const socialBusy = useContext(SocialBusyContext);
  const assistantLabel = useAssistantRoomLabel();
  const inboxShortcut = useKeybindingShortcut(inboxCommand);
  const crewsShortcut = useKeybindingShortcut(crewsCommand);
  const notesShortcut = useKeybindingShortcut(notesCommand);
  const workShortcut = useKeybindingShortcut(workCommand);
  // Expanded and compact navigation follow the compact rail's original order.
  const tools: SidebarTool[] = [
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
      id: "crews",
      label: t("Crews"),
      icon: Bot,
      active: false,
      available: Boolean(onOpenCrews),
      command: crewsCommand,
      shortcut: crewsShortcut,
      onSelect: onOpenCrews,
    },
    {
      id: "servers",
      label: t("Servers"),
      icon: Server,
      active: serversActive,
      available: Boolean(onOpenServers),
      onSelect: onOpenServers,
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
      available: features.social || socialActive,
      disabledReason: socialBusy
        ? t("Wait for the current Social Media action to finish.")
        : undefined,
      onSelect: socialBusy
        ? undefined
        : () => window.dispatchEvent(new CustomEvent(SOCIAL_PANEL_EVENT, { detail: { cwd } })),
    },
    {
      id: "tasks",
      label: t("Work"),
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
      icon: Sparkles,
      active: assistantActive,
      available: true,
      guide: "rail-assistant",
      onSelect: () => openAssistantRoom(),
    },
  ];
  return tools.filter((tool) => tool.available);
}

export function countVisibleSidebarTools(toolCount: number, slots: number): number {
  return slots >= toolCount ? toolCount : Math.max(0, slots - 1);
}

export function SidebarToolRow({ tools, fill = false }: { tools: SidebarTool[]; fill?: boolean }) {
  const t = useT();
  const rowRef = useRef<HTMLDivElement>(null);
  const overflowRef = useRef<HTMLButtonElement>(null);
  const [slots, setSlots] = useState(tools.length);
  const [open, setOpen] = useState(false);
  const visibleCount = countVisibleSidebarTools(tools.length, slots);
  const visible = tools.slice(0, visibleCount);
  const overflow = tools.slice(visibleCount);
  const label = t("Workspace tools");

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- measure the row and button as their DOM sizes change
  useLayoutEffect(() => {
    const row = rowRef.current;
    const trigger = overflowRef.current;
    if (!row || !trigger) return;
    const measure = () => {
      const width = row.getBoundingClientRect().width;
      const buttonWidth = trigger.getBoundingClientRect().width;
      if (!buttonWidth) return;
      const capacity = Math.floor(width / buttonWidth);
      setSlots(capacity);
      if (capacity >= tools.length) setOpen(false);
    };
    measure();
    const stopRow = observeResize(row, measure);
    const stopTrigger = observeResize(trigger, measure);
    return () => {
      stopRow();
      stopTrigger();
    };
  }, [tools.length]);

  const items: DropdownMenuItem[] = overflow.map(({ icon: Icon, ...tool }) => ({
    kind: "item",
    id: tool.id,
    label: tool.dot ? t("Inbox, new items") : tool.label,
    icon: <Icon className="icon-sm" strokeWidth={1.75} />,
    shortcut: tool.shortcut ?? undefined,
    checked: tool.active || undefined,
    selectionRole: "radio",
    disabled: !tool.onSelect,
    disabledReason: tool.disabledReason,
  }));

  return (
    <div
      ref={rowRef}
      className={fill ? "relative flex w-full min-w-0" : "sidebar-tool-row"}
      style={{ "--sidebar-tool-count": tools.length } as CSSProperties}
      data-sidebar-tool-row
    >
      {visible.length ? (
        <div className="min-w-0 flex-1">
          <RailToolGroup
            label={label}
            tools={visible.map(({ icon: Icon, ...tool }) => ({
              ...tool,
              icon: <Icon className="icon-sm" strokeWidth={1.75} />,
            }))}
          />
        </div>
      ) : null}
      <Button
        ref={overflowRef}
        variant="ghost"
        size="sm"
        motion="none"
        iconOnly
        label={t("More actions")}
        aria-haspopup="menu"
        aria-expanded={Boolean(open && overflow.length)}
        selected={overflow.some((tool) => tool.active)}
        className={overflow.length ? "shrink-0" : "invisible absolute"}
        inert={!overflow.length}
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal className="icon-sm" />
      </Button>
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
