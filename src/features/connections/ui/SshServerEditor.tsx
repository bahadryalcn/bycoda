import { Text } from "../../../shared/ui/Text";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { useId, useRef, useState } from "react";
import { SshCertificateInspection } from "./SshCertificateInspection";
import { SshIdentityField } from "./SshIdentityField";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { SshJumpPolicyEditor } from "./SshJumpPolicyEditor";
import { NumberField } from "../../../shared/ui/NumberField";
import { Switch } from "../../../shared/ui/Switch";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import {
  emptySshJumpPolicyDraft,
  sshJumpPolicyDrafts,
  sshJumpPoliciesFromDrafts,
  type SshJumpPolicyDraft,
} from "../model/sshJumpPolicies";
import { SshJumpChainEditor } from "./SshJumpChainEditor";
import { Checkbox } from "../../../shared/ui/Checkbox";
import {
  sshEndpointPreview,
  validSshEndpointPreview,
  sameSshEndpoint,
} from "../model/sshEndpointReview";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { TextField } from "../../../shared/ui/TextField";
import { saveSshConnection, type ServerRecord, type SshEndpoint } from "../model/serverInventory";
import { connectionProblem } from "../model/connectionReason";
import type { SshTerminalOpenResult } from "./serversTerminalContext";

/**
 * Saves per server in this window. A saved scope keeps the values it was saved from, so a record
 * edited back to an earlier name and endpoint must not map to it again: each editor opened after
 * a save gets a new scope. An unsaved draft (Cancel) keeps its scope and is restored.
 */
const savedGenerations = new Map<string, number>();

