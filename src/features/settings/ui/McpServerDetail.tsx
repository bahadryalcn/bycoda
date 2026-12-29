import { MetaLine } from "../../../shared/ui/MetaLine";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { t, useFormat, useT } from "../../../shared/i18n";
import { Badge, type BadgeTone } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { Sheet } from "../../../shared/ui/Sheet";
import { Select } from "../../../shared/ui/Select";
import { TextField } from "../../../shared/ui/TextField";
import { Group, Row, Toggle, useLeaveGuard } from "../../../shared/ui/settings";
import { FolderOpen } from "../../../shared/ui/icons";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { revealPath } from "../../../platform/tauri/fs";
import {
  canSignInMcp,
  formatMcpImportNotice,
  MCP_PROVIDER_LABELS,
  scopeLabel,
  type ManagedMcpIdentity,
  type ManagedMcpConfig,
  type McpLoadingState,
  type McpMemoryStop,
  type McpSharing,
} from "../model/mcp";
import { confirmInApp } from "../../../shared/model/appConfirm";
import { BYWIRE_LABEL } from "../../../shared/model/bycoda-tool-guidance";
import { mcpEntryLabel, type McpCatalogEntry, type McpEntryStatus } from "../model/mcpCatalog";
import type { McpServerRow } from "../model/mcpSettingsCache";
import type { McpHub } from "../hooks/useMcpHub";
import type { RemoteMcpConfigTarget } from "../model/mcpConfigTarget";
import { projectName } from "../../../shared/lib/paths";
import { errorText } from "../../../shared/lib/errors";
import { AddServerModal, ProviderIcon } from "./McpAddServer";
import { McpServerConfigEditor } from "./McpServerConfigEditor";
import { McpProjectCredentials } from "./McpProjectCredentials";
import { McpConnectionCheck } from "./McpConnectionCheck";
import { McpReadTools } from "./McpReadTools";

export const STATUS_TONE: Record<McpEntryStatus, BadgeTone> = {
  ready: "success",
  "signed-in": "success",
  failed: "danger",
  "sign-in": "warning",
  expired: "warning",
  configured: "neutral",
  off: "neutral",
};

export function statusLabel(status: McpEntryStatus): string {
  if (status === "failed") return t("Connection failed");
  return status === "ready"
    ? t("Ready")
    : status === "signed-in"
      ? t("Signed in")
      : status === "sign-in"
        ? t("Needs sign-in")
        : status === "expired"
          ? t("Sign-in expired")
          : status === "off"
            ? t("Off")
            : t("Configured");
}

/** Where the Host found a server, in the owner's words. */
export function sourceLabel(source: string): string {
  if (source === "bycoda" || source === "bycoda-project")
    return `${BYWIRE_LABEL}, ${scopeLabel(source === "bycoda" ? "user" : "project")}`;
  if (source === "claude-plugin") return t("Claude plugin");
  if (source === "claude-account") return t("Claude account");
  if (source === "codex-account") return t("Codex account");
  if (source === "claude-project") return t("Claude Code project");
  if (source === "codex-project") return t("Codex project");
  if (source === "claude") return MCP_PROVIDER_LABELS.claude;
  if (source === "claude_desktop") return MCP_PROVIDER_LABELS.claude_desktop;
  if (source === "codex") return MCP_PROVIDER_LABELS.codex;
  if (source === "opencode") return MCP_PROVIDER_LABELS.opencode;
  const providerLabels: Record<string, string> = {
    cursor: "Cursor",
    gemini: "Gemini CLI",
    antigravity: "Antigravity",
    grok: "Grok",
    pi: "Pi",
    "oh-my-pi": "Oh My Pi",
    hermes: "Hermes",
    shared: "mcp.json",
  };
  const provider = providerLabels[source.replace(/-project$/, "")];
  if (provider) return provider;
  return source;
}

/** What a stdio server's process sharing means for the sessions that use it. */
function sharingDescription(sharing: McpSharing): string {
  return sharing === "shared"
    ? t("All sessions share one process.")
    : sharing === "project"
      ? t("Sessions in the same project share one process.")
      : t("Each session starts its own process.");
}

