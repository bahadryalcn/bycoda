import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { HarnessIcon } from "../../sessions/public/HarnessIcon";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Field } from "../../../shared/ui/Field";
import { PasswordField } from "../../../shared/ui/PasswordField";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Select as SharedSelect } from "../../../shared/ui/Select";
import { TextField } from "../../../shared/ui/TextField";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { SettingsFeedback } from "../../../shared/ui/settings";
import {
  MCP_PROVIDER_LABELS,
  scopeLabel,
  type ManagedMcpConfig,
  type ManagedMcpIdentity,
  type ManagedMcpOAuth,
  type McpConnection,
} from "../model/mcp";
import type { McpHub } from "../hooks/useMcpHub";
import { errorText } from "../../../shared/lib/errors";
import { BYWIRE_LABEL } from "../../../shared/model/bycoda-tool-guidance";
import { projectName } from "../../../shared/lib/paths";
import { invokeMcpConfig, type RemoteMcpConfigTarget } from "../model/mcpConfigTarget";

type Scope = McpConnection["scope"];
export type Provider = McpConnection["provider"];
export type AddedMcpServer = { name: string; provider: Provider | "hub"; scope: Scope };
type Destination = Provider | "hub";
type SetupFormat = "url" | "command" | "json";
type OAuthMode = "automatic" | "manual";

export const PROVIDERS: Provider[] = ["claude", "claude_desktop", "codex", "cursor", "opencode"];
const SCOPES: Record<Provider, Scope[]> = {
  claude: ["local", "project", "user"],
  claude_desktop: ["user"],
  codex: ["user"],
  cursor: ["project", "user"],
  opencode: ["project", "user"],
};

export function scopeDescription(scope: Scope): string {
  return scope === "user"
    ? t("Global: applies to every project for this provider on this machine.")
    : scope === "project"
      ? t(
          "Saved in the project’s configuration file. Add private credentials from the server details.",
        )
      : t(
          "Local project: applies only to the selected project in your personal Claude configuration.",
        );
}

/** The one server name an `mcpServers` block carries; the host rejects a different typed Name. */
export function serverNameInJson(config: string): string | null {
  try {
    const servers = (JSON.parse(config) as { mcpServers?: unknown } | null)?.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) return null;
    const names = Object.keys(servers);
    return names.length === 1 ? names[0] : null;
  } catch {
    return null;
  }
}

/** Splits a shell-style argument string into tokens while respecting single and double quotes. */
export function parseCommandArgs(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let tokenStarted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        current += raw[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      tokenStarted = true;
    } else if (/\s/.test(ch)) {
      if (tokenStarted) {
        args.push(current);
        current = "";
        tokenStarted = false;
      }
    } else {
      current += ch;
      tokenStarted = true;
    }
  }
  if (tokenStarted) args.push(current);
  return args;
}

