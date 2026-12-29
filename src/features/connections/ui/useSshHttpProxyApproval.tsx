import { MetaLine } from "../../../shared/ui/MetaLine";
import { Text } from "../../../shared/ui/Text";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Button } from "../../../shared/ui/Button";
import { TextField } from "../../../shared/ui/TextField";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import { sshEndpointPreview } from "../model/sshEndpointReview";
import { sshProxyEndpointText } from "./sshProxyEndpointText";
import {
  approveSshHttpProxy,
  revokeSshHttpProxyApproval,
  validHttpProxyCredentials,
  type SshHttpProxyRequest,
} from "../model/sshHttpProxyApproval";
import { errorText } from "../../../shared/lib/errors";
import { sanitizeConnectionError } from "../model/remoteConnection";

function ProxyApprovalDialog({
  request,
  onResult,
}: {
  request: SshHttpProxyRequest;
  onResult: (value: string | undefined | null) => void;
}) {
  const secure = request.endpoint.httpProxy?.scheme === "https";
  const [mode, setMode] = useState("anonymous"),
    [consent, setConsent] = useState(false),
    [valid, setValid] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const username = useRef<HTMLInputElement>(null),
    password = useRef<HTMLInputElement>(null);
  const mounted = useRef(true),
    locked = useRef(false),
    settled = useRef(false);
  const clear = () => {
    if (username.current) username.current.value = "";
    if (password.current) password.current.value = "";
    setValid(false);
  };
  useLayoutEffect(() => {
    const userInput = username.current,
      passwordInput = password.current;
    return () => {
      if (userInput) userInput.value = "";
      if (passwordInput) passwordInput.value = "";
    };
  }, [mode]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const change = () =>
    setValid(
      validHttpProxyCredentials(username.current?.value ?? "", password.current?.value ?? ""),
    );
  const finish = (value: string | undefined | null) => {
    settled.current = true;
    clear();
    onResult(value);
  };
  return (
    <Modal
      title={t("HTTP proxy authentication")}
      onClose={() => finish(null)}
      size="sm"
      footer={
        <ModalActions>
          <Button disabled={busy} onClick={() => finish(null)}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={busy || (mode === "basic" && (!consent || !valid))}
            disabledReason={
              busy
                ? t("Wait for the current action to finish.")
                : mode === "basic" && !valid
                  ? t("Enter a proxy username and password first.")
                  : mode === "basic" && !consent
                    ? t("Approve sending these credentials first.")
                    : undefined
            }
            onClick={() => {
              if (locked.current) return;
              if (mode === "anonymous") {
                finish(undefined);
                return;
              }
              if (!consent || !valid || !username.current || !password.current) return;
              locked.current = true;
              setBusy(true);
              setError("");
              void approveSshHttpProxy(
                request,
                username.current.value,
                password.current.value,
                !secure,
              )
                .then((approval) => {
                  if (mounted.current && !settled.current) finish(approval.ticketId);
                  else void revokeSshHttpProxyApproval(approval.ticketId).catch(() => {});
                })
                .catch((reason) => {
                  if (mounted.current) setError(sanitizeConnectionError(errorText(reason)));
                })
                .finally(() => {
                  locked.current = false;
                  if (mounted.current) {
                    clear();
                    setBusy(false);
                  }
                });
            }}
          >
            {mode === "basic" ? t("Approve this operation") : t("Continue without authentication")}
          </Button>
        </ModalActions>
      }
    >
      <div className="flex min-w-0 flex-col gap-3">
        <Text as="div" tone="inherit">
          <Text wrap="anywhere" as="p" size="inherit" tone="inherit" weight="medium">
            {sshProxyEndpointText(request.endpoint.httpProxy!)}
          </Text>
          <Text wrap="anywhere" as="p" size="inherit" tone="muted" className="mbs-1">
            <MetaLine
              items={[
                `${t("SSH target")}: ${sshEndpointPreview(request.endpoint)}`,
                {
                  terminal: t("Terminal"),
                  runbook: t("SSH runbooks"),
                  forward: t("Port forwarding"),
                  sftpList: t("List directory"),
                  sftpDownload: t("Download"),
                  sftpUpload: t("Upload"),
                  sftpResume: t("Resume"),
                  sftpDiscard: t("Discard partial"),
                }[request.operation.kind],
              ]}
            />
          </Text>
          {request.operation.kind === "runbook" ? (
            <p className="mbs-1 break-all">
              <MetaLine
                items={[
                  `${request.display?.runbookName?.trim() || request.operation.automationId} (r${request.operation.revision})`,
                  request.display?.targetName?.trim() || request.operation.serverId,
                ]}
              />
            </p>
          ) : null}
          {request.operation.kind === "sftpList" ? (
            <p className="mbs-1 break-all">{request.operation.path}</p>
          ) : null}
          {request.operation.kind === "sftpDownload" || request.operation.kind === "sftpUpload" ? (
            <p className="mbs-1 break-all">
              {request.operation.localPath} ↔ {request.operation.remotePath}
            </p>
          ) : null}
          {request.operation.kind === "forward" ? (
            <p className="mbs-1 break-all">
              127.0.0.1:{request.operation.localPort}
              {request.operation.forwardKind === "local"
                ? ` → ${request.operation.targetHost}:${request.operation.targetPort}`
                : " (SOCKS5)"}
            </p>
          ) : null}
        </Text>
        <RadioGroup
          variant="inline"
          label={t("Proxy authentication")}
          value={mode}
          onValueChange={(value) => {
            if (busy) return;
            clear();
            setConsent(false);
            setMode(value);
            setError("");
          }}
          options={[
            { value: "anonymous", label: t("No authentication") },
            { value: "basic", label: "Basic" },
          ]}
        />
        {error ? (
          <InlineError details={error}>{t("Could not approve this proxy operation.")}</InlineError>
        ) : null}
        {mode === "basic" ? (
          <>
            <TextField
              label={t("Proxy username")}
              ref={username}
              defaultValue=""
              autoComplete="off"
              disabled={busy}
              onChange={change}
            />
            <TextField
              label={t("Proxy password")}
              type="password"
              ref={password}
              defaultValue=""
              autoComplete="off"
              disabled={busy}
              onChange={change}
            />
            <Checkbox
              checked={consent}
              disabled={busy}
              onChange={(event) => setConsent(event.target.checked)}
              label={
                secure
                  ? t(
                      "I approve these Basic credentials for this TLS-verified HTTPS proxy and this operation only. They are never saved.",
                    )
                  : t(
                      "I allow sending these Basic credentials to this HTTP proxy without TLS for this operation only. They are never saved.",
                    )
              }
            />
          </>
        ) : null}
      </div>
    </Modal>
  );
}
/** Session-only prompt. `undefined` means anonymous; `null` cancels the operation. */
export function useSshHttpProxyApproval() {
  const [pending, setPending] = useState<{
    id: number;
    request: SshHttpProxyRequest;
  }>();
  const sequence = useRef(0),
    resolver = useRef<
      { id: number; resolve: (value: string | undefined | null) => void } | undefined
    >(undefined),
    mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = resolver.current;
      resolver.current = undefined;
      current?.resolve(null);
    };
  }, []);
  const request = useCallback((input: SshHttpProxyRequest): Promise<string | undefined | null> => {
    if (!input.endpoint.httpProxy) return Promise.resolve(undefined);
    if (!mounted.current || resolver.current) return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = ++sequence.current;
      resolver.current = { id, resolve };
      setPending({ id, request: structuredClone(input) });
    });
  }, []);
  const finish = useCallback((id: number, value: string | undefined | null) => {
    const current = resolver.current;
    if (current?.id !== id) {
      if (typeof value === "string") void revokeSshHttpProxyApproval(value).catch(() => {});
      return;
    }
    resolver.current = undefined;
    setPending(undefined);
    current.resolve(value);
  }, []);
  return {
    request,
    dialog: pending ? (
      <ProxyApprovalDialog
        key={pending.id}
        request={pending.request}
        onResult={(value) => finish(pending.id, value)}
      />
    ) : null,
  };
}
