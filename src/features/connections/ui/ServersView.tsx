import { Sash } from "../../../shared/ui/Sash";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { ServersQuickJump, serverAddress as address, matchesServer } from "./ServersQuickJump";
import { ServersOverview } from "./ServersOverview";
import { useServerOverview } from "./useServerOverview";
import type { OverviewFilter } from "../model/serverOverview";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { LiveText } from "../../../shared/ui/LiveText";
import { Text } from "../../../shared/ui/Text";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Activity, type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { registerSshWorkspaceCatalog } from "../model/sshMobileWorkspaceControl";
import { ToolHeader } from "../../../app/shell/ToolNavigation";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { useRetainedScroll } from "../../../shared/hooks/useRetainedScroll";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { errorText } from "../../../shared/lib/errors";
import { copyWithFeedback } from "./serverActionFeedback";
import { t, useLocale } from "../../../shared/i18n";
import { RemoteActionError } from "./RemoteActionError";
import { describeRemoteError } from "../model/remoteFailure";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { Divider } from "../../../shared/ui/Divider";
import { Sheet } from "../../../shared/ui/Sheet";
import "./ServersView.css";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { FailureState } from "../../../shared/ui/FailureState";
import { ContextMenu, type ContextMenuItem } from "../../../shared/ui/ContextMenu";
import { Popover } from "../../../shared/ui/Popover";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { QuickConnect } from "./QuickConnect";
import {
  useOpenQuickServerTerminal,
  useOpenServerTerminal,
  useServerInventoryVisible,
} from "./ServersTerminalWorkspace";
import { SshServerEditor } from "./SshServerEditor";
import { SshSettings } from "./SshSettings";
import { TermiusImportDialog } from "./TermiusImportDialog";
import { ServersConnectionTools } from "./ServersConnectionTools";
import {
  removeSshConnection,
  updateServerMetadata,
  useServerInventory,
  type ServerMetadataPatch,
  type ServerRecord,
} from "../model/serverInventory";
import { SearchInput } from "../../../shared/ui/SearchInput";
import {
  CheckList,
  Clock,
  Copy,
  Download,
  Folder,
  Info,
  LayoutGrid,
  ListBullet,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Server,
  Settings,
  Star,
  Terminal,
  Trash2,
  X,
  Zap,
} from "../../../shared/ui/icons";
import { requestMachineEdit } from "../model/connections";
import { removeMachine } from "../model/removeMachine";
import { requestMachineAdd } from "../model/machineAdd";
import { MachineStatus, ReconnectAction } from "./ServerStatus";
import { RemoteConnectionDetails } from "./RemoteConnectionDetails";
import { ServerItem, type ServerMenuAt } from "./ServerItem";
import { ServerColorPopover } from "./ServerColorPopover";
import { ServerIdentity } from "./ServerIdentity";
import { ServerOrganization } from "./ServerOrganization";
import {
  ServerOrganizePopover,
  serverGroups,
  serverTags,
  type ServerOrganizeKind,
} from "./ServerQuickOrganize";
import { serverAccentColor } from "./serverColor";
import { useServersLayout, type ServersLayout } from "./serversLayout";

function ServersCardsSkeleton() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] content-start gap-2">
      {Array.from({ length: 4 }, (_, index) => (
        <Surface key={index} variant="card" padding="none">
          <div className="flex flex-col gap-2 p-3">
            <div className="flex items-center gap-2">
              <SkeletonBar shape="square" width="2rem" height="2rem" />
              <SkeletonBar width={`${55 + (index % 3) * 12}%`} height="0.75rem" />
            </div>
            <SkeletonBar width={`${65 + ((index + 1) % 3) * 10}%`} height="0.5rem" />
            <div className="mbs-1 flex items-center justify-between gap-2">
              <SkeletonBar shape="pill" width="4rem" height="1.125rem" />
              <SkeletonBar shape="pill" width="3rem" height="1.125rem" />
            </div>
          </div>
        </Surface>
      ))}
    </div>
  );
}

function ServersRowsSkeleton() {
  return (
    <div data-servers-layout="list" className="flex flex-col gap-0.5">
      {Array.from({ length: 5 }, (_, index) => (
        <div
          key={index}
          className="flex min-h-(--ui-control-height-compact) items-center gap-2 px-2"
        >
          <SkeletonBar shape="square" width="var(--ui-icon-md)" height="var(--ui-icon-md)" />
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <SkeletonBar width={index % 2 ? "30%" : "22%"} height="0.75rem" />
            <SkeletonBar width={index % 2 ? "36%" : "44%"} height="0.625rem" />
          </div>
          <div className="server-organize flex shrink-0 items-center gap-1">
            <span className="flex w-32">
              <SkeletonBar width="4rem" height="1.125rem" shape="pill" />
            </span>
            <span className="flex w-36">
              <SkeletonBar width="3rem" height="1.125rem" shape="pill" />
            </span>
          </div>
          <SkeletonBar shape="square" width="var(--ui-icon-sm)" height="var(--ui-icon-sm)" />
        </div>
      ))}
    </div>
  );
}