/** Formats command arguments back into a readable single-line string for editing. */
function formatCommandArgs(args?: string[]): string {
  if (!args?.length) return "";
  return args.map((arg) => (/\s|"|'/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg)).join(" ");
}

export function ProviderIcon({ provider }: { provider: Provider }) {
  useLocale();
  return <HarnessIcon harness={provider === "claude_desktop" ? "claude" : provider} />;
}

function McpPicker<T extends string>({
  label,
  description,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  description?: string;
  value: T;
  options: { value: T; label: string; icon?: ReactNode }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <SharedSelect
      loopNavigation
      disabled={disabled}
      label={label}
      description={description}
      value={value}
      options={options}
      onValueChange={(value) => onChange(value as T)}
    />
  );
}

export function AddServerModal({
  cwd,
  initialProvider,
  globalOnly = false,
  remote,
  machineName,
  manageServer,
  editing,
  providerAvailable = true,
  onClose,
  onAdded,
}: {
  cwd: string;
  initialProvider: Provider;
  globalOnly?: boolean;
  remote?: RemoteMcpConfigTarget;
  machineName?: string;
  manageServer?: McpHub["manageServer"];
  editing?: ManagedMcpIdentity & { config: ManagedMcpConfig };
  providerAvailable?: boolean;
  onClose: () => void;
  onAdded: (server: AddedMcpServer) => Promise<void>;
}) {
  useLocale();
  const hubMode = Boolean(manageServer);
  const scopesFor = (option: Destination) =>
    globalOnly
      ? (["user"] as const)
      : option === "hub"
        ? (["project", "user"] as const)
        : SCOPES[option];
  const initial: Destination = hubMode ? "hub" : initialProvider;
  const editingHttp = editing && "url" in editing.config ? editing.config : undefined;
  const editingStdio = editing && "command" in editing.config ? editing.config : undefined;

  const [provider, setProvider] = useState<Destination>(initial);
  const [scope, setScope] = useState<Scope>(editing?.scope ?? scopesFor(initial)[0]);
  const [format, setFormat] = useState<SetupFormat>(
    editingStdio
      ? "command"
      : editingHttp
        ? "url"
        : !hubMode && initial === "claude_desktop"
          ? "json"
          : "url",
  );
  const [name, setName] = useState(editing?.name ?? "");
  const [url, setUrl] = useState(editingHttp?.url ?? "");
  const [oauthMode, setOAuthMode] = useState<OAuthMode>(
    editingHttp?.oauth?.clientId ? "manual" : "automatic",
  );
  const [clientId, setClientId] = useState(editingHttp?.oauth?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [clearClientSecret, setClearClientSecret] = useState(false);
  const [issuer, setIssuer] = useState(editingHttp?.oauth?.issuer ?? "");
  const [tokenEndpoint, setTokenEndpoint] = useState(editingHttp?.oauth?.tokenEndpoint ?? "");
  const [command, setCommand] = useState(editingStdio?.command ?? "");
  const [commandArgs, setCommandArgs] = useState(formatCommandArgs(editingStdio?.args));
  const [config, setConfig] = useState(editing ? JSON.stringify(editing.config, null, 2) : "");
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);
  const adding = useRef(false);
  const formId = useId();

  const nameInJson = format === "json" ? serverNameInJson(config) : null;
  const serverName = editing?.name ?? nameInJson ?? name.trim();
  const hasSavedSecret = Boolean(editingHttp?.oauth?.hasClientSecret) && !clearClientSecret;

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (adding.current) return;
    adding.current = true;
    let written = added;
    try {
      setBusy(true);
      setError(null);
      if (!written) {
        if (provider === "hub") {
          if (!manageServer) throw new Error(t("Unavailable"));
          let definition: unknown;
          let oauthClientSecret: string | null | undefined;
          if (format === "url") {
            const trimmedUrl = url.trim();
            if (!/^https?:\/\//i.test(trimmedUrl)) {
              throw new Error(t("Enter an HTTP or HTTPS server URL."));
            }
            let oauth: ManagedMcpOAuth | undefined;
            if (oauthMode === "manual") {
              const trimmedClientId = clientId.trim();
              if (!trimmedClientId) {
                throw new Error(t("Enter an OAuth client ID."));
              }
              const trimmedIssuer = issuer.trim();
              const trimmedTokenEndpoint = tokenEndpoint.trim();
              oauth = {
                clientId: trimmedClientId,
                ...(trimmedIssuer ? { issuer: trimmedIssuer } : {}),
                ...(trimmedTokenEndpoint ? { tokenEndpoint: trimmedTokenEndpoint } : {}),
              };
              const trimmedSecret = clientSecret.trim();
              if (trimmedSecret) oauthClientSecret = trimmedSecret;
              else if (clearClientSecret) oauthClientSecret = null;
            } else if (editingHttp?.oauth?.hasClientSecret) {
              oauthClientSecret = null;
            }
            definition = {
              type: "http",
              url: trimmedUrl,
              ...(oauth ? { oauth } : {}),
            };
          } else if (format === "command") {
            const trimmedCommand = command.trim();
            if (!trimmedCommand) {
              throw new Error(t("Enter a command to run this server."));
            }
            const parsedArgs = parseCommandArgs(commandArgs);
            definition = {
              type: "stdio",
              command: trimmedCommand,
              ...(parsedArgs.length ? { args: parsedArgs } : {}),
              ...(editingStdio?.cwd ? { cwd: editingStdio.cwd } : {}),
            };
          } else {
            const parsed: unknown = JSON.parse(config);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              throw new Error(t("Configuration must be a JSON object"));
            }
            definition = nameInJson
              ? (parsed as { mcpServers: Record<string, unknown> }).mcpServers[nameInJson]
              : parsed;
          }
          await manageServer(
            scope === "project" ? "project" : "user",
            editing
              ? {
                  action: "update",
                  name: editing.name,
                  revision: editing.revision,
                  config: definition,
                  ...(oauthClientSecret !== undefined ? { oauthClientSecret } : {}),
                }
              : {
                  action: "add",
                  name: serverName,
                  config: definition,
                  ...(oauthClientSecret !== undefined ? { oauthClientSecret } : {}),
                },
          );
        } else {
          if (format === "url" && !/^https?:\/\//i.test(url.trim())) {
            throw new Error(t("Enter an HTTP or HTTPS server URL."));
          }
          const payload =
            format === "json"
              ? config
              : JSON.stringify({
                  ...(provider === "claude" ? { type: "http" } : {}),
                  url: url.trim(),
                });
          const parsed: unknown = JSON.parse(payload);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error(t("Configuration must be a JSON object"));
          }
          await invokeMcpConfig(
            "mcp_add",
            {
              cwd,
              provider,
              scope,
              name: nameInJson ? "" : name.trim(),
              config: payload,
            },
            remote,
          );
        }
        written = true;
        setAdded(true);
      }
      await onAdded({ name: serverName, provider, scope });
      onClose();
    } catch (cause) {
      setError(
        written
          ? {
              title: editing
                ? t("Configuration could not be read.")
                : t("Server added. Refresh failed. Retry to check status."),
              detail: errorText(cause),
            }
          : { title: t("The MCP server could not be saved."), detail: errorText(cause) },
      );
    } finally {
      adding.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      title={editing ? editing.name : t("Add MCP server")}
      description={
        editing
          ? [BYWIRE_LABEL, scopeLabel(editing.scope), remote ? machineName : null]
              .filter(Boolean)
              .join(", ")
          : [
              remote ? t("Save on {p0}", { p0: machineName ?? "" }) : null,
              scope === "user" ? null : t("Selected project: {p0}", { p0: projectName(cwd) }),
            ]
              .filter(Boolean)
              .join(", ") || undefined
      }
      onClose={() => {
        if (!adding.current) onClose();
      }}
      initialFocus={hubMode && !editing ? "[data-mcp-server-name]" : undefined}
      fitViewport
      footer={
        <ModalActions>
          <Button variant="ghost" size="sm" type="button" onClick={onClose} disabled={busy}>
            {added ? t("Done") : t("Cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            type="submit"
            form={formId}
            loading={busy}
            disabled={busy}
          >
            {added ? t("Retry") : editing ? t("Save changes") : t("Add server")}
          </Button>
        </ModalActions>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          void add(event).catch((cause: unknown) =>
            setError({ title: t("The MCP server could not be saved."), detail: errorText(cause) }),
          );
        }}
        className="grid gap-4"
      >
        {editing ? null : hubMode ? (
          <>
            {!globalOnly ? (
              <Field label={t("Scope")}>
                <SegmentedControl
                  label={t("Scope")}
                  value={scope}
                  onValueChange={(value) => setScope(value as Scope)}
                  options={[
                    { value: "project", label: t("Project"), disabled: busy || added },
                    { value: "user", label: t("Global"), disabled: busy || added },
                  ]}
                />
              </Field>
            ) : null}
            {nameInJson === null ? (
              <TextField
                data-mcp-server-name=""
                label={t("Name")}
                value={name}
                disabled={busy || added}
                required
                pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
                onChange={(event) => setName(event.target.value)}
                placeholder={t("my-server")}
              />
            ) : null}
          </>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <McpPicker
                disabled={busy || added || !providerAvailable}
                label={t("Provider")}
                value={provider}
                options={PROVIDERS.map((option) => ({
                  value: option,
                  label: MCP_PROVIDER_LABELS[option],
                  icon: <ProviderIcon provider={option} />,
                }))}
                onChange={(next) => {
                  setProvider(next);
                  setScope(scopesFor(next)[0]);
                  if (next === "claude_desktop") setFormat("json");
                }}
              />
              <McpPicker
                disabled={busy || added}
                label={t("Scope")}
                description={scopeDescription(scope)}
                value={scope}
                options={scopesFor(provider).map((option) => ({
                  value: option,
                  label: scopeLabel(option),
                }))}
                onChange={setScope}
              />
            </div>
            {nameInJson === null ? (
              <TextField
                label={t("Name")}
                value={name}
                disabled={busy || added}
                required={format === "url"}
                pattern={provider === "opencode" ? undefined : "[A-Za-z0-9_\\-]*"}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("my-server")}
              />
            ) : null}
          </>
        )}

        {hubMode ? (
          <Field label={t("Setup method")}>
            <SegmentedControl
              label={t("Setup method")}
              value={format}
              onValueChange={(value) => setFormat(value as SetupFormat)}
              options={[
                { value: "url", label: t("URL"), disabled: busy || added },
                { value: "command", label: t("Command"), disabled: busy || added },
                { value: "json", label: t("JSON"), disabled: busy || added },
              ]}
            />
          </Field>
        ) : (
          <McpPicker
            label={t("Setup method")}
            value={format === "command" ? "json" : format}
            disabled={busy || added}
            options={[
              ...(provider !== "claude_desktop"
                ? [{ value: "url" as const, label: t("Server URL") }]
                : []),
              { value: "json", label: t("JSON configuration") },
            ]}
            onChange={(value) => setFormat(value)}
          />
        )}

        {format === "url" ? (
          <div className="grid gap-4">
            <TextField
              label={t("Server URL")}
              required
              type="url"
              value={url}
              disabled={busy || added}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com/mcp"
            />
            {hubMode ? (
              <div className="grid gap-4">
                <Field label={t("OAuth client")}>
                  <SegmentedControl
                    label={t("OAuth client")}
                    value={oauthMode}
                    onValueChange={(value) => setOAuthMode(value as OAuthMode)}
                    options={[
                      { value: "automatic", label: t("Automatic"), disabled: busy || added },
                      { value: "manual", label: t("Manual"), disabled: busy || added },
                    ]}
                  />
                </Field>
                {oauthMode === "manual" ? (
                  <div className="grid gap-4">
                    <TextField
                      label={t("Client ID")}
                      required
                      value={clientId}
                      disabled={busy || added}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => setClientId(event.target.value)}
                      placeholder="1234-abc.apps.googleusercontent.com"
                    />
                    <PasswordField
                      label={t("Client secret")}
                      value={clientSecret}
                      disabled={busy || added}
                      autoComplete="off"
                      onChange={(event) => {
                        setClientSecret(event.target.value);
                        if (event.target.value) setClearClientSecret(false);
                      }}
                      placeholder={
                        hasSavedSecret ? t("Saved — leave blank to keep") : t("Optional")
                      }
                    />
                    {hasSavedSecret && !clientSecret ? (
                      <div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="danger"
                          disabled={busy || added}
                          disabledReason={t("Wait for the current operation to finish")}
                          onClick={() => setClearClientSecret(true)}
                        >
                          {t("Clear saved client secret")}
                        </Button>
                      </div>
                    ) : null}
                    <Disclosure
                      summary={t("Advanced OAuth")}
                      defaultOpen={Boolean(issuer || tokenEndpoint)}
                    >
                      <div className="grid gap-4 pt-2">
                        <TextField
                          label={t("Issuer URL")}
                          type="url"
                          value={issuer}
                          disabled={busy || added}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(event) => setIssuer(event.target.value)}
                          placeholder="https://accounts.example.com"
                        />
                        <TextField
                          label={t("Token endpoint")}
                          type="url"
                          value={tokenEndpoint}
                          disabled={busy || added}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(event) => setTokenEndpoint(event.target.value)}
                          placeholder="https://accounts.example.com/oauth/token"
                        />
                      </div>
                    </Disclosure>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : format === "command" ? (
          <div className="grid gap-4">
            <TextField
              label={t("Command")}
              required
              value={command}
              disabled={busy || added}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="npx"
            />
            <TextField
              label={t("Arguments")}
              value={commandArgs}
              disabled={busy || added}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setCommandArgs(event.target.value)}
              placeholder="-y @modelcontextprotocol/server-filesystem"
            />
          </div>
        ) : (
          <TextareaField
            label={t("JSON configuration")}
            description={
              provider === "hub" ? undefined : t("Paste an mcpServers block or a server object.")
            }
            required
            value={config}
            disabled={busy || added}
            onChange={(event) => setConfig(event.target.value)}
            rows={6}
            monospace
            spellCheck={false}
            placeholder={
              provider === "hub"
                ? '{"command":"npx","args":["-y","example-mcp"]}'
                : '{"mcpServers":{"my-server":{"command":"npx","args":["-y","example-mcp"]}}}'
            }
          />
        )}

        {error ? (
          <SettingsFeedback
            state="error"
            extra={
              error.detail && error.detail !== error.title ? (
                <ErrorDetails title={error.title} detail={error.detail} />
              ) : undefined
            }
          >
            {error.title}
          </SettingsFeedback>
        ) : null}
      </form>
    </Modal>
  );
}
