import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { useT } from "../../../shared/i18n";
import { BYWIRE_LABEL } from "../../../shared/model/bycoda-tool-guidance";
import { useState } from "react";
import { Server, Settings } from "../../../shared/ui/icons";
import {
  PickerCloseButton,
  PickerList,
  PopoverSearchHeader,
  usePickerList,
  type PickerOption,
} from "../../../shared/ui/picker";
import { HarnessIcon } from "./HarnessIcon";
import { MCP_PROVIDER_LABELS, scopeLabelWith } from "../../settings/public/mcp";

import { mcpPickerServers, type McpChoice } from "../model/mcpPicker";
import type { HarnessId } from "../model/session";
import {
  buildMcpAssistDraft,
  DecisionAssistTrigger,
} from "../../decision-assist/public/decisionAssist";

const serverKey = (server: McpChoice) =>
  `${server.provider}:${server.scope}:${server.configPath}:${server.name}`;

export function McpServerPicker({
  connections,
  harness,
  claudeStatus,
  loading,
  error,
  draftText = "",
  getDraftText,
  cwd,
  onPick,
  onManage,
  onDismiss,
}: {
  connections: McpChoice[];
  harness: HarnessId;
  claudeStatus: ReadonlyMap<string, string>;
  loading: boolean;
  error: string;
  draftText?: string;
  getDraftText?: () => string;
  cwd?: string;
  onPick: (server: McpChoice) => void;
  onManage: () => void;
  onDismiss: (reason: "escape" | "outside") => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const servers = mcpPickerServers(connections, harness, claudeStatus, query);
  const options: PickerOption[] =
    loading || error
      ? []
      : servers.map((server) => ({
          value: serverKey(server),
          title: server.provider === "hub" ? server.label : server.name,
          description: `${server.provider === "hub" ? BYWIRE_LABEL : MCP_PROVIDER_LABELS[server.provider]} · ${scopeLabelWith(server.scope, t)}`,
          icon:
            server.provider === "hub" ? (
              <Server className="icon-md" />
            ) : (
              <HarnessIcon
                harness={server.provider === "claude_desktop" ? "claude" : server.provider}
              />
            ),
          trailing:
            server.availability === "available" ? undefined : (
              <Text
                size="caption"
                tone={server.availability === "authentication" ? "warning" : "secondary"}
                truncate
                className="max-w-32"
              >
                {server.availability === "authentication"
                  ? t("Needs authentication")
                  : server.detail}
              </Text>
            ),
          disabled: server.availability !== "available",
        }));
  // Navigation restarts on a new query or harness; a refreshed list that no longer has the chosen
  // row available falls back to the first selectable row.
  const list = usePickerList({
    options,
    loop: true,
    resetKey: `${harness} ${query}`,
    value: null,
    onChange: (key) => {
      const server = servers.find((item) => serverKey(item) === key);
      if (server) onPick(server);
    },
  });

  return (
    <div data-mcp-picker className="overflow-hidden">
      <PopoverSearchHeader
        label={t("Search MCP servers")}
        placeholder={t("Search MCP servers…")}
        value={query}
        onValueChange={setQuery}
        {...list.searchProps}
        trailing={
          <div className="flex items-center gap-1">
            {servers.some((item) => item.availability === "available") ? (
              <DecisionAssistTrigger<Record<string, McpChoice>>
                kind="mcp"
                iconOnly
                size="sm"
                label={t("Suggest relevant MCP server")}
                cwd={cwd}
                scopeKey={`${cwd ?? ""}:${harness}`}
                buildDraft={() =>
                  buildMcpAssistDraft({
                    draftText: getDraftText?.() ?? draftText,
                    harness,
                    servers: servers.filter((item) => item.availability === "available"),
                    noneLabel: t("No MCP server needed"),
                  }).draft
                }
                canApply={(choiceId, snapshot) => {
                  if (choiceId === "none_needed") return true;
                  const chosen = snapshot?.[choiceId];
                  if (!chosen) return false;
                  const chosenKey = serverKey(chosen);
                  return servers.some(
                    (item) => item.availability === "available" && serverKey(item) === chosenKey,
                  );
                }}
                onApply={(choiceId, snapshot) => {
                  if (choiceId === "none_needed") return;
                  const chosen = snapshot?.[choiceId];
                  if (!chosen) return;
                  const chosenKey = serverKey(chosen);
                  const liveMatch = servers.find(
                    (item) => item.availability === "available" && serverKey(item) === chosenKey,
                  );
                  if (liveMatch) onPick(liveMatch);
                }}
              />
            ) : null}
            <Button
              iconOnly
              label={t("Manage MCP Servers…")}
              variant="ghost"
              size="sm"
              onClick={onManage}
            >
              <Settings className="icon-sm" />
            </Button>
            <PickerCloseButton
              label={t("Close MCP picker")}
              shortcut="Esc"
              onClick={() => onDismiss("escape")}
            />
          </div>
        }
      />
      <PickerList
        label={t("MCP servers")}
        controller={list}
        query={query}
        loading={loading}
        loadingLabel={t("Checking MCP servers…")}
        error={error || undefined}
        emptyLabel={query ? t("No matching MCP servers") : t("No MCP servers found")}
        listHeight="standard"
      />
    </div>
  );
}