/** The Hub's last memory stop of this server, when it stopped one of its processes. */
function MemoryStopNotice({ name, loading }: { name: string; loading?: McpLoadingState }) {
  const format = useFormat();
  const stop = loading?.memoryStops
    ?.filter((entry) => entry.name === name)
    .reduce<McpMemoryStop | undefined>(
      (latest, entry) => (!latest || entry.at > latest.at ? entry : latest),
      undefined,
    );
  if (!stop || !loading?.memoryLimitBytes) return null;
  return (
    <InlineMessage tone="warning" live="off">
      {t("Stopped for using {p0} (limit {p1}) at {p2}; it restarts on its next use.", {
        p0: format.formatBytes(stop.rssBytes),
        p1: format.formatBytes(loading.memoryLimitBytes),
        p2: format.formatDate(stop.at, { dateStyle: "medium", timeStyle: "short" }),
      })}
    </InlineMessage>
  );
}

type ManagedAction =
  | "edit"
  | "remove"
  | "toggle"
  | "reimport"
  | "sharing"
  | "read-tools"
  | "import";

export type McpRowActions = {
  /** An operation is running; every other change waits. */
  locked: boolean;
  busyKey: string;
  canToggle: (server: McpServerRow) => boolean;
  toggleBlockedReason: (server: McpServerRow) => string | undefined;
  setEnabled: (server: McpServerRow) => Promise<void>;
  providerSignIn: (server: McpServerRow) => Promise<void>;
  remove: (server: McpServerRow) => Promise<void>;
  refresh: () => Promise<void>;
};