function ViewToggle({
  layout,
  onChange,
}: {
  layout: ServersLayout;
  onChange: (layout: ServersLayout) => void;
}) {
  useLocale();
  return (
    <SegmentedControl
      label={t("Server view")}
      value={layout}
      onValueChange={(next) => onChange(next as ServersLayout)}
      options={[
        {
          value: "list",
          label: t("List view"),
          icon: <ListBullet aria-hidden className="icon-sm" strokeWidth={1.5} />,
          iconOnly: true,
        },
        {
          value: "cards",
          label: t("Card view"),
          icon: <LayoutGrid aria-hidden className="icon-sm" strokeWidth={1.5} />,
          iconOnly: true,
        },
      ]}
    />
  );
}

export type ServersViewProps = {
  onClose?: () => void;
  onToggleSidebar?: () => void;
  besideRail?: boolean;
  compactRail?: boolean;
};

/** Inventory over the same machine IDs and host health used by Settings and the rail. */
export function ServersView({
  onClose = () => {},
  onToggleSidebar,
  besideRail = false,
  compactRail = false,
}: ServersViewProps = {}) {
  useLocale();
  const copyFeedback = useCopyFeedback();
  const { servers, loaded, loading, error, refresh } = useServerInventory();
  const openQuick = useOpenQuickServerTerminal();
  const openTerminal = useOpenServerTerminal();
  const inventoryVisible = useServerInventoryVisible();
  const [layout, setLayout] = useServersLayout();
  const [detailReady, setDetailReady] = useState(true);
  const detailOpenTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const connectingIds = useRef(new Set<string>());
  const [connecting, setConnecting] = useState<Set<string>>(new Set());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Release the pointer inspection timer when the catalog unmounts so it cannot update an unmounted view.
  useLayoutEffect(() => () => clearTimeout(detailOpenTimer.current), []);
  const canConnect = (server: ServerRecord) =>
    Boolean(openTerminal && (server.kind === "ssh" || server.machine?.ssh));
  const connect = (server: ServerRecord, inspect = true) => {
    if (!openTerminal || !canConnect(server) || connectingIds.current.has(server.id)) return;
    connectingIds.current.add(server.id);
    setConnecting(new Set(connectingIds.current));
    if (inspect) {
      clearTimeout(detailOpenTimer.current);
      setDetailReady(true);
      setSelectedId(server.id);
    }
    void openTerminal(server)
      .catch((reason) =>
        setFailure({
          title: t("Couldn’t open a terminal on {p0}", { p0: server.name }),
          error: errorText(reason),
          retry: () => connect(server, inspect),
        }),
      )
      .finally(() => {
        connectingIds.current.delete(server.id);
        setConnecting(new Set(connectingIds.current));
      });
  };
  const [quickConnect, setQuickConnect] = useState(false);
  const [sshSettings, setSshSettings] = useState(false);
  const [termiusImport, setTermiusImport] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsAnchor = useRef<HTMLButtonElement>(null);
  const [editor, setEditor] = useState<ServerRecord | "new" | undefined>();
  const [menu, setMenu] = useState<{ serverId: string; at: ServerMenuAt } | undefined>();
  const [colorTarget, setColorTarget] = useState<{
    serverId: string;
    at: ServerMenuAt;
  }>();
  const [organize, setOrganize] = useState<{
    serverId: string;
    kind: ServerOrganizeKind;
    at: ServerMenuAt;
  }>();
  const [deleteTarget, setDeleteTarget] = useState<{ server: ServerRecord }>();
  const [deleting, setDeleting] = useState<string>();
  // One failure: the title names what could not be done, and the retry belongs to this failure only.
  const [failure, setFailure] = useState<{ title: string; error: string; retry?: () => void }>();
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [bulkTargets, setBulkTargets] = useState<ServerRecord[]>();
  const [bulkBusy, setBulkBusy] = useState(false);
  const bulkLock = useRef(false);
  const [group, setGroup] = useRetainedState("servers:group", "");
  const [tag, setTag] = useRetainedState("servers:tag", "");
  const [favoritesOnly, setFavoritesOnly] = useRetainedState("servers:favorites", false);
  const [recentFirst, setRecentFirst] = useRetainedState("servers:recent", false);
  const [search, setSearch] = useRetainedState("servers:search", "");
  const [selectedId, setSelectedId] = useRetainedState<string | undefined>(
    "servers:selected",
    undefined,
  );
  const list = useRef<HTMLDivElement>(null);
  const retainListScroll = useRetainedScroll<HTMLDivElement>("servers:catalog", { ready: loaded });
  const overview = useServerOverview(servers, inventoryVisible && loaded && servers.length > 0);
  const [filter, setFilter] = useRetainedState<OverviewFilter>("servers:overview", "all");
  const pane = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>();
  const start = useRef({
    size: 0,
    previous: undefined as number | undefined,
    direction: 1,
    max: 0,
  });
  const resize = (delta: number) =>
    setWidth(
      Math.max(
        320,
        Math.min(start.current.max, start.current.size - delta * start.current.direction),
      ),
    );
  const groups = serverGroups(servers);
  const tags = serverTags(servers);
  const favoriteCount = servers.filter((server) => server.metadata.favorite).length;
  const filtered = servers.filter(
    (server) =>
      matchesServer(server, search) &&
      overview.matches(server, filter) &&
      (!group || server.metadata.group === group) &&
      (!tag || server.metadata.tags.includes(tag)) &&
      (!favoritesOnly || server.metadata.favorite),
  );
  if (recentFirst)
    filtered.sort((a, b) => (b.metadata.lastUsedAt ?? 0) - (a.metadata.lastUsedAt ?? 0));
  const mobileCatalog = useRef({ ready: false, servers: [] as ServerRecord[] });
  mobileCatalog.current = { ready: loaded && !loading && !error, servers: filtered };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Register the mounted catalog for workspace commands.
  useLayoutEffect(() => registerSshWorkspaceCatalog(() => mobileCatalog.current), []);
  const selected = servers.find((server) => server.id === selectedId);
  const closeDetails = () => {
    clearTimeout(detailOpenTimer.current);
    setSelectedId(undefined);
    Array.from(list.current?.querySelectorAll<HTMLButtonElement>("[data-server-row]") ?? [])
      .find((row) => row.dataset.serverRow === selectedId)
      ?.focus({ preventScroll: true });
  };
  const menuServer = menu ? servers.find((server) => server.id === menu.serverId) : undefined;
  const organizeServer = organize
    ? servers.find((server) => server.id === organize.serverId)
    : undefined;
  const colorServer = colorTarget
    ? servers.find((server) => server.id === colorTarget.serverId)
    : undefined;
  const filterCount = Number(!!group) + Number(!!tag) + Number(favoritesOnly);
  // One-click narrowing: favorites, groups and tags are pills, never hidden behind a panel.
  const showQuickFilters =
    servers.length > 0 &&
    (groups.length > 0 || tags.length > 0 || favoriteCount > 0 || filterCount > 0);
  // Search, filters and the layout switch only mean something once there are servers to narrow.
  const showCollectionTools =
    !loaded || servers.length > 0 || !!search.trim() || filterCount > 0 || recentFirst;
  const resetNarrowing = () => {
    setFilter("all");
    setSearch("");
    setGroup("");
    setTag("");
    setFavoritesOnly(false);
    setRecentFirst(false);
  };
  // Membership is separate from the inspected row. Hidden selections remain explicit.
  const checkedServers = servers.filter((server) => checkedIds.has(server.id));
  const visibleChecked = filtered.filter((server) => checkedIds.has(server.id)).length;
  const checkServer = (id: string, checked: boolean) =>
    setCheckedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  const runBulk = async (targets: ServerRecord[], remove: boolean) => {
    if (bulkLock.current) return;
    bulkLock.current = true;
    setBulkBusy(true);
    setFailure(undefined);
    const failed: ServerRecord[] = [];
    const failures: string[] = [];
    try {
      for (const server of targets) {
        try {
          if (remove) {
            if (server.kind === "ssh") await removeSshConnection(server.id);
            else
              await removeMachine({
                id: server.id,
                environmentId: server.machine?.environmentId,
              });
            setSelectedId((current) => (current === server.id ? undefined : current));
          } else await updateServerMetadata(server.id, { favorite: true });
          checkServer(server.id, false);
        } catch (reason) {
          failed.push(server);
          failures.push(`${server.name}: ${errorText(reason)}`);
        }
      }
      if (remove) setBulkTargets(failed.length ? failed : undefined);
      if (failures.length)
        setFailure({
          title: remove
            ? t("Couldn’t delete {p0} servers", { p0: failures.length })
            : t("Couldn’t favorite {p0} servers", { p0: failures.length }),
          error: failures.join("\n"),
        });
      return failures.join("\n");
    } finally {
      bulkLock.current = false;
      setBulkBusy(false);
    }
  };

  const runAction = async (work: () => Promise<unknown>, title: string) => {
    setFailure(undefined);
    try {
      await work();
    } catch (reason) {
      setFailure({
        title,
        error: errorText(reason),
        retry: () => void runAction(work, title),
      });
    }
  };
  const canEdit = (server: ServerRecord) => server.kind === "ssh" || Boolean(server.machine?.ssh);
  const editLabel = (server: ServerRecord) =>
    server.kind === "ssh" ? t("Edit SSH server") : t("Edit machine");
  const editServer = (server: ServerRecord) => {
    if (server.kind === "ssh") setEditor(server);
    else requestMachineEdit(server.id);
  };
  const menuItems = (server: ServerRecord): ContextMenuItem[] => [
    {
      kind: "item",
      id: "select",
      label: t("Select"),
      icon: <CheckList aria-hidden className="icon-sm" strokeWidth={1.5} />,
      disabled: bulkBusy || checkedIds.has(server.id),
    },
    ...(canConnect(server)
      ? [
          {
            kind: "item" as const,
            id: "connect",
            label: t("Connect"),
            icon: <Terminal aria-hidden className="icon-sm" strokeWidth={1.5} />,
            disabled: connecting.has(server.id),
          },
        ]
      : []),
    {
      kind: "item",
      id: "details",
      label: t("Show details"),
      icon: <Info aria-hidden className="icon-sm" strokeWidth={1.5} />,
    },
    // A Host record without SSH settings has no editor in Connections settings.
    ...(canEdit(server)
      ? [
          {
            kind: "item" as const,
            id: "edit",
            label: editLabel(server),
            icon: <Pencil aria-hidden className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
    {
      kind: "item",
      id: "favorite",
      label: server.metadata.favorite ? t("Unfavorite") : t("Favorite"),
      icon: (
        <Star
          aria-hidden
          className="icon-sm"
          strokeWidth={1.5}
          fill={server.metadata.favorite ? "currentColor" : "none"}
        />
      ),
    },
    {
      kind: "item",
      id: "group",
      label: t("Move to group"),
      icon: <Folder aria-hidden className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "tags",
      label: t("Add tag…"),
      icon: <Plus aria-hidden className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "color",
      label: t("Color…"),
      icon: <Palette aria-hidden className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "copy",
      label: t("Copy address"),
      icon: <Copy aria-hidden className="icon-sm" strokeWidth={1.5} />,
    },
    { kind: "sep" },
    {
      kind: "item",
      id: "delete",
      label: t("Delete"),
      icon: <Trash2 aria-hidden className="icon-sm" strokeWidth={1.5} />,
      danger: true,
      disabled: bulkBusy,
    },
  ];
  const pickMenuItem = (server: ServerRecord, id: string, at: ServerMenuAt) => {
    setMenu(undefined);
    if (id === "select") {
      setSelectedId(undefined);
      checkServer(server.id, true);
    } else if (id === "connect") connect(server, false);
    else if (id === "details") setSelectedId(server.id);
    else if (id === "edit") editServer(server);
    else if (id === "favorite") toggleFavorite(server);
    else if (id === "group" || id === "tags") setOrganize({ serverId: server.id, kind: id, at });
    else if (id === "color") setColorTarget({ serverId: server.id, at });
    else if (id === "copy")
      void runAction(
        () =>
          copyWithFeedback(copyFeedback.copyAsync, () =>
            navigator.clipboard.writeText(address(server)),
          ),
        t("Couldn’t copy the address of {p0}", { p0: server.name }),
      );
    else if (id === "delete") {
      setFailure(undefined);
      setDeleteTarget({ server });
    }
  };
  const openServerMenu = (serverId: string, at: ServerMenuAt) => setMenu({ serverId, at });
  const toggleFavorite = (server: ServerRecord) =>
    void runAction(
      () => updateServerMetadata(server.id, { favorite: !server.metadata.favorite }),
      t("Couldn’t update {p0}", { p0: server.name }),
    );
  const openOrganize = (server: ServerRecord, kind: ServerOrganizeKind, at: HTMLElement) =>
    setOrganize((current) =>
      current?.serverId === server.id && current.kind === kind && current.at === at
        ? undefined
        : { serverId: server.id, kind, at },
    );
  const organizingFor = (server: ServerRecord) =>
    organize?.serverId === server.id ? organize.kind : undefined;
  // Deleting is not reversible: the question stays open until the store confirms, and a second press is ignored.
  const deleteServer = async (server: ServerRecord) => {
    if (deleting || bulkLock.current) return;
    setDeleting(server.id);
    setFailure(undefined);
    try {
      if (server.kind === "ssh") await removeSshConnection(server.id);
      else await removeMachine({ id: server.id, environmentId: server.machine?.environmentId });
      setSelectedId((current) => (current === server.id ? undefined : current));
    } finally {
      // A failure is thrown to the confirmation, which shows it and offers another try.
      setDeleting(undefined);
    }
  };
  const saveColor = (serverId: string, patch: ServerMetadataPatch) =>
    void runAction(() => updateServerMetadata(serverId, patch), t("Couldn’t update the server"));
  return (
    <Text
      as="section"
      size="inherit"
      tone="primary"
      aria-label={t("Servers")}
      className="@container/servers flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <PaneHeader
        dragRegion
        chromeInset={!besideRail ? true : compactRail ? "compact" : false}
        className="select-none"
        leading={
          besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
        }
        trailing={IS_MAC ? null : <WindowControls />}
      >
        <ToolHeader>
          <Text
            as="div"
            size="body"
            tone="inherit"
            className="flex min-w-0 flex-1 items-center gap-2 px-3"
          >
            <Server aria-hidden className="icon-sm shrink-0" tone="muted" strokeWidth={1.5} />
            <Text size="inherit" tone="inherit" truncate>
              {t("Servers")}
            </Text>
          </Text>
        </ToolHeader>
      </PaneHeader>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-2">
        <div className="servers-search-actions flex min-w-0 basis-64 flex-1 items-center gap-2">
          {showCollectionTools ? (
            <>
              <SearchInput
                appearance="field"
                containerClassName="servers-search min-w-0 max-w-96 flex-1"
                aria-label={t("Search servers")}
                placeholder={t("Search by name or address")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <Button
                variant="ghost"
                iconOnly
                label={t("Recently used first")}
                pressed={recentFirst}
                onClick={() => setRecentFirst(!recentFirst)}
              >
                <Clock aria-hidden className="icon-sm" strokeWidth={1.5} />
              </Button>
              <ViewToggle layout={layout} onChange={setLayout} />
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ServersQuickJump
            visible={inventoryVisible}
            servers={servers}
            canConnect={canConnect}
            onInspect={(server) => {
              clearTimeout(detailOpenTimer.current);
              setDetailReady(true);
              setSelectedId(server.id);
            }}
            onConnect={(server) => connect(server)}
            onQuick={openQuick ? () => setQuickConnect(true) : undefined}
          />
          <Button
            ref={actionsAnchor}
            variant="primary"
            aria-expanded={actionsOpen}
            aria-haspopup="menu"
            startIcon={<Plus aria-hidden className="icon-sm" strokeWidth={1.5} />}
            onClick={() => setActionsOpen(!actionsOpen)}
          >
            {t("Add")}
          </Button>
          {actionsOpen ? (
            <DropdownMenu
              anchor={actionsAnchor}
              label={t("Add")}
              items={[
                {
                  kind: "item",
                  id: "add-ssh",
                  label: t("Add SSH server"),
                  icon: <Terminal aria-hidden className="icon-sm" strokeWidth={1.5} />,
                },
                {
                  kind: "item",
                  id: "add-machine",
                  label: t("Add a computer"),
                  description: t("Connect a computer running bycoda Host"),
                  icon: <Server aria-hidden className="icon-sm" strokeWidth={1.5} />,
                },
                ...(openQuick
                  ? [
                      {
                        kind: "item" as const,
                        id: "quick-connect",
                        label: t("Quick connect"),
                        icon: <Zap aria-hidden className="icon-sm" strokeWidth={1.5} />,
                      },
                    ]
                  : []),
                { kind: "sep" },
                {
                  kind: "item",
                  id: "import-termius",
                  label: t("Import from Termius"),
                  icon: <Download aria-hidden className="icon-sm" strokeWidth={1.5} />,
                },
                {
                  kind: "item",
                  id: "ssh-settings",
                  label: t("SSH settings"),
                  icon: <Settings aria-hidden className="icon-sm" strokeWidth={1.5} />,
                },
              ]}
              onClose={() => setActionsOpen(false)}
              onPick={(id) => {
                setActionsOpen(false);
                if (id === "add-ssh") setEditor("new");
                else if (id === "add-machine") requestMachineAdd();
                else if (id === "quick-connect") setQuickConnect(true);
                else if (id === "ssh-settings") setSshSettings(true);
                else setTermiusImport(true);
              }}
            />
          ) : null}
        </div>
      </div>
      {error && loaded ? (
        <div className="px-3 py-2">
          <RemoteActionError
            title={
              loaded
                ? t("Couldn’t refresh servers. Showing last loaded data.")
                : t("Couldn’t load servers.")
            }
            error={describeRemoteError(error)}
            action={{ label: t("Retry"), pending: loading, onClick: refresh }}
          />
        </div>
      ) : null}
      {failure ? (
        <div className="px-3 pt-2">
          <RemoteActionError
            title={failure.title}
            error={describeRemoteError(failure.error)}
            action={failure.retry ? { label: t("Retry"), onClick: failure.retry } : undefined}
          />
        </div>
      ) : null}
      {showQuickFilters ? (
        <div
          role="toolbar"
          aria-label={t("Server filters")}
          className="flex shrink-0 flex-wrap items-center gap-1 px-4 py-1"
        >
          <Button
            variant="ghost"
            size="sm"
            pressed={filterCount === 0}
            onClick={() => {
              setGroup("");
              setTag("");
              setFavoritesOnly(false);
            }}
          >
            {t("All")}
            <Badge size="xs" variant="count">
              {servers.length}
            </Badge>
          </Button>
          {favoriteCount > 0 || favoritesOnly ? (
            <Button
              variant="ghost"
              size="sm"
              pressed={favoritesOnly}
              startIcon={
                <Star
                  aria-hidden
                  className="icon-sm"
                  strokeWidth={1.5}
                  tone={favoritesOnly ? "accent" : undefined}
                  fill={favoritesOnly ? "currentColor" : "none"}
                />
              }
              onClick={() => setFavoritesOnly(!favoritesOnly)}
            >
              {t("Favorites")}
              <Badge size="xs" variant="count">
                {favoriteCount}
              </Badge>
            </Button>
          ) : null}
          {groups.length > 0 ? (
            <div role="group" aria-label={t("Groups")} className="contents">
              {groups.map((name) => (
                <Button
                  key={name}
                  variant="ghost"
                  size="sm"
                  pressed={group === name}
                  startIcon={<Folder aria-hidden className="icon-sm" strokeWidth={1.5} />}
                  onClick={() => setGroup(group === name ? "" : name)}
                >
                  {name}
                  <Badge size="xs" variant="count">
                    {servers.filter((server) => server.metadata.group === name).length}
                  </Badge>
                </Button>
              ))}
            </div>
          ) : null}
          {tags.length > 0 ? (
            <div role="group" aria-label={t("Tags")} className="contents">
              {tags.map((name) => (
                <Button
                  key={name}
                  variant="ghost"
                  size="sm"
                  pressed={tag === name}
                  onClick={() => setTag(tag === name ? "" : name)}
                >
                  <Text as="span" size="inherit" tone="muted" aria-hidden>
                    #
                  </Text>
                  {name}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {loaded && servers.length > 0 ? (
        <ServersOverview counts={overview.counts} filter={filter} onChange={setFilter} />
      ) : null}
      <div
        ref={list}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col @min-[44rem]/servers:flex-row"
      >
        <div
          ref={retainListScroll}
          className={[
            "servers-catalog min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pt-2 pb-4",
            // An empty, failed or fully filtered catalog centers its state in the free space.
            (!loaded && error) || (loaded && (servers.length === 0 || filtered.length === 0))
              ? "flex flex-col"
              : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {!loaded && error ? (
            <FailureState
              context="panel"
              illustration="unreachable"
              title={t("Couldn’t load servers.")}
              description={describeRemoteError(error).message}
              error={describeRemoteError(error).details}
              onRetry={() => void refresh()}
              retrying={loading}
            />
          ) : null}
          {!loaded && !error ? (
            <Skeleton
              label={t("Loading servers…")}
              placeholder={layout === "cards" ? <ServersCardsSkeleton /> : <ServersRowsSkeleton />}
            />
          ) : null}
          {loaded && servers.length === 0 ? (
            <EmptyState
              kind="empty"
              illustration="connect-computer"
              title={t("No servers yet.")}
              description={t("Add an SSH server to open terminals, files and tunnels on it.")}
              action={{ label: t("Add SSH server"), onClick: () => setEditor("new") }}
            />
          ) : null}
          {servers.length > 0 && filtered.length === 0 ? (
            <EmptyState
              context="panel"
              kind="filtered"
              title={
                filter === "running" && !overview.forwards.verified
                  ? overview.forwards.statusError
                    ? t("Couldn’t read forwarding status.")
                    : t("Loading…")
                  : t("No matching servers")
              }
              description={t("Try a different search or reset the filters.")}
              onReset={resetNarrowing}
              resetLabel={t("Reset filters")}
            />
          ) : null}
          {checkedServers.length > 0 ? (
            <Text
              as="div"
              size="caption"
              tone="inherit"
              aria-busy={bulkBusy}
              {...surfaceAttributes(
                { variant: "reading-base" },
                "servers-selection-bar sticky top-0 z-1",
              )}
            >
              <Checkbox
                aria-label={t("Select visible servers")}
                disabled={!filtered.length || bulkBusy}
                disabledReason={
                  bulkBusy
                    ? t("Wait for the current action to finish.")
                    : !filtered.length
                      ? t("No servers to select.")
                      : undefined
                }
                checked={filtered.length > 0 && visibleChecked === filtered.length}
                indeterminate={visibleChecked > 0 && visibleChecked < filtered.length}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setCheckedIds((previous) => {
                    const next = new Set(previous);
                    for (const server of filtered) {
                      if (checked) next.add(server.id);
                      else next.delete(server.id);
                    }
                    return next;
                  });
                }}
              />
              <LiveText
                size="inherit"
                text={`${t("{p0} selected", { p0: checkedServers.length })}${
                  checkedServers.length > visibleChecked
                    ? ` · ${t("{p0} hidden", { p0: checkedServers.length - visibleChecked })}`
                    : ""
                }`}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={bulkBusy}
                disabledReason={bulkBusy ? t("Wait for the current action to finish.") : undefined}
                onClick={() => setCheckedIds(new Set())}
              >
                {t("Clear selection")}
              </Button>
              <div className="ms-auto flex flex-wrap items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={bulkBusy}
                  disabledReason={
                    bulkBusy ? t("Wait for the current action to finish.") : undefined
                  }
                  onClick={() => void runBulk(checkedServers, false)}
                  startIcon={<Star aria-hidden className="icon-sm" strokeWidth={1.5} />}
                >
                  {t("Favorite")}
                </Button>
                <Button
                  tone="danger"
                  size="sm"
                  disabled={bulkBusy}
                  disabledReason={
                    bulkBusy ? t("Wait for the current action to finish.") : undefined
                  }
                  onClick={() => {
                    setFailure(undefined);
                    setBulkTargets([...checkedServers]);
                  }}
                  startIcon={<Trash2 aria-hidden className="icon-sm" strokeWidth={1.5} />}
                >
                  {t("Delete selected")}
                </Button>
              </div>
            </Text>
          ) : null}
          {filtered.length > 0 ? (
            <ul
              aria-label={t("Servers")}
              data-servers-layout={layout}
              {...surfaceAttributes(
                layout === "cards"
                  ? { variant: "page" }
                  : { variant: "card", frame: "card", radius: "card", dividers: "card" },
                layout === "cards"
                  ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] content-start gap-2"
                  : "flex flex-col px-2 py-1",
              )}
            >
              {filtered.map((server) => (
                <ServerItem
                  key={server.id}
                  server={server}
                  address={address(server)}
                  layout={layout}
                  selected={selectedId === server.id}
                  checked={checkedIds.has(server.id)}
                  selectionMode={checkedServers.length > 0}
                  busy={bulkBusy}
                  onCheck={(checked) => {
                    setSelectedId(undefined);
                    checkServer(server.id, checked);
                  }}
                  accent={serverAccentColor(server)}
                  canConnect={canConnect(server)}
                  connecting={connecting.has(server.id)}
                  onSelect={(event) => {
                    clearTimeout(detailOpenTimer.current);
                    setSelectedId(server.id);
                    // Let the first pointer double-click finish before the catalog reflows.
                    // Keyboard and assistive activation open the details immediately.
                    const defer =
                      event.detail > 0 && canConnect(server) && !(selected && detailReady);
                    setDetailReady(!defer);
                    if (defer)
                      detailOpenTimer.current = setTimeout(() => setDetailReady(true), 240);
                  }}
                  onConnect={(inspect) => connect(server, inspect)}
                  onMenu={(at) => openServerMenu(server.id, at)}
                  onFavorite={() => toggleFavorite(server)}
                  onOrganize={(kind, anchor) => openOrganize(server, kind, anchor)}
                  organizing={organizingFor(server)}
                />
              ))}
            </ul>
          ) : null}
        </div>
        {selected && detailReady ? (
          <Activity mode={inventoryVisible ? "visible" : "hidden"}>
            <Divider decorative className="@min-[44rem]/servers:hidden" />
            <Sash
              orientation="vertical"
              label={t("Resize server details")}
              className="hidden @min-[44rem]/servers:block"
              onResizeStart={() => {
                const node = pane.current;
                if (node)
                  start.current = {
                    size: node.offsetWidth,
                    previous: width,
                    direction: getComputedStyle(node).direction === "rtl" ? -1 : 1,
                    max: (node.parentElement?.clientWidth ?? 0) - 300,
                  };
              }}
              onResize={resize}
              onResizeEnd={(delta, { cancelled, moved }) => {
                if (cancelled) setWidth(start.current.previous);
                else if (moved) resize(delta);
              }}
              onReset={() => setWidth(undefined)}
            />
            <div
              ref={pane}
              style={
                width === undefined
                  ? undefined
                  : ({ "--server-detail-width": `${width}px` } as CSSProperties)
              }
              className="servers-detail-pane relative min-h-0 min-w-0"
            >
              <Sheet
                modal={false}
                role="region"
                anchor="container"
                surface="canvas"
                expanded
                escapeScope="[data-app-servers]"
                title={t("Server details")}
                motion="none"
                initialFocus={false}
                dismissOnOutside={false}
                padding="none"
                onClose={closeDetails}
                header={
                  <PaneHeader
                    leading={
                      <ServerIdentity
                        accent={serverAccentColor(selected)}
                        kind={selected.machine ? "host" : "ssh"}
                      />
                    }
                    title={
                      <OverflowTooltip label={selected.name}>
                        <Text as="span" size="secondary" tone="inherit" truncate className="block">
                          {selected.name}
                        </Text>
                      </OverflowTooltip>
                    }
                    actions={
                      <>
                        <Button
                          variant="ghost"
                          iconOnly
                          pressed={selected.metadata.favorite}
                          label={
                            selected.metadata.favorite
                              ? t("Remove from favorites")
                              : t("Add to favorites")
                          }
                          onClick={() => toggleFavorite(selected)}
                        >
                          <Star
                            aria-hidden
                            className="icon-sm"
                            strokeWidth={1.5}
                            tone={selected.metadata.favorite ? "accent" : undefined}
                            fill={selected.metadata.favorite ? "currentColor" : "none"}
                          />
                        </Button>
                        {canEdit(selected) ? (
                          <Button
                            variant="ghost"
                            iconOnly
                            label={editLabel(selected)}
                            onClick={() => editServer(selected)}
                          >
                            <Pencil aria-hidden className="icon-sm" strokeWidth={1.5} />
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          iconOnly
                          label={t("Server actions")}
                          aria-haspopup="menu"
                          aria-expanded={menu?.serverId === selected.id}
                          onClick={(event) => openServerMenu(selected.id, event.currentTarget)}
                        >
                          <MoreHorizontal aria-hidden className="icon-sm" strokeWidth={1.5} />
                        </Button>
                        <Button
                          variant="ghost"
                          iconOnly
                          label={t("Close server details")}
                          onClick={closeDetails}
                        >
                          <X aria-hidden className="icon-sm" strokeWidth={1.5} />
                        </Button>
                      </>
                    }
                  />
                }
              >
                <div className="min-w-0 px-4 pbs-3 pbe-2">
                  <ServerOrganization
                    server={selected}
                    organizing={organizingFor(selected)}
                    onOrganize={(kind, anchor) => openOrganize(selected, kind, anchor)}
                  />
                  {selected.machine ? (
                    <div className="mbe-3 flex flex-wrap items-start justify-between gap-2">
                      <MachineStatus
                        key={selected.id}
                        machine={selected.machine}
                        details
                        showDiagnostics={false}
                      />
                      <div className="flex shrink-0 items-center">
                        <ReconnectAction machine={selected.machine} />
                      </div>
                    </div>
                  ) : null}
                  <DescriptionList>
                    <DescriptionItem term={t("Address")} monospace>
                      <div className="flex min-w-0 items-center gap-1">
                        <Text wrap="anywhere">{address(selected)}</Text>
                        <CopyButton
                          iconOnly
                          variant="ghost"
                          label={t("Copy address")}
                          text={address(selected)}
                          resetKeys={[selected.id]}
                        />
                      </div>
                    </DescriptionItem>
                    {selected.machine?.ssh || selected.sshEndpoint ? (
                      <>
                        <DescriptionItem term={t("SSH port")}>
                          {selected.effectiveSshEndpoint?.port ??
                            selected.sshEndpoint?.port ??
                            selected.machine?.ssh?.port ??
                            22}
                        </DescriptionItem>
                        {selected.machine?.ssh ? (
                          <DescriptionItem term={t("Host service port")}>
                            {selected.machine.ssh.remotePort}
                          </DescriptionItem>
                        ) : null}
                      </>
                    ) : null}
                  </DescriptionList>
                </div>
                <ServersConnectionTools
                  forwardSnapshot={overview.forwards}
                  key={selected.id}
                  server={selected}
                  servers={servers}
                  onUseServer={setSelectedId}
                  onEditServer={(existing) => {
                    setSelectedId(existing.id);
                    setEditor(existing);
                  }}
                />
                {selected.machine ? (
                  <Disclosure className="mx-4 mbe-4" size="sm" summary={t("Diagnostics")}>
                    <RemoteConnectionDetails environmentId={selected.machine.environmentId} />
                  </Disclosure>
                ) : null}
              </Sheet>
            </div>
          </Activity>
        ) : null}
      </div>
      {menuServer && menu ? (
        <ContextMenu
          {...(menu.at instanceof HTMLElement
            ? { anchor: menu.at }
            : { x: menu.at.x, y: menu.at.y })}
          ariaLabel={menuServer.name}
          items={menuItems(menuServer)}
          onPick={(id) => pickMenuItem(menuServer, id, menu.at)}
          onClose={() => setMenu(undefined)}
        />
      ) : null}
      {organizeServer && organize ? (
        <ServerOrganizePopover
          key={`${organize.serverId}:${organize.kind}`}
          server={organizeServer}
          servers={servers}
          kind={organize.kind}
          anchor={organize.at}
          onDismiss={() => setOrganize(undefined)}
        />
      ) : null}
      {colorServer && colorTarget ? (
        <Popover
          anchor={colorTarget.at}
          align="start"
          width={248}
          kind="dialog"
          aria-label={t("Server color")}
          variant="panel"
          onDismiss={() => setColorTarget(undefined)}
        >
          <ServerColorPopover
            server={colorServer}
            onPick={(patch) => saveColor(colorServer.id, patch)}
          />
        </Popover>
      ) : null}
      {bulkTargets ? (
        <ConfirmDialog
          request={{
            title: t("Delete {p0} servers?", { p0: bulkTargets.length }),
            message: t(
              "Removes saved connections from bycoda. Machines and their running sessions are not deleted.",
            ),
            confirmLabel: t("Delete selected"),
            confirmDisabled: bulkBusy,
            onConfirm: async () => {
              const failure = await runBulk(bulkTargets, true);
              if (failure) throw new Error(failure);
            },
            details: (
              <ul className="max-h-48 overflow-auto">
                {bulkTargets.map((server) => (
                  <li key={server.id} className="py-1">
                    <Text as="span" size="inherit" tone="inherit" weight="medium">
                      {server.name}
                    </Text>
                    <Text wrap="anywhere" tone="muted" className="block">
                      {address(server)}
                    </Text>
                  </li>
                ))}
              </ul>
            ),
          }}
          onSettle={(confirmed) => {
            // runBulk owns successful removal and keeps only failed targets for retry.
            if (!confirmed && !bulkLock.current) setBulkTargets(undefined);
          }}
        />
      ) : null}
      {deleteTarget ? (
        <ConfirmDialog
          request={{
            title: t("Delete {p0}?", { p0: deleteTarget.server.name }),
            message: t(
              "Removes saved connections from bycoda. Machines and their running sessions are not deleted.",
            ),
            details: <Text wrap="anywhere">{address(deleteTarget.server)}</Text>,
            confirmLabel: t("Delete"),
            onConfirm: () => deleteServer(deleteTarget.server),
          }}
          onSettle={() => setDeleteTarget(undefined)}
        />
      ) : null}
      {quickConnect ? <QuickConnect onClose={() => setQuickConnect(false)} /> : null}
      {termiusImport ? (
        <TermiusImportDialog servers={servers} onClose={() => setTermiusImport(false)} />
      ) : null}
      {sshSettings ? (
        <SshSettings
          servers={servers}
          onClose={() => setSshSettings(false)}
          onUseServer={setSelectedId}
          onEditServer={(server) => {
            setSelectedId(server.id);
            setEditor(server);
          }}
        />
      ) : null}
      {editor ? (
        <SshServerEditor
          key={editor === "new" ? "new" : editor.id}
          server={editor === "new" ? undefined : editor}
          onClose={() => setEditor(undefined)}
          onSaved={(saved) => {
            setSelectedId(saved.id);
            setEditor(undefined);
          }}
        />
      ) : null}
    </Text>
  );
}
