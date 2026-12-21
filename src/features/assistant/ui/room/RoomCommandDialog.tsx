import { useState, type KeyboardEvent, type ReactNode } from "react";
import type {
  AssistantMemory,
  AssistantNote,
  AssistantSnapshot,
} from "../../../../shared/model/host-contracts/assistant";
import { t, useLocale } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import {
  Brain,
  Briefcase,
  File,
  MessageMultiple,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Trash2,
} from "../../../../shared/ui/icons";
import { ListRow } from "../../../../shared/ui/ListRow";
import { Modal } from "../../../../shared/ui/Modal";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Text } from "../../../../shared/ui/Text";
import { assistantJobProjectIds, assistantJobVisible } from "../../model/assistantJobs";
import { notePreview, sortNotesForDisplay } from "./assistantNoteDisplay";
import { jobStatusLabel, viewLabel, type View } from "./assistantRoomHelpers";
import { ROOM_SECTIONS } from "./RoomNavigation";
import shell from "./RoomShell.module.css";

export type RoomCommandDialogProps = {
  snapshot: AssistantSnapshot;
  canSeeProject: (projectId: string) => boolean;
  projectName: (projectId: string) => string;
  loading?: boolean;
  pending?: boolean;
  onSelectView: (view: View, options?: { query?: string }) => void;
  onOpenJob: (jobId: string) => void;
  onOpenNote: (note: AssistantNote) => void;
  onNewNote: () => void;
  onAddMemory: () => void;
  onEditMemory: (entry: AssistantMemory) => void;
  onOpenSettings: (page: "access" | "work" | "personal") => void;
  onOpenTrash: () => void;
  onRefresh: () => void;
  onTogglePause: () => void;
  onClose: () => void;
};

type CommandItem = {
  id: string;
  label: string;
  meta?: string;
  keywords?: string;
  icon: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
};

type CommandGroup = {
  id: string;
  label: string;
  items: CommandItem[];
};

function memoryKindLabel(kind: AssistantMemory["kind"]): string {
  switch (kind) {
    case "rule":
      return t("Rules");
    case "profile":
      return t("About me");
    case "fact":
      return t("Learned");
  }
}

/**
 * Quick Jump & Search modal for the Assistant Room Control Room.
 * Filters sections, quick actions, visible jobs, notes, memory, and conversations without leaving the keyboard.
 */