/** Stores endpoint references only. Password and private key material never enter this form. */
export function SshServerEditor({
  server,
  onClose,
  onSaved,
  onConnect,
}: {
  server?: ServerRecord;
  onClose: () => void;
  onSaved?: (server: ServerRecord) => void;
  onConnect?: (
    endpoint: SshEndpoint,
    name: string,
    saved?: ServerRecord,
  ) => SshTerminalOpenResult | Promise<SshTerminalOpenResult>;
}) {
  // Retain unfinished drafts, while a later canonical edit starts from its new
  // endpoint/name instead of silently reviving an older editor snapshot.
  // Read once at mount: saving from this editor must not move the fields it keeps showing.
  const [generation] = useState(() => (server ? (savedGenerations.get(server.id) ?? 0) : 0));
  const scope = `servers:${onConnect ? "quick" : `editor:${server?.id ?? "new"}:${generation}:${server ? JSON.stringify([server.name, server.sshEndpoint]) : ""}`}`;
  const [name, setName] = useRetainedState(`${scope}:name`, server?.name ?? "");
  const [host, setHost] = useRetainedState(`${scope}:host`, server?.sshEndpoint?.host ?? "");
  const [user, setUser] = useRetainedState(`${scope}:user`, server?.sshEndpoint?.user ?? "");
  const [port, setPort] = useRetainedState(
    `${scope}:port`,
    String(server?.sshEndpoint?.port ?? 22),
  );
  const [identityFile, setIdentityFile] = useRetainedState(
    `${scope}:identity`,
    server?.sshEndpoint?.identityFile ?? "",
  );
  const [certificateFile, setCertificateFile] = useRetainedState(
    `${scope}:certificate`,
    server?.sshEndpoint?.certificateFile ?? "",
  );
  const [jumpHosts, setJumpHosts, retireJumpHosts] = useRetainedState<string[]>(
    `${scope}:jump-chain`,
    server?.sshEndpoint?.jumpHosts ??
      (server?.sshEndpoint?.jumpHost ? [server.sshEndpoint.jumpHost] : [""]),
  );
  const [perHopPolicy, setPerHopPolicy] = useRetainedState(
    `${scope}:per-hop-policy`,
    Boolean(server?.sshEndpoint?.jumpPolicies?.length),
  );
  const [policyDrafts, setPolicyDrafts, retirePolicyDrafts] = useRetainedState<
    SshJumpPolicyDraft[]
  >(`${scope}:jump-policies`, () =>
    server?.sshEndpoint?.jumpPolicies?.length
      ? sshJumpPolicyDrafts(server.sshEndpoint.jumpPolicies)
      : [emptySshJumpPolicyDraft()],
  );
  const jumpPolicies = sshJumpPoliciesFromDrafts(policyDrafts);
  const [proxyEnabled, setProxyEnabled] = useRetainedState(
    `${scope}:http-proxy-enabled`,
    Boolean(server?.sshEndpoint?.httpProxy),
  );
  const [proxyHost, setProxyHost] = useRetainedState(
    `${scope}:http-proxy-host`,
    server?.sshEndpoint?.httpProxy?.host ?? "",
  );
  const [proxyScheme, setProxyScheme] = useRetainedState<"http" | "https">(
    `${scope}:http-proxy-scheme`,
    server?.sshEndpoint?.httpProxy?.scheme ?? "http",
  );
  const [proxyPort, setProxyPort] = useRetainedState(
    `${scope}:http-proxy-port`,
    String(server?.sshEndpoint?.httpProxy?.port ?? 8080),
  );
  const chain = jumpHosts.map((hop) => hop.trim());
  const hasChain = chain.length > 0 && !(chain.length === 1 && !chain[0]);
  const [saveConnection, setSaveConnection] = useRetainedState(`${scope}:save`, false);
  const [savedConnection, setSavedConnection] = useRetainedState<ServerRecord | undefined>(
    `${scope}:saved-handoff`,
    undefined,
  );
  const endpoint: SshEndpoint = {
    host: host.trim(),
    user: user.trim() || undefined,
    port: Number(port),
    identityFile: identityFile.trim() || undefined,
    jumpHost: undefined,
    ...(perHopPolicy ? { jumpPolicies: jumpPolicies ?? [] } : hasChain ? { jumpHosts: chain } : {}),
    ...(proxyEnabled
      ? {
          httpProxy: {
            host: proxyHost.trim(),
            port: Number(proxyPort),
            ...(proxyScheme === "https" ? { scheme: proxyScheme } : {}),
          },
        }
      : {}),
    ...(certificateFile.trim() ? { certificateFile: certificateFile.trim() } : {}),
  };
  const proxyConflict = proxyEnabled && (perHopPolicy ? policyDrafts.length > 0 : hasChain);
  const valid =
    (!perHopPolicy || jumpPolicies !== undefined) &&
    (!proxyEnabled || /^\d+$/.test(proxyPort)) &&
    !proxyConflict &&
    validSshEndpointPreview(endpoint);
  const [saving, setSaving] = useState(false);
  const savingLock = useRef(false);
  const [problem, setProblem] = useState<{ title: string; details?: string }>();
  const [portError, setPortError] = useState("");
  const formId = useId();
  // A saved new server or quick connection must not reopen pre-filled. Edits keep their draft.
  const clearDraft = () => {
    if (server) return;
    setName("");
    setHost("");
    setUser("");
    setPort("22");
    setIdentityFile("");
    setCertificateFile("");
    const emptyHops = [""];
    setJumpHosts(emptyHops);
    retireJumpHosts(emptyHops);
    setPerHopPolicy(false);
    const emptyPolicies = [emptySshJumpPolicyDraft()];
    setPolicyDrafts(emptyPolicies);
    retirePolicyDrafts(emptyPolicies);
    setProxyEnabled(false);
    setProxyHost("");
    setProxyScheme("http");
    setProxyPort("8080");
    setSaveConnection(false);
    setSavedConnection(undefined);
  };
  return (
    <Modal
      title={onConnect ? t("Quick connect") : server ? t("Edit SSH server") : t("Add SSH server")}
      onClose={() => {
        if (!savingLock.current) onClose();
      }}
      size="md"
      footer={
        <ModalActions>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={saving}
            loadingLabel={onConnect ? t("Connecting…") : t("Saving…")}
          >
            {onConnect ? t("Connect") : t("Save")}
          </Button>
        </ModalActions>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (savingLock.current) return;
          const sshPort = Number(port);
          if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
            setPortError(t("Enter a port between 1 and 65535."));
            return;
          }
          savingLock.current = true;
          setSaving(true);
          setProblem(undefined);
          let phase: "save" | "connect" = "save";
          try {
            if (!valid) {
              setProblem({ title: t("Enter a valid SSH endpoint.") });
              return;
            }
            let saved: ServerRecord | undefined;
            if (!onConnect || saveConnection) {
              const savedName = name.trim() || sshEndpointPreview(endpoint);
              if (
                onConnect &&
                savedConnection?.name === savedName &&
                savedConnection.sshEndpoint &&
                sameSshEndpoint(savedConnection.sshEndpoint, endpoint)
              ) {
                saved = savedConnection;
              } else {
                saved = await saveSshConnection({ id: server?.id, name: savedName, endpoint });
                if (onConnect) setSavedConnection(saved);
              }
            }
            if (onConnect) {
              phase = "connect";
              const result = await onConnect(
                endpoint,
                name.trim() || sshEndpointPreview(endpoint),
                saved,
              );
              if (result !== "accepted") return;
              clearDraft();
              onClose();
            } else if (saved) {
              if (server)
                savedGenerations.set(server.id, (savedGenerations.get(server.id) ?? 0) + 1);
              onSaved?.(saved);
            }
            if (!onConnect) clearDraft();
          } catch (reason) {
            setProblem(
              connectionProblem(
                phase === "connect"
                  ? t("Couldn’t open this SSH connection.")
                  : t("Couldn’t save the SSH server."),
                reason,
              ),
            );
          } finally {
            savingLock.current = false;
            setSaving(false);
          }
        }}
      >
        <TextField
          label={t("Name")}
          placeholder={valid ? sshEndpointPreview(endpoint) : undefined}
          value={name}
          maxLength={200}
          onChange={(event) => setName(event.target.value)}
          disabled={saving}
        />
        <FieldGroup legend={t("Connection")} variant="plain" hideLegend>
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(5rem,9rem)] items-start gap-3">
            <TextField
              label={t("Hostname")}
              placeholder="server.example.com"
              value={host}
              required
              maxLength={253}
              onChange={(event) => setHost(event.target.value)}
              disabled={saving}
            />
            <NumberField
              label={t("SSH port")}
              value={port}
              min={1}
              max={65535}
              required
              error={portError || undefined}
              onChange={(event) => {
                setPortError("");
                setPort(event.target.value);
              }}
              disabled={saving}
            />
          </div>
        </FieldGroup>
        <FieldGroup legend={t("Credentials")} variant="plain" hideLegend>
          <TextField
            label={t("SSH user")}
            value={user}
            maxLength={128}
            onChange={(event) => setUser(event.target.value)}
            disabled={saving}
          />
          <SshIdentityField value={identityFile} onChange={setIdentityFile} disabled={saving} />
        </FieldGroup>
        <Disclosure
          size="sm"
          defaultOpen={Boolean(
            server?.sshEndpoint?.certificateFile ||
            server?.sshEndpoint?.httpProxy ||
            server?.sshEndpoint?.jumpHost ||
            server?.sshEndpoint?.jumpHosts?.length ||
            server?.sshEndpoint?.jumpPolicies?.length,
          )}
          summary={t("Advanced SSH settings")}
        >
          <div className="flex min-w-0 flex-col gap-3">
            <TextField
              label={t("Public SSH certificate file")}
              value={certificateFile}
              maxLength={4096}
              disabled={saving}
              onChange={(event) => setCertificateFile(event.target.value)}
              description={t(
                "Public certificate reference only. Private keys and enrollment stay outside this form.",
              )}
            />
            <SshCertificateInspection reference={certificateFile} disabled={saving} />
            <Switch
              checked={perHopPolicy}
              onCheckedChange={setPerHopPolicy}
              disabled={saving}
              label={t("Per-hop SSH policy")}
            />
            {perHopPolicy ? (
              <SshJumpPolicyEditor
                value={policyDrafts}
                onChange={setPolicyDrafts}
                disabled={saving}
              />
            ) : (
              <SshJumpChainEditor value={jumpHosts} onChange={setJumpHosts} disabled={saving} />
            )}
            <Switch
              checked={proxyEnabled}
              onCheckedChange={setProxyEnabled}
              disabled={saving}
              label={t("HTTP CONNECT upstream")}
            />
            {proxyEnabled ? (
              <>
                <FieldGroup variant="bare" disabled={saving}>
                  <RadioGroup
                    variant="inline"
                    label={t("Proxy transport")}
                    value={proxyScheme}
                    onValueChange={(value) => setProxyScheme(value as "http" | "https")}
                    options={[
                      { value: "http", label: "HTTP" },
                      { value: "https", label: "HTTPS" },
                    ]}
                  />
                </FieldGroup>
                <TextField
                  label={t("Proxy host")}
                  value={proxyHost}
                  maxLength={253}
                  disabled={saving}
                  onChange={(event) => setProxyHost(event.target.value)}
                />
                <TextField
                  label={t("Proxy port")}
                  value={proxyPort}
                  inputMode="numeric"
                  maxLength={5}
                  disabled={saving}
                  onChange={(event) => setProxyPort(event.target.value)}
                />
                <Text as="p" size="caption" tone="muted">
                  {proxyScheme === "https"
                    ? t("HTTPS verifies the proxy certificate and hostname before connecting.")
                    : t(
                        "The upstream connection uses plain HTTP. Basic credentials require separate approval for each operation.",
                      )}
                </Text>
                {proxyConflict ? (
                  <InlineError live="polite">
                    {t(
                      "Choose either an HTTP proxy or a jump chain. Both cannot be used together.",
                    )}
                  </InlineError>
                ) : null}
              </>
            ) : null}
          </div>
        </Disclosure>
        {onConnect ? (
          <Checkbox
            checked={saveConnection}
            disabled={saving}
            onChange={(event) => setSaveConnection(event.target.checked)}
            label={t("Save connection")}
          />
        ) : null}
        {problem ? <InlineError details={problem.details}>{problem.title}</InlineError> : null}
      </form>
    </Modal>
  );
}
