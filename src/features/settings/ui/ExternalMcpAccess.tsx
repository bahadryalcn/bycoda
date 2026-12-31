import { MetaLine } from "../../../shared/ui/MetaLine";
import { ActionHost } from "../../../shared/ui/ActionHost";
import { Text } from "../../../shared/ui/Text";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Group, Row, Select, SettingsFeedback } from "../../../shared/ui/settings";
import { NumberField } from "../../../shared/ui/NumberField";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { t, useFormat, useLocale, useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Code } from "../../../shared/ui/Code";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ConfirmMorph } from "../../../shared/ui/ConfirmMorph";
import { TextField } from "../../../shared/ui/TextField";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Popover } from "../../../shared/ui/Popover";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { CircleHelp, RefreshCw } from "../../../shared/ui/icons";
import { remoteRequest } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { HostProject, RemoteMachine } from "../../connections";
import { CopyButton } from "../../../shared/ui/CopyButton";
import styles from "./ExternalMcpAccess.module.css";
import "./SettingsCollection.css";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import {
  mcpGroupLabel,
  readRemoteMcpStatus,
  type OAuthClientGrant,
  type RemoteMcpStatus,
} from "../model/externalMcp";
import { ExternalMcpConsents } from "./ExternalMcpConsents";
import { ExternalMcpRemoteAccess } from "./ExternalMcpRemoteAccess";

const groups = ["conversation", "runtime-logs", "social", "hub"] as const;
type GroupId = (typeof groups)[number];
type Scopes = Partial<Record<GroupId, ("read" | "write")[]>>;
type Grant = {
  id: string;
  /** Empty for an OAuth client that registered without a name. */
  name: string;
  projectId: string;
  scopes: Scopes;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
  /** Set for a client authorized through the Host's OAuth server instead of a token. */
  oauth?: { redirectHost: string };
};

/** OAuth clients share the token list: same project, scope, expiry and revoke handling. */
function oauthRows(clients: OAuthClientGrant[] | undefined): Grant[] {
  return (clients ?? []).map((client) => ({
    id: client.id,
    name: client.clientName ?? "",
    projectId: client.projectId,
    scopes: client.scopes as Scopes,
    createdAt: client.createdAt,
    expiresAt: client.expiresAt,
    ...(client.revokedAt !== undefined ? { revokedAt: client.revokedAt } : {}),
    oauth: { redirectHost: client.redirectHost },
  }));
}

// Examples contain only an environment variable reference, never a minted secret.
function grantStatus(grant: { revokedAt?: number; expiresAt: number }, now = Date.now()) {
  if (grant.revokedAt !== undefined) return "revoked";
  return grant.expiresAt <= now ? "expired" : "active";
}

export function externalMcpExamples(endpoint: string) {
  return {
    claude: JSON.stringify(
      {
        mcpServers: {
          bycoda: {
            type: "http",
            url: endpoint,
            headers: { Authorization: "Bearer ${BYCODA_MCP_TOKEN}" },
          },
        },
      },
      null,
      2,
    ),
    codex: `[mcp_servers.bycoda]\nurl = "${endpoint}"\nbearer_token_env_var = "BYCODA_MCP_TOKEN"`,
  };
}

type RefreshResult =
  | { status: "ok"; machineId: string; endpoint: string; tokens: Grant[] }
  | { status: "stale" }
  | { status: "failed" };

type UncertainCreate =
  | {
      status: "needs-refresh" | "refresh-failed";
      beforeIds: ReadonlySet<string>;
      submittedMachineId: string;
      submittedEndpoint: string;
      submittedName: string;
      submittedProjectId: string;
    }
  | {
      status: "reconciled";
      submittedName: string;
      submittedProjectId: string;
      matched: Grant[];
    };