export function RoomCommandDialog({
  snapshot,
  canSeeProject,
  projectName,
  loading = false,
  pending = false,
  onSelectView,
  onOpenJob,
  onOpenNote,
  onNewNote,
  onAddMemory,
  onEditMemory,
  onOpenSettings,
  onOpenTrash,
  onRefresh,
  onTogglePause,
  onClose,
}: RoomCommandDialogProps) {
  useLocale();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const sectionItems: CommandItem[] = ROOM_SECTIONS.map(({ value, icon: Icon }) => ({
    id: `section:${value}`,
    label: viewLabel(value),
    keywords: value,
    icon: <Icon className="icon-sm" aria-hidden />,
    run: () => onSelectView(value),
  }));

  const actionItems: CommandItem[] = [
    ...(snapshot.capabilities.notes
      ? [
          {
            id: "action:new-note",
            label: t("New note"),
            keywords: "create write note document",
            icon: <Plus className="icon-sm" aria-hidden />,
            run: onNewNote,
          },
        ]
      : []),
    {
      id: "action:add-memory",
      label: t("Add memory"),
      keywords: "create rule preference fact memory",
      icon: <Plus className="icon-sm" aria-hidden />,
      run: onAddMemory,
    },
    {
      id: "action:settings-access",
      label: t("Settings: Access"),
      keywords: "settings permissions projects access folders",
      icon: <Settings className="icon-sm" aria-hidden />,
      run: () => onOpenSettings("access"),
    },
    {
      id: "action:settings-work",
      label: t("Settings: Work"),
      keywords: "settings autonomy hours budget presence work",
      icon: <Settings className="icon-sm" aria-hidden />,
      run: () => onOpenSettings("work"),
    },
    {
      id: "action:settings-personal",
      label: t("Settings: Personal"),
      keywords: "settings voice tone language persona avatar personal",
      icon: <Settings className="icon-sm" aria-hidden />,
      run: () => onOpenSettings("personal"),
    },
    {
      id: "action:trash",
      label: t("Recently deleted"),
      keywords: "trash restore deleted recovery",
      icon: <Trash2 className="icon-sm" aria-hidden />,
      run: onOpenTrash,
    },
    {
      id: "action:refresh",
      label: t("Refresh"),
      keywords: "reload sync update",
      icon: <RefreshCw className="icon-sm" aria-hidden />,
      disabled: loading,
      run: onRefresh,
    },
    {
      id: "action:toggle-pause",
      label: snapshot.paused ? t("Resume work") : t("Stop everything"),
      keywords: snapshot.paused ? "resume unpause start continue" : "stop pause halt everything",
      icon: snapshot.paused ? (
        <Play className="icon-sm" aria-hidden />
      ) : (
        <Square className="icon-sm" aria-hidden />
      ),
      danger: !snapshot.paused,
      disabled: snapshot.paused && pending,
      run: onTogglePause,
    },
  ];

  const jobItems: CommandItem[] = snapshot.jobs
    .filter((job) => assistantJobVisible(job, canSeeProject))
    .map((job) => {
      const projectIds = assistantJobProjectIds(job);
      const projectMeta = projectIds.length ? projectIds.map(projectName).join(", ") : "";
      const status = jobStatusLabel(job);
      return {
        id: `job:${job.id}`,
        label: job.title,
        meta: projectMeta ? `${status} · ${projectMeta}` : status,
        keywords: `${job.request} ${job.summary ?? ""} ${job.status} ${projectMeta}`,
        icon: <Briefcase className="icon-sm" aria-hidden />,
        run: () => onOpenJob(job.id),
      };
    });

  const noteItems: CommandItem[] = sortNotesForDisplay(snapshot.notes).map((note) => {
    const preview = notePreview(note.body);
    return {
      id: `note:${note.id}`,
      label: note.title.trim() || t("Untitled"),
      meta: preview || undefined,
      keywords: `${note.body} ${note.tags.join(" ")}`,
      icon: <File className="icon-sm" aria-hidden />,
      run: () => onOpenNote(note),
    };
  });

  const memoryItems: CommandItem[] = snapshot.memory.map((entry) => ({
    id: `memory:${entry.id}`,
    label: entry.text,
    meta: memoryKindLabel(entry.kind),
    keywords: `${entry.kind} ${entry.scope} ${entry.quote ?? ""}`,
    icon: <Brain className="icon-sm" aria-hidden />,
    run: () => onEditMemory(entry),
  }));

  const conversationItems: CommandItem[] = snapshot.threads
    .filter(
      (thread) =>
        thread.purpose !== "job-planning" && (!thread.projectId || canSeeProject(thread.projectId)),
    )
    .map((thread) => {
      const scopeLabel = thread.projectId ? projectName(thread.projectId) : t("Global");
      return {
        id: `conversation:${thread.id}`,
        label: scopeLabel,
        meta: thread.summary?.trim() || undefined,
        keywords: `${thread.summary ?? ""} ${scopeLabel} ${thread.projectId ?? "global"}`,
        icon: <MessageMultiple className="icon-sm" aria-hidden />,
        run: () => onSelectView("Conversations"),
      };
    });

  const needle = query.trim().toLocaleLowerCase();
  const matchesQuery = (item: CommandItem) => {
    if (!needle) return true;
    return (
      item.label.toLocaleLowerCase().includes(needle) ||
      (item.meta?.toLocaleLowerCase().includes(needle) ?? false) ||
      (item.keywords?.toLocaleLowerCase().includes(needle) ?? false)
    );
  };

  const groups: CommandGroup[] = [
    { id: "sections", label: t("Sections"), items: sectionItems.filter(matchesQuery) },
    { id: "actions", label: t("Quick actions"), items: actionItems.filter(matchesQuery) },
    { id: "jobs", label: t("Jobs"), items: jobItems.filter(matchesQuery) },
    { id: "notes", label: t("Notes"), items: noteItems.filter(matchesQuery) },
    { id: "memory", label: t("Memory"), items: memoryItems.filter(matchesQuery) },
    {
      id: "conversations",
      label: t("Conversations"),
      items: conversationItems.filter(matchesQuery),
    },
  ].filter((group) => group.items.length > 0);

  const flatItems = groups.flatMap((group) => group.items);
  const clampedIndex = flatItems.length ? Math.min(activeIndex, flatItems.length - 1) : -1;

  const runItem = (item: CommandItem) => {
    if (item.disabled) return;
    item.run();
    onClose();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (flatItems.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % flatItems.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
    } else if (event.key === "Enter") {
      const selected = flatItems[clampedIndex];
      if (!selected) return;
      event.preventDefault();
      runItem(selected);
    }
  };

  let runningIndex = 0;

  return (
    <Modal
      title={t("Jump to…")}
      size="md"
      fitViewport={false}
      motion="none"
      initialFocus="[data-room-command-search]"
      onClose={onClose}
    >
      <div className={shell.commandDialog} data-room-command-dialog="">
        <SearchInput
          appearance="field"
          fieldSize="md"
          value={query}
          placeholder={t("Search sections, actions, jobs, notes, or memory…")}
          aria-label={t("Jump to…")}
          data-room-command-search=""
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
        />
        <div className={shell.commandList}>
          {groups.length > 0 ? (
            groups.map((group) => (
              <div key={group.id} className={shell.commandGroup}>
                <SectionLabel as="div" variant="inline">
                  {group.label}
                </SectionLabel>
                {group.items.map((item) => {
                  const index = runningIndex;
                  runningIndex += 1;
                  return (
                    <ListRow
                      key={item.id}
                      active={index === clampedIndex}
                      danger={item.danger}
                      disabled={item.disabled}
                      icon={item.icon}
                      trailing={
                        item.meta ? (
                          <Text size="caption" tone="secondary" truncate>
                            {item.meta}
                          </Text>
                        ) : undefined
                      }
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => runItem(item)}
                    >
                      <span className={shell.commandRowLabel}>
                        <Text size="secondary" tone="inherit" truncate>
                          {item.label}
                        </Text>
                      </span>
                    </ListRow>
                  );
                })}
              </div>
            ))
          ) : (
            <EmptyState
              size="inline"
              kind="filtered"
              description={t("No matches")}
              onReset={() => {
                setQuery("");
                setActiveIndex(0);
              }}
              resetLabel={t("Clear search")}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