/** Clean per-server detail sheet focused on server settings, OAuth, credentials and testing. */
export function McpServerDetail({
  entry,
  status,
  cwd,
  globalOnly,
  remote,
  machineName,
  hub,
  actions,
  stale = false,
  repairCredentials = false,
  onClose,
}: {
  entry: McpCatalogEntry;
  status: McpEntryStatus;
  cwd: string;
  globalOnly: boolean;
  remote?: RemoteMcpConfigTarget;
  machineName?: string;
  hub: McpHub;
  actions: McpRowActions;
  stale?: boolean;
  repairCredentials?: boolean;
  onClose: () => void;
}) {
  const hubEntry = entry.hub;
  const imported = hubEntry?.imported;
  const managed = hubEntry?.managed ?? imported;
  const sharing = hubEntry?.sharing;
  const providerConnection =
    hubEntry?.kind === "http" && !hubEntry.directEligible && managed?.enabled !== false;
  const policy = hub.loading?.policy;
  const transport = hubEntry?.kind ?? entry.configs[0]?.transport ?? "";
  const hubLocked =
    stale ||
    hub.saving ||
    !!hub.busy ||
    !!hub.signingIn ||
    !!hub.loading?.corrupt ||
    managed?.enabled === false;
  const configLocked = stale || actions.locked;
  const staleReason = stale ? t("This server is no longer listed.") : undefined;
  const configLockedReason =
    staleReason ??
    (actions.locked ? t("Wait for the current MCP operation to finish.") : undefined);
  const hubLockedReason =
    staleReason ??
    (hub.loading?.corrupt
      ? t("ByWire settings could not be read.")
      : managed?.enabled === false
        ? t("Enable this server first.")
        : hub.saving || hub.busy || hub.signingIn
          ? t("Wait for the current MCP operation to finish.")
          : undefined);
  const translate = useT();
  const [fileError, setFileError] = useState("");
  const [importNotice, setImportNotice] = useState("");
  const [credentialsOpen, setCredentialsOpen] = useState<"replace" | "merge" | false>(
    repairCredentials && !stale && (!globalOnly || managed?.scope === "user") ? "merge" : false,
  );
  const [callbackUrl, setCallbackUrl] = useState("");
  const [completingCallback, setCompletingCallback] = useState(false);
  const [managedEditor, setManagedEditor] = useState<
    ManagedMcpIdentity & { config: ManagedMcpConfig }
  >();
  const [managedBusy, setManagedBusy] = useState<ManagedAction | "">("");
  const changingManaged = useRef(false);
  const manageServer = hub.manageServer;
  const credentialRequest = hub.projectCredentials;
  const lastCheck = hubEntry && hub.checks?.get(hubEntry.name);
  const credentialConfigured = hubEntry?.projectCredentialsConfigured === true;
  const hasHubOAuth =
    hubEntry?.oauth === "signed-in" || hubEntry?.oauth === "expired" || hubEntry?.oauth === "error";
  const showHubSignIn =
    hubEntry?.kind === "http" &&
    !hubEntry.gatewayClient &&
    (hasHubOAuth || (!credentialConfigured && !hubEntry.credentialsConfigured));
  // The sign-in row already says it: its button for a first sign-in, its badge for an expired one.
  const repeatsSignIn =
    showHubSignIn &&
    (status === "sign-in" || (status === "expired" && hubEntry?.oauth === "expired"));
  const profileName = !stale && hubEntry?.oauth === "signed-in" ? hubEntry.name : undefined;
  const profileScope = JSON.stringify([
    remote?.machineId,
    remote?.environmentId,
    remote?.projectId,
    !globalOnly && cwd,
    profileName,
    hubEntry?.oauthInherited,
  ]);
  const [profile, setProfile] = useState<{ scope: string; label?: string }>();
  const resolvedProfile =
    hubEntry?.profile ?? (profile?.scope === profileScope ? profile.label : undefined);
  const profileSettled =
    Boolean(hubEntry?.profile) || (profileName !== undefined && profile?.scope === profileScope);
  const oauthDescription = [
    profileName && profileSettled
      ? (resolvedProfile ?? t("Account information unavailable"))
      : undefined,
    hubEntry?.oauthClient?.clientId
      ? t("Manual OAuth client ({p0})", { p0: hubEntry.oauthClient.clientId })
      : undefined,
    hubEntry?.oauth === "signed-in" && !globalOnly
      ? hubEntry.oauthInherited
        ? t("Uses global sign-in")
        : t("Project account")
      : undefined,
  ]
    .filter(Boolean)
    .join(", ");
  const readProfile = useEffectEvent((name: string) => hub.accountProfile?.(name));
  // Reason: fetch the selected OAuth account only while its details are open and not already known.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads the visible account and discards replies after scope changes
  useEffect(() => {
    if (!profileName || hubEntry?.profile) {
      setProfile(undefined);
      return;
    }
    let active = true;
    const settle = (label?: string) => {
      if (active) setProfile({ scope: profileScope, label });
    };
    void Promise.resolve(readProfile(profileName)).then(settle, () => settle());
    return () => {
      active = false;
    };
  }, [profileName, profileScope, hubEntry?.profile]);
  const leave = useLeaveGuard();

  async function submitCallbackUrl() {
    if (!hubEntry || !hub.completeCallbackUrl || !callbackUrl.trim() || completingCallback) return;
    setCompletingCallback(true);
    setFileError("");
    try {
      const result = await hub.completeCallbackUrl(hubEntry.name, callbackUrl.trim());
      if (result === "success") setCallbackUrl("");
      else if (result === "failure") setFileError(t("Sign-in failed"));
    } catch (cause) {
      setFileError(errorText(cause));
    } finally {
      setCompletingCallback(false);
    }
  }

  async function changeManaged(
    action: ManagedAction,
    choice: McpSharing | null = null,
    readTools: string[] = [],
  ) {
    if (changingManaged.current) return;
    if (action === "import") {
      if (!hubEntry || !hub.importServer) return;
      changingManaged.current = true;
      setManagedBusy("import");
      setFileError("");
      setImportNotice("");
      try {
        const result = await hub.importServer(globalOnly ? "user" : "project", hubEntry.name);
        const notice = formatMcpImportNotice(mcpEntryLabel(entry), result, translate);
        if (notice) setImportNotice(notice);
        if (result.needsCredentials) {
          if (credentialRequest) setCredentialsOpen("merge");
        } else if (result.needsSignIn) {
          void hub.signIn(result.hubName);
        }
      } catch (cause) {
        setFileError(errorText(cause));
      } finally {
        changingManaged.current = false;
        setManagedBusy("");
      }
      return;
    }
    if (!managed || !manageServer) return;
    changingManaged.current = true;
    setManagedBusy(action);
    setFileError("");
    const target = { name: managed.name, revision: managed.revision };
    try {
      if (action === "toggle") {
        await manageServer(managed.scope, {
          action: "setEnabled",
          ...target,
          enabled: !managed.enabled,
        });
      } else if (action === "sharing") {
        await manageServer(managed.scope, { action: "setSharing", ...target, sharing: choice });
      } else if (action === "read-tools") {
        await manageServer(managed.scope, { action: "setReadTools", ...target, readTools });
      } else if (action === "reimport") {
        await manageServer(managed.scope, { action: "reimport", ...target });
      } else if (action === "edit") {
        const result = await manageServer(managed.scope, { action: "get", name: managed.name });
        if ("config" in result) setManagedEditor({ ...managed, ...result });
      } else if (
        await confirmInApp({
          title: t("Remove MCP server?"),
          message: t(
            "“{p0}” is removed from the {p1} scope. Conversations that use it lose its tools; you can add it again later.",
            { p0: imported ? mcpEntryLabel(entry) : managed.name, p1: scopeLabel(managed.scope) },
          ),
          confirmLabel: t("Remove server"),
          tone: "danger",
        })
      ) {
        await manageServer(managed.scope, { action: "remove", ...target });
        onClose();
      }
    } catch (cause) {
      setFileError(errorText(cause));
    } finally {
      changingManaged.current = false;
      setManagedBusy("");
    }
  }

  // Only fall back to legacy per-provider file cards when the Host Hub does not know this server.
  const showLegacyProviderCards = !hubEntry && entry.configs.length > 0;
  const repeatsOff =
    status === "off" &&
    (showLegacyProviderCards || (managed && manageServer && !hubEntry?.gatewayClient));

  return (
    <>
      <Sheet
        side="end"
        size="md"
        title={mcpEntryLabel(entry)}
        description={[
          remote ? machineName : undefined,
          globalOnly ? t("Global") : projectName(cwd),
          transport.toUpperCase(),
          stale
            ? t("Unavailable")
            : repeatsSignIn || repeatsOff || status === "configured"
              ? undefined
              : statusLabel(status),
        ]
          .filter(Boolean)
          .join(", ")}
        onClose={() => {
          if (!changingManaged.current) leave.guard(onClose);
        }}
      >
        <div className="grid gap-3">
          {hub.error ? (
            <InlineError
              details={hub.error}
              secondaryAction={{ label: t("Dismiss"), onClick: hub.dismissError }}
            />
          ) : null}
          {fileError ? (
            <InlineError
              details={fileError}
              secondaryAction={{ label: t("Dismiss"), onClick: () => setFileError("") }}
            />
          ) : null}
          {importNotice ? <InlineMessage tone="warning">{importNotice}</InlineMessage> : null}
          {hubEntry ? <MemoryStopNotice name={hubEntry.name} loading={hub.loading} /> : null}
          {hubEntry && !hubEntry.gatewayClient && hub.checkConnection ? (
            <McpConnectionCheck
              key={JSON.stringify([
                profileScope,
                hubEntry.name,
                managed?.revision,
                credentialConfigured,
              ])}
              check={() => hub.checkConnection!(hubEntry.name)}
              previous={hub.checks?.get(hubEntry.name)}
              disabled={hubLocked}
              disabledReason={hubLockedReason}
            />
          ) : null}
          {hubEntry && !hubEntry.gatewayClient ? (
            <Group title={t("Settings")}>
              {managed && manageServer ? (
                <Row label={t("Enabled")}>
                  <Toggle
                    label={t("Enable {p0} in {p1}", {
                      p0: imported ? mcpEntryLabel(entry) : managed.name,
                      p1: scopeLabel(managed.scope),
                    })}
                    on={managed.enabled}
                    disabled={configLocked || !!managedBusy}
                    onChange={() => void changeManaged("toggle")}
                  />
                </Row>
              ) : null}
              {hubEntry.connectionScope ? (
                <Row label={t("Scope")}>
                  <MetaLine
                    items={[
                      scopeLabel(hubEntry.connectionScope),
                      hubEntry.overridesGlobal ? t("Overrides global connection") : undefined,
                    ]}
                  />
                </Row>
              ) : null}
              {showHubSignIn ? (
                <Row
                  label={t("Sign in")}
                  info={t("bycoda keeps this login so every session can use the server.")}
                  descriptionVisible
                  description={oauthDescription}
                >
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {hubEntry.oauth === "expired" || hubEntry.oauth === "error" ? (
                      // ui-drift-ignore: row-text-badge -- distinguishes expired credentials from a failed sign-in beside their recovery actions
                      <Badge size="sm" tone={hubEntry.oauth === "expired" ? "warning" : "danger"}>
                        {hubEntry.oauth === "expired" ? t("Expired") : t("Sign-in failed")}
                      </Badge>
                    ) : null}
                    {hubEntry.oauth === "signed-in" ||
                    hubEntry.oauth === "expired" ||
                    hubEntry.oauth === "error" ? (
                      <Button
                        size="sm"
                        variant={hubEntry.oauthInherited ? "ghost" : "secondary"}
                        disabled={hubLocked}
                        disabledReason={hubLockedReason}
                        onClick={() => void hub.signOut(hubEntry.name)}
                      >
                        {hubEntry.oauthInherited ? t("Sign out for this project") : t("Sign out")}
                      </Button>
                    ) : null}
                    {hubEntry.oauth !== "signed-in" ||
                    hubEntry.oauthInherited ||
                    status === "expired" ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={hub.busy === hubEntry.name || hub.waiting === hubEntry.name}
                        disabled={hubLocked || hub.waiting === hubEntry.name}
                        disabledReason={
                          hubLockedReason ??
                          (hub.waiting === hubEntry.name
                            ? t("Finish signing in in your browser…")
                            : undefined)
                        }
                        onClick={() => void hub.signIn(hubEntry.name)}
                      >
                        {status === "expired"
                          ? t("Reconnect")
                          : hubEntry.oauthInherited
                            ? t("Use a different account")
                            : t("Sign in")}
                      </Button>
                    ) : null}
                    {hub.signingIn === hubEntry.name && hub.cancelSignIn ? (
                      <Button size="sm" variant="ghost" onClick={hub.cancelSignIn}>
                        {t("Cancel")}
                      </Button>
                    ) : null}
                  </div>
                </Row>
              ) : null}
              {showHubSignIn && hub.waiting === hubEntry.name && hub.completeCallbackUrl ? (
                <Row label={t("Manual callback")} stacked>
                  <Disclosure summary={t("Paste callback URL")}>
                    <div className="grid gap-2 pt-2">
                      <TextField
                        label={t("Callback URL")}
                        value={callbackUrl}
                        disabled={completingCallback}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="http://127.0.0.1:.../callback?code=..."
                        onChange={(event) => setCallbackUrl(event.target.value)}
                      />
                      <div className="flex justify-end">
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={completingCallback}
                          disabled={!callbackUrl.trim() || completingCallback}
                          disabledReason={
                            completingCallback
                              ? t("Wait for the current operation to finish")
                              : t("Paste callback URL")
                          }
                          onClick={() => void submitCallbackUrl()}
                        >
                          {t("Complete sign-in")}
                        </Button>
                      </div>
                    </div>
                  </Disclosure>
                </Row>
              ) : null}
              {credentialRequest && (!globalOnly || managed?.scope === "user") ? (
                <Row
                  label={globalOnly ? t("Credentials") : t("Project credentials")}
                  description={
                    globalOnly
                      ? undefined
                      : credentialConfigured
                        ? t("Saved on this project’s Host.")
                        : t("Use a token or environment variables for this project.")
                  }
                >
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={configLocked || managed?.enabled === false}
                    disabledReason={
                      staleReason ??
                      (managed?.enabled === false ? t("Enable this server first.") : undefined)
                    }
                    onClick={() => setCredentialsOpen("replace")}
                  >
                    {credentialConfigured ? t("Manage credentials") : t("Set credentials")}
                  </Button>
                </Row>
              ) : null}
              {providerConnection ? (
                <Row
                  label={t("Start with every session")}
                  info={t(
                    "bycoda has no sign-in or credentials for this server, so each provider connects with its own. Sign in here to use it from every provider.",
                  )}
                >
                  {t("Provider connection")}
                </Row>
              ) : policy ? (
                <Row
                  label={t("Start with every session")}
                  info={t("Off: the server starts the first time a session uses it.")}
                  disabled={policy.mode === "always" || !hubEntry.directEligible || hubLocked}
                  disabledReason={
                    policy.mode === "always"
                      ? t("Every server already starts with each session.")
                      : hubLockedReason
                  }
                >
                  <Toggle
                    label={t("Start {p0} with every session", { p0: entry.name })}
                    on={policy.mode === "always" || hubEntry.direct}
                    disabled={policy.mode === "always" || !hubEntry.directEligible || hubLocked}
                    onChange={(on) => void hub.setDirect(hubEntry.name, on)}
                  />
                </Row>
              ) : null}
              {sharing && managed && manageServer ? (
                <Row
                  label={t("Server process")}
                  description={sharingDescription(sharing.effective)}
                  descriptionVisible
                  info={t(
                    "A shared process uses less memory and CPU. Share a server only when it keeps nothing between sessions.",
                  )}
                  controlWidth="aligned"
                  disabled={hubLocked || !!managedBusy}
                  disabledReason={hubLockedReason}
                  modified={sharing.choice !== null}
                  onReset={() => void changeManaged("sharing")}
                >
                  <Select
                    hideLabel
                    label={t("Server process")}
                    value={sharing.choice ?? "automatic"}
                    disabled={hubLocked || !!managedBusy}
                    onValueChange={(value) =>
                      void changeManaged(
                        "sharing",
                        value === "automatic" ? null : (value as McpSharing),
                      )
                    }
                    options={[
                      { value: "automatic", label: t("Automatic") },
                      { value: "shared", label: t("One for all projects") },
                      { value: "project", label: t("One per project") },
                      { value: "session", label: t("One per session") },
                    ]}
                  />
                </Row>
              ) : null}
              {hubEntry.readTools && managed && manageServer ? (
                <McpReadTools
                  undeclared={
                    lastCheck && !("failed" in lastCheck) ? lastCheck.undeclaredTools : undefined
                  }
                  chosen={hubEntry.readTools}
                  disabled={hubLocked || !!managedBusy}
                  disabledReason={hubLockedReason}
                  onSave={(tools) => changeManaged("read-tools", null, tools)}
                />
              ) : null}
              {imported?.source && manageServer ? (
                <Row
                  label={imported.source === "changed" ? t("Source changed") : t("Source removed")}
                  description={
                    imported.source === "changed"
                      ? t(
                          "A provider file now declares different settings. bycoda keeps the saved ones until you update.",
                        )
                      : t(
                          "No provider file declares this server any more. bycoda keeps the saved connection until you remove it.",
                        )
                  }
                  descriptionVisible
                >
                  <Button
                    size="sm"
                    variant="secondary"
                    tone={imported.source === "removed" ? "danger" : undefined}
                    loading={
                      managedBusy === (imported.source === "changed" ? "reimport" : "remove")
                    }
                    disabled={configLocked || !!managedBusy}
                    disabledReason={
                      configLockedReason ?? t("Wait for the current operation to finish")
                    }
                    onClick={() =>
                      void changeManaged(imported.source === "changed" ? "reimport" : "remove")
                    }
                  >
                    {imported.source === "changed" ? t("Update from source") : t("Remove")}
                  </Button>
                </Row>
              ) : null}
              {managed && !imported && manageServer ? (
                <Row label={t("Configuration")}>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={managedBusy === "edit"}
                      disabled={configLocked || !!managedBusy}
                      disabledReason={
                        configLockedReason ?? t("Wait for the current operation to finish")
                      }
                      onClick={() => void changeManaged("edit")}
                    >
                      {t("Edit")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      tone="danger"
                      loading={managedBusy === "remove"}
                      disabled={configLocked || !!managedBusy}
                      disabledReason={
                        configLockedReason ?? t("Wait for the current operation to finish")
                      }
                      onClick={() => void changeManaged("remove")}
                    >
                      {t("Remove")}
                    </Button>
                  </div>
                </Row>
              ) : !hubEntry.managed && hub.importServer ? (
                <Row
                  label={t("Configuration")}
                  description={t("Add to bycoda to edit its URL, command, or OAuth client here.")}
                  descriptionVisible
                >
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={managedBusy === "import"}
                    disabled={configLocked || !!managedBusy}
                    disabledReason={
                      configLockedReason ?? t("Wait for the current operation to finish")
                    }
                    onClick={() => void changeManaged("import")}
                  >
                    {t("Add to bycoda")}
                  </Button>
                </Row>
              ) : null}
            </Group>
          ) : null}
          {showLegacyProviderCards
            ? entry.configs.map((server) => {
                const key = `${server.provider}:${server.scope}:${server.configPath}:${server.name}`;
                const blocked = actions.toggleBlockedReason(server);
                return (
                  <Group
                    key={key}
                    title={
                      <span className="inline-flex items-center gap-2">
                        <ProviderIcon provider={server.provider} />
                        <MetaLine
                          items={[MCP_PROVIDER_LABELS[server.provider], scopeLabel(server.scope)]}
                        />
                      </span>
                    }
                  >
                    <Row label={t("Enabled")} disabled={!!blocked} disabledReason={blocked}>
                      <Toggle
                        label={t("Enable {p0} in {p1}", {
                          p0: server.name,
                          p1: `${MCP_PROVIDER_LABELS[server.provider]}, ${scopeLabel(server.scope)}`,
                        })}
                        on={server.enabled !== false}
                        disabled={configLocked || !actions.canToggle(server)}
                        onChange={() => void actions.setEnabled(server)}
                      />
                    </Row>
                    {server.configPath ? (
                      <Row label={t("File")}>
                        <span className="flex min-w-0 items-center gap-1">
                          <MiddleTruncate size="secondary" tone="secondary">
                            {server.configPath}
                          </MiddleTruncate>
                          {!remote ? (
                            <Button
                              variant="ghost"
                              iconOnly
                              size="sm"
                              label={t("Show in folder")}
                              onClick={() =>
                                void revealPath(server.configPath).catch((cause) =>
                                  setFileError(errorText(cause)),
                                )
                              }
                            >
                              <FolderOpen className="icon-sm" strokeWidth={1.5} />
                            </Button>
                          ) : null}
                          <CopyButton
                            iconOnly
                            size="sm"
                            label={t("Copy config path")}
                            text={server.configPath}
                            resetKeys={[server.configPath]}
                            onCopyError={(cause) => setFileError(errorText(cause))}
                          />
                        </span>
                      </Row>
                    ) : null}
                    {server.configPath ? (
                      <Row label={t("Configuration")} stacked>
                        <McpServerConfigEditor
                          server={server}
                          cwd={cwd}
                          globalOnly={globalOnly}
                          remote={remote}
                          disabled={configLocked}
                          onSaved={actions.refresh}
                        />
                      </Row>
                    ) : null}
                    {!remote && canSignInMcp(server) ? (
                      <Row
                        label={t("{p0} sign-in", { p0: MCP_PROVIDER_LABELS[server.provider] })}
                        info={t("Signs in through the provider's own CLI, for use outside bycoda.")}
                        descriptionVisible
                        description={
                          server.auth === "signed_in"
                            ? t("Account information unavailable")
                            : undefined
                        }
                      >
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={actions.busyKey === `${key}:login`}
                          disabled={configLocked}
                          disabledReason={configLockedReason}
                          onClick={() => void actions.providerSignIn(server)}
                        >
                          {server.auth === "signed_in" ? t("Sign in again") : t("Sign in")}
                        </Button>
                      </Row>
                    ) : null}
                    {server.provider === "claude" && (!remote || !!server.configPath) ? (
                      <Row label={t("Remove from {p0}", { p0: scopeLabel(server.scope) })}>
                        <Button
                          size="sm"
                          variant="secondary"
                          tone="danger"
                          loading={actions.busyKey === `${key}:remove`}
                          disabled={configLocked}
                          disabledReason={configLockedReason}
                          onClick={() => leave.guard(() => void actions.remove(server))}
                        >
                          {t("Remove")}
                        </Button>
                      </Row>
                    ) : null}
                  </Group>
                );
              })
            : null}
          {!managed && !showLegacyProviderCards && hubEntry && !hub.importServer ? (
            <DescriptionList size="sm">
              <DescriptionItem term={t("Configuration")}>
                {t("Managed by {p0}. Edit it there.", {
                  p0: hubEntry.sources.map(sourceLabel).join(", "),
                })}
              </DescriptionItem>
            </DescriptionList>
          ) : null}
        </div>
      </Sheet>
      {managedEditor && manageServer ? (
        <AddServerModal
          cwd={cwd}
          globalOnly={globalOnly}
          machineName={machineName}
          initialProvider="claude"
          manageServer={manageServer}
          editing={managedEditor}
          onClose={() => setManagedEditor(undefined)}
          onAdded={async () => {}}
        />
      ) : null}
      {credentialsOpen && hubEntry && credentialRequest ? (
        <McpProjectCredentials
          name={hubEntry.name}
          displayName={mcpEntryLabel(entry)}
          machineName={machineName ?? t("This computer")}
          projectName={globalOnly ? undefined : projectName(cwd)}
          kind={hubEntry.kind}
          configured={credentialConfigured}
          merge={credentialsOpen === "merge"}
          jiraToken={
            !!lastCheck && "failed" in lastCheck && lastCheck.credentialName === "JIRA_API_TOKEN"
          }
          request={credentialRequest}
          onClose={() => setCredentialsOpen(false)}
        />
      ) : null}
      {leave.dialog}
    </>
  );
}
