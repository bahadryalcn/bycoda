import { Badge } from "../../../shared/ui/Badge";
import { Text } from "../../../shared/ui/Text";
import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import {
  ActionHost,
  InlineAction,
  InlineMoreAction,
  InlineTextAction,
} from "../../../shared/ui/ActionHost";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { Surface } from "../../../shared/ui/Surface";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { Folder, FolderPlus, Plus, Star, Terminal } from "../../../shared/ui/icons";
import { ServerIdentity } from "./ServerIdentity";
import type { ServerRecord } from "../model/serverInventory";
import type { ServersLayout } from "./serversLayout";
import { MachineStatus } from "./ServerStatus";
import type { ServerOrganizeKind } from "./ServerQuickOrganize";

/** Where a server menu opens: at pointer coordinates, or anchored to the focused control. */
export type ServerMenuAt = HTMLElement | { x: number; y: number };

type ServerItemProps = {
  server: ServerRecord;
  address: string;
  layout: ServersLayout;
  selected: boolean;
  checked?: boolean;
  selectionMode?: boolean;
  busy?: boolean;
  onCheck?: (checked: boolean) => void;
  /** Resolved palette or custom color; undefined means the server has no color. */
  accent?: string;
  canConnect: boolean;
  connecting?: boolean;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
  onConnect: (inspect?: boolean) => void;
  onMenu: (at: ServerMenuAt) => void;
  /** One click flips the favorite flag in place; no menu or editor. */
  onFavorite: () => void;
  /** Opens the one-click group or tag picker anchored to the pressed chip. */
  onOrganize: (kind: ServerOrganizeKind, anchor: HTMLButtonElement) => void;
  /** The picker currently open for this server, for the trigger's expanded state. */
  organizing?: ServerOrganizeKind;
};

