import { Text } from "../../../shared/ui/Text";
import { useId, useState } from "react";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Switch } from "../../../shared/ui/Switch";
import { Spinner } from "../../../shared/ui/Spinner";
import { InlineError } from "../../../shared/ui/InlineError";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { t } from "../../../shared/i18n";
import { loadWorkspaceSnapshot } from "../../sessions/public/sessionStore";
import { useServerInventory, type ServerRecord } from "../model/serverInventory";
import {
  serverTerminalRestoreState,
  useServerTerminalRestoreState,
} from "../model/serverTerminalRestoreState";
import type { ServerTerminalRestoreTab } from "../model/serverTerminalRestore";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { ServerTerminalRestorePreview } from "./ServerTerminalRestorePreview";

function PendingServerTabs({
  onConnect,
}: {
  onConnect: (server: ServerRecord, replacingPendingId?: string) => void | Promise<void>;
}) {
  const state = useServerTerminalRestoreState();
  const inventory = useServerInventory();
  if (!state.restore) return null;
  return (
    <div className="max-h-[35vh] overflow-auto">
      {inventory.error && !state.loadFailed ? (
        <InlineError retry={{ onRetry: inventory.refresh, pending: inventory.loading }}>
          {t("Couldn’t load saved SSH tabs.")}
        </InlineError>
      ) : null}
      <ServerTerminalRestorePreview
        restore={{
          ...state.restore,
          tabs: state.restore.tabs.filter((tab) => state.pending.includes(tab.tabId)),
        }}
        servers={inventory.servers}
        inventoryReady={inventory.loaded && !inventory.error && !inventory.loading}
        onRemove={serverTerminalRestoreState.remove}
        onConnect={(tab, server) => {
          return onConnect(server, tab.tabId);
        }}
      />
    </div>
  );
}

export function ServerTerminalRestoreControls({
  openTabs,
  onConnect,
  compact = false,
}: {
  compact?: boolean;
  openTabs: readonly ServerTerminalRestoreTab[];
  onConnect: (server: ServerRecord, replacingPendingId?: string) => void | Promise<void>;
}) {
  const state = useServerTerminalRestoreState();
  const regionId = useId();
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(!compact);
  const [seenCompact, setSeenCompact] = useState(compact);
  // Follow the prop during render: a new layout restarts from its default.
  if (seenCompact !== compact) {
    setSeenCompact(compact);
    setExpanded(!compact);
  }
  const retryLoad = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const raw = await loadWorkspaceSnapshot();
      serverTerminalRestoreState.initialize(
        raw && typeof raw === "object" && "serversRestore" in raw ? raw.serversRestore : undefined,
      );
    } catch {
      serverTerminalRestoreState.loadFailed();
    } finally {
      setLoading(false);
    }
  };
  if (!state.owner) return null;
  const hasPending = state.pending.length > 0;
  const saving = state.saveStatus === "saving";
  return (
    <Text
      as="section"
      size="caption"
      tone="inherit"
      aria-label={t("Saved SSH tabs")}
      {...surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0 px-3")}
    >
      {/* The collapsible section exists only while tabs wait for a decision; otherwise just the Remember toggle stays reachable. */}
      {hasPending ? (
        <SectionLabel
          size="secondary"
          collapsible
          expanded={expanded}
          onExpandedChange={setExpanded}
          controls={regionId}
          count={state.pending.length}
        >
          {t("Saved SSH tabs")}
        </SectionLabel>
      ) : null}
      {/* Kept mounted while collapsed so a selection in the saved-tab list survives. */}
      <div
        id={regionId}
        hidden={hasPending && !expanded}
        className={!hasPending || expanded ? "flex flex-col gap-2 py-1" : "hidden"}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Switch
            label={
              <span className="inline-flex items-center gap-1">
                {t("Remember saved SSH tabs")}
                <span className="icon-xs inline-grid shrink-0 place-items-center">
                  {saving ? <Spinner size="xs" /> : null}
                </span>
              </span>
            }
            labelText={{ size: "secondary" }}
            aria-busy={saving || undefined}
            checked={state.restore?.enabled === true}
            disabled={!state.initialized}
            onCheckedChange={(checked) => serverTerminalRestoreState.setEnabled(checked, openTabs)}
          />
          <InfoPopover label={t("Saved SSH tabs")}>
            {t(
              "Restored tabs reconnect only when you choose Connect. This opens a new shell; previous commands are not replayed.",
            )}
          </InfoPopover>
        </div>
        {state.saveStatus === "failed" ? (
          <InlineError
            details={state.saveError}
            retry={
              state.canRetrySave
                ? { onRetry: () => void serverTerminalRestoreState.retrySave() }
                : undefined
            }
          >
            {t("Couldn’t save SSH tabs.")}
          </InlineError>
        ) : null}
        {state.loadFailed ? (
          <InlineError retry={{ onRetry: () => void retryLoad(), pending: loading }}>
            {t("Couldn’t load saved SSH tabs.")}
          </InlineError>
        ) : null}
        {state.pending.length ? <PendingServerTabs onConnect={onConnect} /> : null}
      </div>
    </Text>
  );
}
