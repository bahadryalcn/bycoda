import { actionContentAttributes } from "../../shared/ui/ActionHost";
import { Text } from "../../shared/ui/Text";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { SessionFolder } from "../../features/sessions/model/sessionFolders";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { folderAccent } from "../../features/sessions/model/sessionFolders";
import { ProjectMascot } from "../../features/projects/ui/ProjectMascot";
import { TerminalSpinner } from "../../features/sessions/ui/TerminalSpinner";
import { ActionHost, InlineAction, InlineMoreAction } from "../../shared/ui/ActionHost";
import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { Heading } from "../../shared/ui/Heading";
import { motionAttributes } from "../../shared/ui/Motion";
import { TextField } from "../../shared/ui/TextField";
import { useT } from "../../shared/i18n";
import {
  Check,
  ChevronRight,
  CircleAlert,
  Folder,
  FolderOpen,
  PenLine,
  Plus,
} from "../../shared/ui/icons";
import { isImeComposition } from "../../shared/lib/keyboard";

export function FolderRow({
  folder,
  nameNode,
  sessions,
  expanded,
  busy,
  done,
  needsApproval,
  groupIcon,
  card = false,
  ground,
  total,
  showCount = true,
  issue,
  draft = false,
  dropActive = false,
  onPointerDown,
  onToggle,
  onContextMenu,
  onRename,
  onNewSession,
  onOpenMenu,
  menuOpen,
}: {
  folder: Pick<SessionFolder, "name" | "colorIndex" | "customColor" | "icon">;
  nameNode?: ReactNode;
  sessions: SessionSummary[];
  /** The group's full size when only part of it is loaded; defaults to the listed sessions. */
  total?: number;
  /** False leaves only the status marks, where a total would read as a working count. */
  showCount?: boolean;
  /** A listed session failed or was interrupted; outranks needs input like a session row. */
  issue?: "failed" | "interrupted" | "usage-limited";
  /** A listed session holds an unsent draft; marked while the group is folded. */
  draft?: boolean;
  /** A dragged item hovers this folder header, so its icon opens in anticipation. */
  dropActive?: boolean;
  expanded: boolean;
  busy: boolean;
  done: boolean;
  needsApproval: boolean;
  groupIcon?: ReactNode;
  /** Heads a section card: the icon stays, the label keeps full weight and the chevron ends the row. */
  card?: boolean;
  ground?: string;
  onPointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onToggle: () => void;
  onContextMenu?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onRename?: () => void;
  onNewSession?: () => void;
  onOpenMenu?: (anchor: HTMLButtonElement) => void;
  menuOpen?: boolean;
}) {
  const t = useT();
  const count = total ?? sessions.length;
  const accent = folderAccent(folder.colorIndex, folder.customColor);
  const actionCount = (onNewSession ? 1 : 0) + (onOpenMenu ? 1 : 0);
  const trailing = (
    <Text size="secondary" tone="muted" className="flex items-center gap-1.5 tabular-nums">
      {busy ? (
        <span role="img" aria-label={t("Working")}>
          <TerminalSpinner />
        </span>
      ) : null}
      {issue || needsApproval ? (
        <span
          role="img"
          aria-label={
            issue === "failed"
              ? t("Failed")
              : issue === "usage-limited"
                ? t("Usage limit reached")
                : issue === "interrupted"
                  ? t("Interrupted")
                  : t("Needs input")
          }
        >
          <CircleAlert
            className="icon-xs"
            tone={issue === "failed" ? "danger" : "warning"}
            strokeWidth={1.5}
          />
        </span>
      ) : !expanded && !busy && done ? (
        <Check className="icon-xs" tone="success" />
      ) : null}
      {draft && !expanded ? (
        <span role="img" aria-label={t("Draft")}>
          <PenLine className="icon-xs" tone="warning" strokeWidth={1.5} />
        </span>
      ) : null}
      {showCount ? (
        <span
          data-action-yield={actionCount ? "" : undefined}
          className={`text-end ${actionCount === 2 ? "pointer-fine:min-w-10" : actionCount === 1 ? "pointer-fine:min-w-5" : ""}`}
        >
          {card ? (
            <Badge variant="count" size="xs">
              {count}
            </Badge>
          ) : (
            count
          )}
        </span>
      ) : null}
      {card ? (
        <ChevronRight
          aria-hidden
          {...motionAttributes(
            { transition: "transform", duration: "standard" },
            `icon-sm ${expanded ? "rotate-90" : ""}`,
          )}
        />
      ) : null}
    </Text>
  );
  const identityIcon = (
    <Text
      as="span"
      size="inherit"
      tone={accent ? "inherit" : "muted"}
      aria-hidden
      style={accent ? { color: accent } : undefined}
    >
      {groupIcon ??
        (folder.icon ? (
          <ProjectMascot
            project={folder.name}
            name={folder.icon}
            color={accent}
            className="icon-sm"
          />
        ) : expanded || dropActive ? (
          <FolderOpen className="icon-sm" strokeWidth={1.5} />
        ) : (
          <Folder className="icon-sm" strokeWidth={1.5} />
        ))}
    </Text>
  );
  const header = (
    <Button
      variant="item"
      motion="none"
      type="button"
      tooltip={folder.name}
      tooltipWhen="overflow"
      tooltipWide
      data-folder-row=""
      {...(card
        ? { "aria-expanded": expanded, startIcon: identityIcon }
        : { expanded, chevron: "start" as const, restingIcon: identityIcon })}
      trailing={trailing}
      data-tauri-drag-region="false"
      onPointerDown={onPointerDown}
      onClick={onToggle}
      onContextMenu={onContextMenu}
      onKeyDown={(event) => {
        if (event.key === "F2" && onRename) {
          event.preventDefault();
          onRename();
          return;
        }
        if (
          onOpenMenu &&
          (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
        ) {
          event.preventDefault();
          onOpenMenu(event.currentTarget);
        }
      }}
      size="sm"
      padding={{ inline: "lg", block: "xs" }}
      className="group relative flex min-w-0 flex-1 touch-none items-center gap-1.5 text-start"
    >
      <Text
        as="span"
        truncate
        size="secondary"
        tone={expanded || card ? "primary" : "muted"}
        weight={expanded || card ? "medium" : "regular"}
        leading="snug"
        {...actionContentAttributes(
          { phase: "always", interactionTone: "primary" },
          "relative min-w-0 flex-1",
        )}
      >
        {nameNode ?? folder.name}
      </Text>
    </Button>
  );
  const heading = card ? (
    <Heading size="item" level={3} className="flex min-w-0 flex-1">
      {header}
    </Heading>
  ) : (
    header
  );
  if (!actionCount && !ground) return heading;
  const newSessionLabel = t("New session");
  return (
    <ActionHost hoverReveal interactionOpen={menuOpen} className="w-full" ground={ground}>
      {heading}
      <span data-action-slot="collapse" className="flex shrink-0 items-center pe-2">
        {onNewSession ? (
          <InlineAction
            label={newSessionLabel}
            motion="none"
            type="button"
            data-no-drag
            data-tauri-drag-region="false"
            aria-label={`${newSessionLabel}: ${folder.name}`}
            onClick={onNewSession}
          >
            <Plus className="icon-xs shrink-0" strokeWidth={1.5} />
          </InlineAction>
        ) : null}
        {onOpenMenu ? (
          <InlineMoreAction
            label={t("Actions for {p0}", { p0: folder.name })}
            tooltip={t("More actions")}
            motion="none"
            type="button"
            data-no-drag
            data-tauri-drag-region="false"
            expanded={menuOpen}
            onOpen={onOpenMenu}
          />
        ) : null}
      </span>
    </ActionHost>
  );
}

export function FolderRenameRow({
  folder,
  onCommit,
  onCancel,
}: {
  folder: SessionFolder;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [value, setValue] = useState(folder.name);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);
  const finish = (success: boolean) => {
    if (finished.current) return;
    if (success) {
      const trimmed = value.trim();
      if (!trimmed) {
        onCancel();
        return;
      }
      finished.current = true;
      onCommit(trimmed);
      return;
    }
    finished.current = true;
    onCancel();
  };
  return (
    <Text
      data-folder-row=""
      as="div"
      size="inherit"
      tone="primary"
      className="relative flex min-h-7 w-full items-center gap-1.5 px-2.5 py-0.5"
    >
      <Text
        size="inherit"
        tone="muted"
        className="relative grid size-4 shrink-0 place-items-center"
      >
        <FolderOpen className="icon-sm" strokeWidth={1.5} />
      </Text>
      <TextField
        fieldClassName="min-w-0 flex-1"
        hideLabel
        label={t("Name")}
        ref={inputRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) {
            event.preventDefault();
            finish(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            finish(false);
          }
        }}
        leading="snug"
        className="relative min-w-0 flex-1"
      />
    </Text>
  );
}