/** One inventory entry with an explicit details target and shared inline actions. */
export function ServerItem({
  server,
  address,
  layout,
  selected,
  checked,
  selectionMode = false,
  busy,
  onCheck,
  accent,
  canConnect,
  connecting = false,
  onSelect,
  onConnect,
  onMenu,
  onFavorite,
  onOrganize,
  organizing,
}: ServerItemProps) {
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const origin = useRef({ x: 0, y: 0 });
  const held = useRef(false);
  const selectionClick = useRef(false);
  const check = useRef(onCheck);
  check.current = onCheck;
  const cancelPress = () => {
    clearTimeout(press.current);
    press.current = undefined;
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Cancel the touch hold timer on busy changes and unmount.
  useEffect(() => {
    if (busy) cancelPress();
    return cancelPress;
  }, [busy]);
  const cards = layout === "cards";
  const group = server.metadata.group ?? "";
  const tags = server.metadata.tags;
  const status = server.machine ? (
    <MachineStatus machine={server.machine} quiet />
  ) : server.configurationError ? (
    <Badge tone="warning" size="xs">
      {t("Needs attention")}
    </Badge>
  ) : server.kind === "ssh" ? (
    <Badge tone="neutral" size="xs">
      {t("Saved SSH")}
    </Badge>
  ) : null;
  const favorite = server.metadata.favorite;
  // The user-chosen color identifies the server; it never implies connection health.
  const identityIcon = <ServerIdentity accent={accent} kind={server.machine ? "host" : "ssh"} />;

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    cancelPress();
    if (held.current) return;
    onMenu({ x: event.clientX, y: event.clientY });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      event.stopPropagation();
      onMenu(event.currentTarget);
      return;
    }
    if (selectionMode && event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat && !event.nativeEvent.isComposing) onCheck?.(!checked);
      return;
    }
    if (event.key !== "Enter" || !canConnect || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    onConnect();
  };

  const rootProps = {
    "data-checked": checked || undefined,
    "data-selection-mode": selectionMode || undefined,
  };
  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (held.current && event.detail !== 0) {
      selectionClick.current = true;
      held.current = false;
      return;
    }
    if (selectionMode) {
      selectionClick.current = true;
      onCheck?.(!checked);
    } else {
      if (event.detail < 2) selectionClick.current = false;
      onSelect(event);
    }
  };
  // Shared by both layouts: row click selects, double-click connects, long-press checks.
  const rowProps = {
    "aria-pressed": selectionMode ? checked : selected,
    disabled: busy,
    "data-server-row": server.id,
    "aria-keyshortcuts": canConnect && !selectionMode ? "Enter" : undefined,
    "aria-description":
      canConnect && !selectionMode
        ? t("Double-click or press Enter to connect via SSH. Space shows details.")
        : undefined,
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      cancelPress();
      held.current = false;
      if (event.button !== 0 || !event.isPrimary || busy || !onCheck) return;
      origin.current = { x: event.clientX, y: event.clientY };
      press.current = setTimeout(() => {
        held.current = true;
        check.current?.(true);
      }, 500);
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      if (Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 8)
        cancelPress();
    },
    onPointerUp: cancelPress,
    onPointerCancel: cancelPress,
    onPointerLeave: cancelPress,
    onDragStart: cancelPress,
    onContextMenu,
    onDoubleClick: (event: MouseEvent<HTMLButtonElement>) => {
      if (
        !canConnect ||
        selectionMode ||
        selectionClick.current ||
        held.current ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      onConnect();
    },
    onKeyDown,
  };
  const checkbox =
    onCheck && selectionMode ? (
      <Checkbox
        label={<span className="sr-only">{t("Select {p0}", { p0: server.name })}</span>}
        checked={checked}
        disabled={busy}
        onChange={(event) => onCheck(event.target.checked)}
        padding={cards ? { top: "xl" } : undefined}
        className={
          cards
            ? "flex shrink-0 basis-8 items-start justify-center self-stretch"
            : "flex shrink-0 basis-9 items-center justify-center self-stretch pointer-coarse:basis-11"
        }
      />
    ) : null;
  const moreAction = (
    <InlineMoreAction
      reveal="always"
      disabled={busy}
      label={t("Actions for {p0}", { p0: server.name })}
      onOpen={onMenu}
    />
  );
  // Favorite, group and tags are one click each, straight from the row. A set value stays
  // visible; an unset one appears with the row's other actions (hover, focus, touch) and
  // keeps its slot either way, so nothing shifts when it shows.
  const favoriteAction = (
    <InlineAction
      reveal={favorite ? "always" : "interaction"}
      disabled={busy}
      aria-pressed={favorite}
      data-server-favorite={favorite ? "on" : "off"}
      label={
        favorite
          ? t("Remove {p1} from favorites", { p1: server.name })
          : t("Add {p1} to favorites", { p1: server.name })
      }
      onClick={onFavorite}
    >
      <Star
        aria-hidden
        className="icon-sm"
        strokeWidth={1.5}
        tone={favorite ? "accent" : undefined}
        fill={favorite ? "currentColor" : "none"}
      />
    </InlineAction>
  );
  const organizeProps = (kind: ServerOrganizeKind) => ({
    disabled: busy,
    "aria-haspopup": "dialog" as const,
    "aria-expanded": organizing === kind,
    "data-server-organize-trigger": kind,
    onClick: (event: MouseEvent<HTMLButtonElement>) => onOrganize(kind, event.currentTarget),
  });
  const groupAction = group ? (
    <InlineTextAction
      {...organizeProps("group")}
      aria-label={`${t("Move to group")}: ${group}`}
      startIcon={<Folder aria-hidden className="icon-xs" strokeWidth={1.5} />}
      truncate
      className="min-w-0 max-w-40"
    >
      {group}
    </InlineTextAction>
  ) : (
    <InlineAction {...organizeProps("group")} label={t("Move to group")}>
      <FolderPlus aria-hidden className="icon-sm" strokeWidth={1.5} />
    </InlineAction>
  );
  const tagAction = tags.length ? (
    <InlineTextAction
      {...organizeProps("tags")}
      aria-label={`${t("Tags")}: ${tags.join(", ")}`}
      truncate
      className="min-w-0 max-w-40"
    >
      {tags.join(", ")}
    </InlineTextAction>
  ) : (
    <InlineTextAction
      {...organizeProps("tags")}
      reveal="interaction"
      aria-label={t("Add a tag")}
      startIcon={<Plus aria-hidden className="icon-xs" strokeWidth={1.5} />}
    >
      {t("Tag")}
    </InlineTextAction>
  );
  const connectAction = canConnect ? (
    <InlineAction
      reveal="always"
      disabled={busy}
      loading={connecting}
      label={t("Connect to {p0}", { p0: server.name })}
      onClick={() => onConnect(false)}
    >
      <Terminal aria-hidden className="icon-sm" strokeWidth={1.5} />
    </InlineAction>
  ) : null;

  if (!cards) {
    return (
      <ActionHost
        as="li"
        {...rootProps}
        variant="row"
        controlMinHeight="compact"
        padding={{ block: "sm" }}
        className="flex min-w-0 items-center gap-1"
        selected={selectionMode ? checked : selected}
        interactionOpen={Boolean(organizing)}
      >
        {checkbox}
        <Button
          {...rowProps}
          data-action-primary=""
          variant="item"
          className="min-w-0 flex-1 items-center gap-2 text-start"
          onClick={onClick}
        >
          <span aria-hidden="true" className="grid shrink-0 place-items-center">
            {identityIcon}
          </span>
          <Text size="secondary" tone="primary" weight="medium" truncate className="min-w-0 shrink">
            {server.name}
          </Text>
          <Text size="caption" tone="muted" truncate className="min-w-0 flex-1">
            {address}
          </Text>
          {status ? <span className="flex shrink-0 items-center">{status}</span> : null}
        </Button>
        {/* Fixed slots keep status, group and tags in straight columns down the list. */}
        <span className="server-organize flex shrink-0 items-center gap-1">
          <span className="flex w-32 min-w-0">{groupAction}</span>
          <span className="flex w-36 min-w-0">{tagAction}</span>
        </span>
        {favoriteAction}
        {connectAction}
        {moreAction}
      </ActionHost>
    );
  }

  // Group and tag chips are buttons of their own, so they cannot sit inside the identity button:
  // on a card they are a sibling laid over its bottom line (the status moves with them; clicks
  // outside the chips fall through to the identity button) and the button keeps the line's height.
  const identityButton = (
    <Button
      data-action-primary=""
      variant="item"
      selected={selectionMode ? checked : selected}
      motion="none"
      controlHeight="auto"
      padding={{ inline: "none", block: "none" }}
      className="server-identity min-w-0 flex-1 flex-col items-stretch gap-0 text-start"
      {...rowProps}
      onClick={onClick}
    >
      <span className="flex min-w-0 flex-col gap-2 p-3">
        <span className={`flex min-w-0 items-center gap-2 ${canConnect ? "pe-12" : "pe-6"}`}>
          {identityIcon}
          <OverflowTooltip label={server.name}>
            <Text as="span" size="secondary" tone="inherit" weight="medium" truncate>
              {server.name}
            </Text>
          </OverflowTooltip>
        </span>
        <OverflowTooltip label={address}>
          <Text
            as="span"
            size="caption"
            tone="muted"
            truncate={!selected}
            className={selected ? "break-all whitespace-normal" : undefined}
          >
            {address}
          </Text>
        </OverflowTooltip>
        <span aria-hidden="true" className="mbs-1 block h-5" />
      </span>
    </Button>
  );
  return (
    <Surface
      as="li"
      variant="card"
      padding="none"
      className="flex min-w-0 overflow-hidden"
      {...rootProps}
    >
      <ActionHost
        selected={selectionMode ? checked : selected}
        interactionOpen={Boolean(organizing)}
        className="w-full min-w-0 items-stretch self-stretch"
      >
        {checkbox}
        <div className="relative flex min-w-0 flex-1">
          {identityButton}
          <div className="pointer-events-none absolute inset-x-2 bottom-3 flex h-5 items-center justify-between gap-2">
            <span
              className="server-organize pointer-events-auto flex min-w-0 items-center gap-1"
              onContextMenu={onContextMenu}
            >
              {groupAction}
              {tagAction}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {status}
              <span className="pointer-events-auto flex">{favoriteAction}</span>
            </span>
          </div>
        </div>
        <div className="absolute end-2 top-3 flex items-center gap-1 @max-[37.5rem]/server-catalog:gap-0">
          {connectAction}
          {moreAction}
        </div>
      </ActionHost>
    </Surface>
  );
}