function CreateToken({
  machine,
  projects,
  tokens,
  cwd,
  hubScope,
  onClose,
  onRefresh,
}: {
  machine: RemoteMachine;
  projects: HostProject[];
  tokens: Grant[];
  cwd: string;
  hubScope: boolean;
  onClose: () => void;
  onRefresh: () => Promise<RefreshResult>;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState(
    projects.find((p) => p.cwd === cwd)?.id ?? projects[0]?.id ?? "",
  );
  const [days, setDays] = useState("30");
  const [modes, setModes] = useState<Record<GroupId, string>>({
    conversation: "read",
    "runtime-logs": "",
    social: "",
    hub: "",
  });
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [errorTitle, setErrorTitle] = useState("");
  const [uncertain, setUncertain] = useState<UncertainCreate | null>(null);
  const formId = useId();
  const pending = useRef(false);
  const reconciling = useRef(false);
  const alive = useRef(true);
  const nameField = useRef<HTMLInputElement>(null);
  const tokenField = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Moves DOM focus to the revealed token or name field when creation state changes.
  useEffect(() => {
    (secret ? tokenField : nameField).current?.focus();
  }, [secret]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tracks dialog mount lifetime to cancel post-unmount state updates.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const needsRefresh =
    uncertain?.status === "needs-refresh" || uncertain?.status === "refresh-failed";
  const duplicateMatch =
    uncertain?.status === "reconciled" &&
    uncertain.matched.length > 0 &&
    name.trim() === uncertain.submittedName &&
    projectId === uncertain.submittedProjectId;
  const submitBlocked = needsRefresh || duplicateMatch || refreshing;

  async function reconcile() {
    if (!uncertain || uncertain.status === "reconciled" || reconciling.current || pending.current)
      return;
    reconciling.current = true;
    setRefreshing(true);
    const snapshot = uncertain;
    try {
      const result = await onRefresh();
      if (!alive.current) return;
      if (
        result.status !== "ok" ||
        result.machineId !== snapshot.submittedMachineId ||
        result.endpoint !== snapshot.submittedEndpoint
      ) {
        setUncertain({ ...snapshot, status: "refresh-failed" });
        return;
      }
      const matched = result.tokens.filter(
        (grant) =>
          !grant.oauth &&
          !snapshot.beforeIds.has(grant.id) &&
          grant.name === snapshot.submittedName &&
          grant.projectId === snapshot.submittedProjectId,
      );
      setUncertain({
        status: "reconciled",
        submittedName: snapshot.submittedName,
        submittedProjectId: snapshot.submittedProjectId,
        matched,
      });
    } finally {
      reconciling.current = false;
      if (alive.current) setRefreshing(false);
    }
  }

  function closeDialog() {
    if (pending.current || reconciling.current) return;
    if (needsRefresh) void onRefresh();
    setSecret(null);
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || reconciling.current || secret || submitBlocked) return;
    const duration = Number(days);
    const trimmedName = name.trim();
    if (
      !trimmedName ||
      !projects.some((p) => p.id === projectId) ||
      !Number.isInteger(duration) ||
      duration < 1 ||
      duration > 366 ||
      !groups.some((g) => modes[g])
    ) {
      setErrorTitle(t("Choose a project, at least one scope, and a duration from 1 to 366 days."));
      return;
    }
    const beforeIds = new Set(tokens.map((grant) => grant.id));
    const submittedMachineId = machine.id;
    const submittedEndpoint = machine.endpoint;
    pending.current = true;
    setBusy(true);
    setErrorTitle("");
    setUncertain(null);
    const scopes: Scopes = {};
    for (const group of groups)
      if (modes[group]) scopes[group] = modes[group].split(",") as ("read" | "write")[];
    try {
      const result = await remoteRequest<Grant & { token: string }>(
        submittedMachineId,
        "mcp.tokens.create",
        {
          name: trimmedName,
          projectId,
          scopes,
          expiresAt: Date.now() + duration * 86400_000,
        },
      );
      if (!alive.current) return;
      setSecret(result.token);
      void onRefresh();
    } catch {
      // Never render an RPC error payload: it could contain credential material.
      if (alive.current) {
        setUncertain({
          status: "needs-refresh",
          beforeIds,
          submittedMachineId,
          submittedEndpoint,
          submittedName: trimmedName,
          submittedProjectId: projectId,
        });
      }
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <Modal
      title={secret ? t("Token created") : t("Create token")}
      onClose={closeDialog}
      size="sm"
      footer={
        secret ? (
          <ModalActions start={<CopyButton size="sm" text={secret} label={t("Copy token")} />}>
            <Button variant="primary" size="sm" onClick={closeDialog}>
              {t("Done")}
            </Button>
          </ModalActions>
        ) : (
          <ModalActions>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy || refreshing}
              disabledReason={t("Wait for the current operation to finish")}
              onClick={closeDialog}
            >
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="submit"
              form={formId}
              loading={busy}
              disabled={submitBlocked}
              disabledReason={
                duplicateMatch
                  ? t(
                      "Revoke the existing token from the list, or change the details to create another.",
                    )
                  : t("Refresh the token list before trying again.")
              }
            >
              {t("Create token")}
            </Button>
          </ModalActions>
        )
      }
    >
      {secret ? (
        <Text as="div" size="secondary" tone="inherit" leading="inherit">
          <div className={styles.stack}>
            <p>{t("Copy this token now. It will not be shown again.")}</p>
            <TextField
              ref={tokenField}
              label={t("Token")}
              value={secret}
              readOnly
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </Text>
      ) : (
        <Text
          as="form"
          size="secondary"
          tone="inherit"
          leading="inherit"
          id={formId}
          onSubmit={(event) => void submit(event)}
          aria-busy={busy}
        >
          <div className={styles.stack}>
            <TextField
              ref={nameField}
              label={t("Token name")}
              autoFocus
              required
              maxLength={200}
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
            />
            <SearchableSelect
              label={t("Project")}
              value={projectId}
              options={projects.map((p) => ({ value: p.id, label: p.name, keywords: p.cwd }))}
              onChange={setProjectId}
              disabled={busy}
            />
            <FieldGroup legend={t("Tool groups and scopes")} disabled={busy}>
              {groups
                .filter((group) => group !== "hub" || hubScope)
                .map((group) => (
                  <div key={group} className={styles.scope}>
                    <span>{mcpGroupLabel(group)}</span>
                    <Select
                      hideLabel
                      label={mcpGroupLabel(group)}
                      value={modes[group]}
                      disabled={busy}
                      options={[
                        { value: "", label: t("No access") },
                        { value: "read", label: t("Read") },
                        ...(group === "runtime-logs" || group === "hub"
                          ? []
                          : [
                              { value: "write", label: t("Write") },
                              { value: "read,write", label: t("Read and write") },
                            ]),
                      ]}
                      onChange={(value) => setModes((current) => ({ ...current, [group]: value }))}
                    />
                    {group === "runtime-logs" ? (
                      <Text as="p" size="caption" tone="secondary" leading="inherit">
                        {t("Runtime logs are read-only.")}
                      </Text>
                    ) : null}
                  </div>
                ))}
            </FieldGroup>
            <Disclosure summary={t("Advanced")} variant="row">
              <NumberField
                label={t("Duration (days)")}
                min={1}
                max={366}
                step={1}
                required
                value={days}
                disabled={busy}
                onChange={(e) => setDays(e.target.value)}
              />
            </Disclosure>
            {errorTitle && <SettingsFeedback state="error">{errorTitle}</SettingsFeedback>}
            {needsRefresh ? (
              <SettingsFeedback
                state="error"
                action={{
                  label: t("Refresh tokens"),
                  pending: refreshing,
                  onClick: () => void reconcile(),
                }}
              >
                {uncertain.status === "refresh-failed"
                  ? t(
                      "Could not refresh the token list. Try refreshing again before creating another token.",
                    )
                  : t("Token creation failed. Refresh the list before trying again.")}
              </SettingsFeedback>
            ) : null}
            {uncertain?.status === "reconciled" && uncertain.matched.length === 0 ? (
              <InlineMessage tone="info">
                {t(
                  'Token list refreshed. No new token was created for "{p0}". You can try creating it again.',
                  { p0: uncertain.submittedName },
                )}
              </InlineMessage>
            ) : null}
            {uncertain?.status === "reconciled" && uncertain.matched.length > 0 ? (
              <div className={styles.stack}>
                <SettingsFeedback state="warning">
                  {t(
                    'Token list refreshed. "{p0}" was already created on this host, but its secret cannot be shown again. Revoke it separately from the token list, or change the details to create another.',
                    { p0: uncertain.submittedName },
                  )}
                </SettingsFeedback>
                {uncertain.matched.map((grant) => (
                  <MetaLine
                    key={grant.id}
                    items={[
                      grant.name,
                      projects.find((p) => p.id === grant.projectId)?.name ?? grant.projectId,
                      ...Object.entries(grant.scopes).map(
                        ([group, scopeModes]) =>
                          `${mcpGroupLabel(group)}: ${scopeModes
                            .map((mode) => (mode === "read" ? t("Read") : t("Write")))
                            .join(", ")}`,
                      ),
                    ]}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </Text>
      )}
    </Modal>
  );
}

export function ExternalMcpAccess({ cwd }: { cwd: string }) {
  useLocale();
  const format = useFormat();
  const [data, setData] = useState<{
    machine: RemoteMachine;
    projects: HostProject[];
    tokens: Grant[];
    hubScope: boolean;
    /** Undefined when the Host did not report its remote setting. */
    remote: RemoteMcpStatus | undefined;
  }>();
  const [loading, setLoading] = useState(true);
  const [errorTitle, setErrorTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [now, setNow] = useState(Date.now);
  const info = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const epoch = useRef(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Schedules expiration timer and window focus listener to refresh token expiry state.
  useEffect(() => {
    const next = Math.min(
      ...(data?.tokens ?? [])
        .filter((grant) => grant.revokedAt === undefined && grant.expiresAt > now)
        .map((grant) => grant.expiresAt),
    );
    const timer = Number.isFinite(next)
      ? setTimeout(() => setNow(Date.now()), Math.max(16, Math.min(next - Date.now(), 2147483647)))
      : undefined;
    const wake = () => setNow(Date.now());
    window.addEventListener("focus", wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", wake);
    };
  }, [data?.tokens, now]);
  async function refresh(): Promise<RefreshResult> {
    const version = ++epoch.current;
    setLoading(true);
    setErrorTitle("");
    try {
      const machines = await invoke<RemoteMachine[]>("remote_machines");
      const machine = machines?.find(isLocalSyncMachine);
      if (!machine) throw new Error("Local host unavailable");
      const [projects, result, remote] = await Promise.all([
        remoteRequest<HostProject[]>(machine.id, "projects.list"),
        remoteRequest<{ tokens: Grant[]; hubScope?: boolean; oauthClients?: OAuthClientGrant[] }>(
          machine.id,
          "mcp.tokens.list",
        ),
        // The remote row reports its own failure; the token list stays usable without it.
        remoteRequest<unknown>(machine.id, "mcp.remote.status").then(
          readRemoteMcpStatus,
          () => undefined,
        ),
      ]);
      if (version !== epoch.current) return { status: "stale" };
      const tokens = [...oauthRows(result.oauthClients), ...result.tokens];
      setData({
        machine,
        projects,
        tokens,
        hubScope: result.hubScope === true,
        remote,
      });
      setNow(Date.now());
      return { status: "ok", machineId: machine.id, endpoint: machine.endpoint, tokens };
    } catch {
      if (version !== epoch.current) return { status: "stale" };
      setErrorTitle(
        t(
          "External MCP access unavailable. Check the local host connection and version, then refresh.",
        ),
      );
      return { status: "failed" };
    } finally {
      if (version === epoch.current) setLoading(false);
    }
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads Host projects and MCP token grants on mount and invalidates stale reads on unmount.
  useEffect(() => {
    void refresh();
    return () => {
      epoch.current++;
    };
  }, []);
  async function revoke(grant: Grant) {
    if (!data || pending.current)
      throw new Error("Token revocation is unavailable while another request is pending.");
    pending.current = true;
    setRevoking(grant.id);
    setErrorTitle("");
    try {
      const result = await remoteRequest<{ revoked: boolean }>(
        data.machine.id,
        "mcp.tokens.revoke",
        { id: grant.id },
      );
      if (!result.revoked) throw new Error("Not revoked");
      setData(
        (current) =>
          current && {
            ...current,
            tokens: current.tokens.map((token) =>
              token.id === grant.id ? { ...token, revokedAt: Date.now() } : token,
            ),
          },
      );
    } catch (cause) {
      setErrorTitle(t("Token revocation failed. Refresh and try again."));
      throw cause;
    } finally {
      pending.current = false;
      setRevoking(null);
    }
  }
  const endpoint = data
    ? `http://127.0.0.1:${new URL(data.machine.endpoint).port || "80"}/mcp`
    : "http://127.0.0.1:<port>/mcp";
  const examples = externalMcpExamples(endpoint);
  const shownTokens = (data?.tokens ?? []).filter(
    (grant) =>
      (filter === "all" || grantStatus(grant, now) === filter) &&
      `${grant.name} ${data?.projects.find((project) => project.id === grant.projectId)?.name ?? grant.projectId} ${Object.keys(grant.scopes).join(" ")}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <Group
      id="external-mcp-access"
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          {t("External MCP access")}
          <Badge size="xs">{t("This computer")}</Badge>
        </span>
      }
      action={
        <div className={styles.actions}>
          <Button
            ref={info}
            variant="ghost"
            size="sm"
            iconOnly
            label={t("MCP connection examples")}
            aria-expanded={help}
            aria-haspopup="dialog"
            onClick={() => setHelp(!help)}
          >
            <CircleHelp className="icon-sm" strokeWidth={1.5} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Refresh tokens")}
            loading={loading && Boolean(data) && !errorTitle}
            disabled={revoking !== null || loading}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={() => void refresh()}
          >
            <RefreshCw className="icon-sm" strokeWidth={1.5} />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!data?.projects.length || loading || !!errorTitle || revoking !== null}
            disabledReason={
              !data?.projects.length && !loading && !errorTitle
                ? t("Open a project to create a token.")
                : errorTitle && !loading
                  ? t("Refresh the token list before trying again.")
                  : t("Wait for the current operation to finish")
            }
            onClick={() => setCreating(true)}
          >
            {t("Create token")}
          </Button>
        </div>
      }
    >
      {errorTitle && (
        <SettingsFeedback
          state="error"
          action={{ label: t("Retry"), pending: loading, onClick: () => void refresh() }}
        >
          {errorTitle}
        </SettingsFeedback>
      )}
      {loading && !data && (
        <div className="px-3.5 py-2.5">
          <SkeletonList
            rows={3}
            lines={2}
            trailing="control"
            density="comfortable"
            seed={4}
            label={t("Loading tokens…")}
          />
        </div>
      )}
      {data ? (
        <Row label={t("Address")} info={t("This address connects to bycoda on this computer.")}>
          <div className={styles.actions}>
            <Code size="caption" className="min-w-0 break-all">
              {endpoint}
            </Code>
            <CopyButton iconOnly size="sm" text={endpoint} label={t("Copy address")} />
          </div>
        </Row>
      ) : null}
      {data ? (
        <ExternalMcpRemoteAccess
          machine={data.machine}
          status={data.remote}
          onChange={(remote) => setData((current) => current && { ...current, remote })}
        />
      ) : null}
      {data ? (
        <ExternalMcpConsents
          machine={data.machine}
          projects={data.projects}
          cwd={cwd}
          onDecided={() => void refresh()}
        />
      ) : null}
      {(data?.tokens.length ?? 0) > 5 || query || filter !== "all" ? (
        <div className={styles.toolbar}>
          <div className={styles.search}>
            <SearchInput
              appearance="field"
              aria-label={t("Search tokens")}
              placeholder={t("Search tokens")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className={styles.toolbarSlot}>
            <Select
              hideLabel
              label={t("Status")}
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: t("All") },
                { value: "active", label: t("Active") },
                { value: "expired", label: t("Expired") },
                { value: "revoked", label: t("Revoked") },
              ]}
            />
            {data && (query.trim() || filter !== "all") ? (
              <InlineMessage
                tone="neutral"
                icon={null}
                live="polite"
                className={`${styles.count} tabular-nums`}
              >
                {t("{p0} of {p1} tokens", { p0: shownTokens.length, p1: data.tokens.length })}
              </InlineMessage>
            ) : null}
          </div>
        </div>
      ) : null}
      {!loading && !errorTitle && data && !data.projects.length && (
        <EmptyState
          size="inline"
          inset="row"
          description={t("Register a project on the local host before creating a token.")}
        />
      )}
      {!loading && !errorTitle && data && data.projects.length > 0 && !data.tokens.length && (
        <EmptyState
          size="inline"
          inset="row"
          description={t("No external tokens. Create a token to connect a client.")}
        />
      )}
      {!loading && !!data?.tokens.length && shownTokens.length === 0 ? (
        <EmptyState
          size="inline"
          inset="row"
          kind="filtered"
          description={t("No tokens match your filters.")}
          onReset={() => {
            setQuery("");
            setFilter("all");
          }}
        />
      ) : null}
      <ScrollArea axis="both" gutter="stable" className="grid max-h-80 empty:hidden">
        {shownTokens.map((grant) => {
          const status = grantStatus(grant, now);
          return (
            <ActionHost
              key={grant.id}
              variant="settings"
              separator
              className={`settings-collection-row ${styles.row}`}
            >
              <div className={styles.identity}>
                <div className={styles.titleLine}>
                  <Text as="span" size="secondary" weight="medium" tone="primary" truncate>
                    {grant.name || t("Unnamed MCP client")}
                  </Text>
                  {status !== "active" ? (
                    <Badge size="sm" tone={status === "revoked" ? "danger" : "warning"}>
                      {status === "revoked" ? t("Revoked") : t("Expired")}
                    </Badge>
                  ) : null}
                </div>
                <MetaLine
                  items={[
                    data?.projects.find((p) => p.id === grant.projectId)?.name ?? grant.projectId,
                    grant.oauth ? t("OAuth client") : null,
                    grant.oauth ? t("Returns to {p0}", { p0: grant.oauth.redirectHost }) : null,
                    status !== "revoked"
                      ? t("Expires {p0}", {
                          p0: format.formatDate(grant.expiresAt, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }),
                        })
                      : null,
                  ]}
                />
                <div role="group" aria-label={t("Scopes")} className={styles.scopes}>
                  {Object.entries(grant.scopes).map(([group, modes]) => {
                    const permissions = modes
                      .map((mode) => (mode === "read" ? t("Read") : t("Write")))
                      .join(", ");
                    return (
                      <Badge key={group} size="sm">
                        {`${mcpGroupLabel(group)}: ${permissions}`}
                      </Badge>
                    );
                  })}
                </div>
              </div>
              {grant.revokedAt === undefined && (
                <ConfirmMorph
                  label={t("Revoke token")}
                  prompt={t(
                    'Revoke token "{p0}"? Connected clients will lose access immediately.',
                    {
                      p0: grant.name || t("Unnamed MCP client"),
                    },
                  )}
                  tone="danger"
                  confirmMode="press"
                  confirmLabel={t("Revoke token")}
                  pendingLabel={t("Revoking…")}
                  doneLabel={t("Revoked")}
                  disabled={loading || (revoking !== null && revoking !== grant.id)}
                  onConfirm={() => revoke(grant)}
                />
              )}
            </ActionHost>
          );
        })}
      </ScrollArea>
      {help && (
        <Popover
          anchor={info}
          variant="panel"
          width={420}
          onDismiss={() => setHelp(false)}
          kind="dialog"
          aria-label={t("MCP connection examples")}
        >
          <Text as="div" tone="primary" leading="inherit">
            <div className={styles.help}>
              <p>
                {t(
                  "Clients that support OAuth need only the address: approve their request here with the code the browser shows.",
                )}
              </p>
              <p>
                {t(
                  "Set BYCODA_MCP_TOKEN in the client environment, then restart the client. Keep it out of URLs and configuration files.",
                )}
              </p>
              <Text as="strong" size="inherit" tone="inherit" weight="medium">
                Claude Code, .mcp.json
              </Text>
              <OutputBlock frame="filled" scroll>
                {examples.claude}
              </OutputBlock>
              <CopyButton size="sm" text={examples.claude} label={t("Copy Claude Code example")} />
              <Text as="strong" size="inherit" tone="inherit" weight="medium">
                Codex, config.toml
              </Text>
              <OutputBlock frame="filled" scroll>
                {examples.codex}
              </OutputBlock>
              <CopyButton size="sm" text={examples.codex} label={t("Copy Codex example")} />
            </div>
          </Text>
        </Popover>
      )}
      {creating && data && (
        <CreateToken
          machine={data.machine}
          projects={data.projects}
          tokens={data.tokens}
          cwd={cwd}
          hubScope={data.hubScope}
          onClose={() => setCreating(false)}
          onRefresh={refresh}
        />
      )}
    </Group>
  );
}
