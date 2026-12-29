import { MetaLine } from "../../../shared/ui/MetaLine";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Code } from "../../../shared/ui/Code";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Text } from "../../../shared/ui/Text";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatDate, t } from "../../../shared/i18n";
import { revokeSshHttpProxyApproval } from "../model/sshHttpProxyApproval";
import { connectionProblem } from "../model/connectionReason";
import { remoteBackoffDelay } from "../model/remotePollingPolicy";
import { useSshHttpProxyApproval } from "./useSshHttpProxyApproval";
import { StatusBadge, type BadgeStatus } from "../../../shared/ui/Badge";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { ConfirmMorph } from "../../../shared/ui/ConfirmMorph";
import { Button } from "../../../shared/ui/Button";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { InlineError } from "../../../shared/ui/InlineError";
import { TextField } from "../../../shared/ui/TextField";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { usableSshEndpoint, type ServerRecord } from "../model/serverInventory";
import { sshEndpointPreview, validSshEndpointPreview } from "../model/sshEndpointReview";
import { sshInheritedFieldLabel, validSshRuntimeConfiguration } from "../model/sshGroupDefaults";
import { sshProvenanceText } from "./sshProvenanceText";
import { sshProxyEndpointText } from "./sshProxyEndpointText";
import {
  abandonMissingSshRunbookStart,
  pendingSshRunbookIntents,
  dismissSshRunbookIntent,
  type SshRunbookIntent,
  sshRunbookDraft,
  sshRunbookFromDraft,
  sameSshRunbook,
  sshRunActive,
  sshRunReasonMessage,
  listSshRunbooks,
  saveSshRunbook,
  removeSshRunbook,
  reviewSshRunbook,
  startSshRunbook,
  statusSshRunbook,
  cancelSshRunbook,
  type SshRunbook,
  type SshRunbookDraft,
  type SshRunbookReview,
  type SshRunState,
  type SshRunStatus,
} from "../model/sshRunbooks";
const DATE_TIME = { dateStyle: "medium", timeStyle: "short" } as const;

const RUN_STATE_BADGE: Partial<Record<SshRunState, BadgeStatus>> = {
  queued: "queued",
  running: "running",
  failed: "failed",
};

/** Explicit saved-script execution; reopening recovers status, never a start ticket. */
export function SshRunbooks({
  server,
  servers,
  runId,
  intentId,
  initialAutomationId,
  onRun,
  onAbandon,
  onClose,
}: {
  server: ServerRecord;
  servers: ServerRecord[];
  runId?: string;
  intentId?: string;
  initialAutomationId?: string;
  onRun: (id: string) => void;
  onAbandon?: () => void;
  onClose: () => void;
}) {
  const proxy = useSshHttpProxyApproval();
  const [intents, setIntents] = useState<SshRunbookIntent[]>([]);
  const [selectedIntent, setSelectedIntent] = useState<string | undefined>(intentId);
  const [pendingStart, setPendingStart] = useRetainedState<
    { runId: string; automationId: string; revision: number } | undefined
  >(`ssh-runbook-pending-start:${server.id}`, () => undefined);
  const [profiles, setProfiles] = useState<SshRunbook[]>([]);
  const [draft, setDraft] = useRetainedState<SshRunbookDraft>(
    `ssh-runbook-draft:${server.id}`,
    () => sshRunbookDraft(undefined, server.id),
  );
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [problem, setProblem] = useState<{ title: string; details?: string }>();
  const mounted = useRef(false),
    locked = useRef(false);
  const [status, setStatus] = useState<SshRunStatus>();
  const [review, setReview] = useState<{
    value: SshRunbookReview;
    scope: string;
    expiresAt: number;
  }>();
  const [clock, setClock] = useState(0);
  const profile = sshRunbookFromDraft(draft);
  const saved = profiles.find((item) => item.id === draft.id);
  const clean = sameSshRunbook(profile, saved);
  const requestedInitialization = JSON.stringify([intentId, initialAutomationId]);
  const scope = JSON.stringify([
    requestedInitialization,
    profile,
    selectedIntent,
    servers.map((item) => [
      item.id,
      item.effectiveSshEndpoint ?? item.sshEndpoint,
      item.metadata.sshInheritance,
    ]),
  ]);
  const scopeRef = useRef(scope);
  const runRef = useRef(runId);
  useLayoutEffect(() => {
    scopeRef.current = scope;
    runRef.current = runId;
  }, [scope, runId]);
  const currentStatus = status?.runId === runId ? status : undefined;
  const recovering = !!runId && !currentStatus;
  const frozen = recovering || sshRunActive(currentStatus);
  const activeReview =
    review?.scope === scope && clean && review.expiresAt > clock ? review : undefined;
  const choices = servers.filter((item) => item.kind === "ssh" && Boolean(usableSshEndpoint(item)));
  const change = (patch: Partial<SshRunbookDraft>) => {
    setDraft({ ...draft, ...patch });
    setReview(undefined);
  };
  const operation = async (work: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (reason) {
      if (mounted.current)
        setProblem(connectionProblem(t("Could not complete this action."), reason));
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const initializedIntent = useRef<string | undefined>(undefined);
  const loadSequence = useRef(0);
  const load = () => {
    const sequence = ++loadSequence.current;
    const requestedIntent = intentId;
    const requestedAutomation = initialAutomationId;
    const initialization = JSON.stringify([requestedIntent, requestedAutomation]);
    return Promise.all([listSshRunbooks(), pendingSshRunbookIntents()])
      .then(([value, nativePending]) => {
        if (!mounted.current || sequence !== loadSequence.current) return;
        const pending = nativePending.filter((item) => item.status === "pendingReview");
        setProfiles(value);
        setIntents(pending);
        if (
          (requestedIntent || requestedAutomation) &&
          initializedIntent.current !== initialization
        ) {
          const intent = pending.find((item) => item.id === requestedIntent);
          const found = value.find(
            (item) => item.id === (intent?.automationId ?? requestedAutomation),
          );
          if (
            found &&
            (!requestedIntent ||
              (intent && intent.automationId === found.id && intent.revision === found.revision))
          ) {
            initializedIntent.current = initialization;
            setDraft(sshRunbookDraft(found));
            setSelectedIntent(requestedIntent);
            setReview(undefined);
          }
        }
      })
      .catch((reason) => {
        if (mounted.current && sequence === loadSequence.current)
          setProblem(connectionProblem(t("Could not load the SSH runbooks."), reason));
      })
      .finally(() => {
        if (mounted.current && sequence === loadSequence.current) setLoading(false);
      });
  };
  const refreshStatus = async (id: string) => {
    const value = await statusSshRunbook(id);
    if (mounted.current && runRef.current === id) {
      if (value.runId !== id) throw new Error(t("Run status changed. Refresh again."));
      setStatus(value);
    }
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      loadSequence.current++;
    };
  }, []);
  useEffect(() => {
    void load();
  }, [intentId, initialAutomationId]);
  useEffect(() => {
    if (!runId || busy) return;
    let current = true;
    void statusSshRunbook(runId)
      .then((value) => {
        if (current && value.runId === runId) setStatus(value);
      })
      .catch((reason) => {
        // A status lookup that follows a failed operation must not replace that operation's error.
        if (current)
          setProblem(
            (previous) =>
              previous ?? connectionProblem(t("Could not read the run status."), reason),
          );
      });
    return () => {
      current = false;
    };
  }, [runId, busy]);
  useEffect(() => {
    if (!runId || busy || !sshRunActive(currentStatus)) return;
    // Chained timeouts: the next poll is scheduled only after this one settles. Failures back off
    // (shared remoteBackoffDelay, capped at 30 s) and hidden windows poll every 5 s; monitoring of
    // an active run continues, and a manual Refresh status stays available throughout.
    let current = true,
      failures = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      void statusSshRunbook(runId)
        .then((value) => {
          if (!current) return;
          failures = 0;
          if (value.runId === runId) setStatus(value);
        })
        .catch((reason) => {
          if (!current) return;
          failures++;
          setProblem(connectionProblem(t("Could not read the run status."), reason));
        })
        .finally(() => {
          if (!current) return;
          timer = setTimeout(
            poll,
            failures ? remoteBackoffDelay(failures) : document.hidden ? 5_000 : 1_000,
          );
        });
    };
    timer = setTimeout(poll, 1_000);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [runId, currentStatus, busy]);
  // The execution review only shows whether approval is still valid, so it needs one expiry timer.
  useEffect(() => {
    if (!review) return;
    const { expiresAt } = review;
    const timer = setTimeout(() => setClock(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [review]);
  return (
    <>
      <Modal
        title={t("SSH runbooks")}
        onClose={onClose}
        size="lg"
        footer={
          <ModalActions
            start={
              saved ? (
                <ConfirmMorph
                  label={t("Delete runbook")}
                  tone="danger"
                  disabled={busy || frozen}
                  onConfirm={() =>
                    operation(async () => {
                      await removeSshRunbook(saved.id, saved.revision);
                      if (!mounted.current) return;
                      setProfiles((items) => items.filter((item) => item.id !== saved.id));
                      setDraft(sshRunbookDraft(undefined, server.id));
                      setReview(undefined);
                    })
                  }
                />
              ) : undefined
            }
          >
            <Button
              disabled={busy || frozen || !profile}
              disabledReason={
                frozen
                  ? t("Wait for the current run to finish.")
                  : !profile
                    ? t("Enter a name, script, valid targets and execution limits.")
                    : undefined
              }
              onClick={() =>
                void operation(async () => {
                  if (!profile) return;
                  const value = await saveSshRunbook(profile, saved?.revision ?? null);
                  if (!mounted.current) return;
                  setProfiles((items) => [...items.filter((item) => item.id !== value.id), value]);
                  setDraft(sshRunbookDraft(value));
                  setReview(undefined);
                })
              }
            >
              {t("Save runbook")}
            </Button>
            <Button
              disabled={busy || frozen || !clean}
              disabledReason={
                frozen
                  ? t("Wait for the current run to finish.")
                  : !clean
                    ? t("Save the runbook before reviewing.")
                    : undefined
              }
              onClick={() =>
                void operation(async () => {
                  if (!saved) return;
                  const requestedScope = scope;
                  if (
                    selectedIntent &&
                    !intents.some(
                      (item) =>
                        item.id === selectedIntent &&
                        item.automationId === saved.id &&
                        item.revision === saved.revision &&
                        item.status === "pendingReview",
                    )
                  )
                    throw new Error(t("Runbook changed. Refresh and review again."));
                  const value = selectedIntent
                    ? await reviewSshRunbook(saved.id, saved.revision, selectedIntent)
                    : await reviewSshRunbook(saved.id, saved.revision);
                  if (!mounted.current || scopeRef.current !== requestedScope) return;
                  if (
                    !sameSshRunbook(value.profile, saved) ||
                    !value.review.reviewId ||
                    !/^[a-f0-9]{64}$/.test(value.review.digest) ||
                    !Number.isFinite(value.review.expiresInSeconds) ||
                    value.review.expiresInSeconds <= 0 ||
                    value.review.expiresInSeconds > 120 ||
                    value.targets.length !== saved.targetIds.length ||
                    value.targets.some(
                      (target, index) =>
                        target.serverId !== saved.targetIds[index] ||
                        !validSshEndpointPreview(target.endpoint) ||
                        (target.configuration != null &&
                          !validSshRuntimeConfiguration(target.configuration)),
                    )
                  )
                    throw new Error(t("Runbook changed. Refresh and review again."));
                  const now = Date.now();
                  setClock(now);
                  setReview({
                    value,
                    scope: requestedScope,
                    expiresAt: now + value.review.expiresInSeconds * 1000,
                  });
                })
              }
            >
              {t("Review execution")}
            </Button>
          </ModalActions>
        }
      >
        <div className="flex min-w-0 flex-col gap-3">
          <Text as="p" tone="muted">
            {t("Target")}: {server.name}
          </Text>
          {problem ? <InlineError details={problem.details}>{problem.title}</InlineError> : null}
          {intents.length ? (
            <Text
              as="section"
              size="caption"
              tone="inherit"
              aria-label={t("Pending execution reviews")}
              className="flex min-w-0 flex-col gap-2"
            >
              {intents.map((intent) => (
                <div key={intent.id} className="flex min-w-0 flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 break-all">
                    {profiles.find((item) => item.id === intent.automationId)?.name ??
                      intent.automationId}
                    <MetaLine
                      items={[
                        intent.trigger === "startup" ? t("After connection") : t("Scheduled"),
                        t("Pending review"),
                      ]}
                    />
                  </p>
                  <Button
                    disabled={busy || frozen}
                    disabledReason={
                      busy
                        ? t("Wait for the current action to finish.")
                        : frozen
                          ? t("Wait for the current run to finish.")
                          : undefined
                    }
                    onClick={() => {
                      const found = profiles.find((item) => item.id === intent.automationId);
                      if (!found || found.revision !== intent.revision) {
                        setProblem({ title: t("Runbook changed. Refresh and review again.") });
                        return;
                      }
                      setDraft(sshRunbookDraft(found));
                      setSelectedIntent(intent.id);
                      setReview(undefined);
                    }}
                  >
                    {t("Review")}
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void operation(async () => {
                        await dismissSshRunbookIntent(intent.id);
                        if (!mounted.current) return;
                        setIntents((items) => items.filter((item) => item.id !== intent.id));
                        if (selectedIntent === intent.id) {
                          setSelectedIntent(undefined);
                          setReview(undefined);
                        }
                      })
                    }
                  >
                    {t("Dismiss")}
                  </Button>
                </div>
              ))}
            </Text>
          ) : null}
          {runId ? (
            <Text
              as="section"
              size="caption"
              tone="inherit"
              aria-label={t("SSH execution status")}
              {...surfaceAttributes(
                { frame: "pane", edge: "top" },
                "flex min-w-0 flex-col gap-2 pbs-3",
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Disclosure size="sm" summary={t("Details")}>
                  <p className="min-w-0 break-all">
                    {t("Run ID")}: <Code>{runId}</Code>
                  </p>
                </Disclosure>
                <Button disabled={busy} onClick={() => void operation(() => refreshStatus(runId))}>
                  {t("Refresh status")}
                </Button>
              </div>
              {recovering && pendingStart?.runId === runId && onAbandon ? (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void operation(async () => {
                      const origin = pendingStart;
                      await abandonMissingSshRunbookStart(
                        origin.runId,
                        origin.automationId,
                        origin.revision,
                      );
                      if (!mounted.current || runRef.current !== origin.runId) return;
                      setPendingStart(undefined);
                      setStatus(undefined);
                      setReview(undefined);
                      onAbandon();
                    })
                  }
                >
                  {t("Abandon pending start")}
                </Button>
              ) : null}
              {recovering ? (
                <p role="status">
                  {t("Execution status is unknown. Refresh status before starting another run.")}
                </p>
              ) : null}
              {currentStatus?.targets.map((target) => (
                <div
                  key={target.serverId}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2"
                >
                  <p className="min-w-0 break-all">
                    {choices.find((item) => item.id === target.serverId)?.name ?? target.serverId}:{" "}
                    {RUN_STATE_BADGE[target.state] ? (
                      <StatusBadge status={RUN_STATE_BADGE[target.state]!} />
                    ) : (
                      {
                        exited: t("Exited"),
                        cancelled: t("Cancelled"),
                        unknown: t("Unknown"),
                      }[target.state as "exited" | "cancelled" | "unknown"]
                    )}
                    {target.exitCode != null ? ` (${target.exitCode})` : ""}
                  </p>
                  {target.reason ? (
                    <Text as="div" size="inherit" tone="muted" className="w-full min-w-0">
                      <p>{sshRunReasonMessage(target.reason)}</p>
                      <ErrorDetails
                        title={sshRunReasonMessage(target.reason)}
                        label={t("Technical details")}
                        detail={target.reason}
                      />
                    </Text>
                  ) : null}
                  {target.state === "queued" || target.state === "running" ? (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void operation(async () => {
                          await cancelSshRunbook(runId, target.serverId);
                          await refreshStatus(runId);
                        })
                      }
                    >
                      {t("Stop target")}
                    </Button>
                  ) : null}
                </div>
              ))}
              {recovering || sshRunActive(currentStatus) ? (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void operation(async () => {
                      await cancelSshRunbook(runId);
                      await refreshStatus(runId);
                    })
                  }
                >
                  {t("Stop run")}
                </Button>
              ) : null}
            </Text>
          ) : null}
          <SearchableSelect
            label={t("Runbook")}
            value={saved?.id ?? "new"}
            disabled={busy || frozen || loading}
            options={[
              { value: "new", label: t("New runbook") },
              ...profiles.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onChange={(id) => {
              setDraft(
                sshRunbookDraft(
                  profiles.find((item) => item.id === id),
                  server.id,
                ),
              );
              setSelectedIntent(undefined);
              setReview(undefined);
            }}
          />
          <FieldGroup variant="bare" disabled={busy || frozen}>
            <div className="flex min-w-0 flex-col gap-3">
              <TextField
                label={t("Runbook name")}
                value={draft.name}
                onChange={(event) => change({ name: event.target.value })}
              />
              <SearchableSelect
                multiple
                label={t("SSH targets")}
                value={draft.targetIds}
                onChange={(ids) =>
                  change({
                    targetIds: ids,
                    ...(draft.triggers
                      ? {
                          triggers: {
                            ...draft.triggers,
                            startupServerIds: draft.triggers.startupServerIds.filter((id) =>
                              ids.includes(id),
                            ),
                          },
                        }
                      : {}),
                  })
                }
                options={choices.map((item) => ({
                  value: item.id,
                  label: item.name,
                  description: sshEndpointPreview(usableSshEndpoint(item)!),
                }))}
              />
              <RadioGroup
                variant="inline"
                label={t("Runbook shell")}
                value={draft.shell}
                onValueChange={(shell) => change({ shell: shell as "posix" | "powershell" })}
                options={[
                  { value: "posix", label: "POSIX" },
                  { value: "powershell", label: "PowerShell" },
                ]}
              />
              <TextareaField
                label={t("SSH script")}
                value={draft.script}
                rows={5}
                spellCheck={false}
                onChange={(event) => change({ script: event.target.value })}
              />
              <div className="flex items-end gap-2">
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
                  <TextField
                    label={t("Concurrency")}
                    inputMode="numeric"
                    value={draft.concurrency}
                    onChange={(event) => change({ concurrency: event.target.value })}
                  />
                  <TextField
                    label={t("Timeout per target (seconds)")}
                    inputMode="numeric"
                    value={draft.timeoutSeconds}
                    onChange={(event) => change({ timeoutSeconds: event.target.value })}
                  />
                </div>
                <InfoPopover className="shrink-0">
                  <p>
                    {t(
                      "Choose up to 16 saved SSH targets, 1–4 concurrent processes and a 1–86400 second timeout. Scripts are saved definitions; keep secrets in the remote environment or a credential provider. Output is not captured. Saving never runs a script.",
                    )}
                  </p>
                </InfoPopover>
              </div>
              <Disclosure
                size="sm"
                summary={t("Runbook triggers")}
                summaryActions={
                  <InfoPopover>
                    <p>
                      {t(
                        "Triggers create pending reviews. Connecting, restoring or reaching a schedule never runs a script automatically.",
                      )}
                    </p>
                    <p>
                      {t(
                        "Automatic startup reviews require trusted shell integration. Use Review startup scripts for other terminals.",
                      )}
                    </p>
                  </InfoPopover>
                }
              >
                <div className="flex min-w-0 flex-col gap-3">
                  <TextField
                    label={t("Schedule interval (minutes)")}
                    inputMode="numeric"
                    value={draft.intervalMinutes ?? ""}
                    onChange={(event) => change({ intervalMinutes: event.target.value })}
                  />
                  <SearchableSelect
                    multiple
                    label={t("Review after connecting to")}
                    value={draft.triggers?.startupServerIds ?? []}
                    options={choices
                      .filter((item) => draft.targetIds.includes(item.id))
                      .map((item) => ({ value: item.id, label: item.name }))}
                    onChange={(ids) =>
                      change({ triggers: { ...draft.triggers, startupServerIds: ids } })
                    }
                  />
                  {saved?.triggers?.nextRunAt ? (
                    <p>
                      {t("Next review")}:{" "}
                      {formatDate(new Date(saved.triggers.nextRunAt), DATE_TIME)}
                    </p>
                  ) : null}
                </div>
              </Disclosure>
            </div>
          </FieldGroup>
          {activeReview ? (
            <Text
              as="section"
              size="caption"
              tone="inherit"
              aria-label={t("SSH execution review")}
              {...surfaceAttributes(
                { frame: "pane", edge: "top" },
                "flex min-w-0 flex-col gap-2 pbs-3",
              )}
            >
              <p>{selectedIntent ? t("Pending review") : t("Manual execution")}</p>
              <Text as="p" size="inherit" tone="inherit" weight="medium">
                {activeReview.value.profile.name} (r{activeReview.value.profile.revision})
              </Text>
              <MetaLine
                items={[
                  `${t("Concurrency")}: ${activeReview.value.profile.limits.concurrency}`,
                  `${t("Timeout per target (seconds)")}: ${activeReview.value.profile.limits.timeoutSeconds}`,
                ]}
              />
              <OutputBlock tone="inherit" scroll className="max-h-40 break-all">
                {activeReview.value.profile.script}
              </OutputBlock>
              {activeReview.value.targets.map((target) => (
                <div key={target.serverId} className="min-w-0">
                  <p className="break-all">
                    {choices.find((item) => item.id === target.serverId)?.name ?? target.serverId}:{" "}
                    {sshEndpointPreview(target.endpoint)}
                  </p>
                  {target.endpoint.httpProxy ? (
                    <p className="break-all">{sshProxyEndpointText(target.endpoint.httpProxy)}</p>
                  ) : null}
                  <Disclosure size="sm" summary={t("Connection details")}>
                    <DescriptionList size="sm">
                      {(
                        [
                          [t("Identity file"), target.endpoint.identityFile],
                          [t("Public SSH certificate file"), target.endpoint.certificateFile],
                        ] as const
                      ).map(([label, value]) => (
                        <DescriptionItem key={label} term={label}>
                          {value ?? t("Default")}
                        </DescriptionItem>
                      ))}
                      {target.endpoint.jumpPolicies?.map((hop, index) => (
                        <DescriptionItem
                          key={index}
                          term={
                            <>
                              {t("Jump host")} {index + 1}: {sshEndpointPreview(hop)}
                            </>
                          }
                        >
                          <MetaLine
                            items={[
                              `${t("Identity file")}: ${hop.identityFile ?? t("Default")}`,
                              `${t("Public SSH certificate file")}: ${hop.certificateFile ?? t("Default")}`,
                              `${t("Known hosts file")}: ${hop.knownHostsFile ?? t("Default")}`,
                            ]}
                          />
                        </DescriptionItem>
                      ))}
                      {target.endpoint.jumpHosts?.length || target.endpoint.jumpHost ? (
                        <DescriptionItem term={t("Jump host")}>
                          {(target.endpoint.jumpHosts ?? [target.endpoint.jumpHost!]).join(" → ")}
                        </DescriptionItem>
                      ) : null}
                      {Object.entries(target.configuration?.provenance ?? {}).map(
                        ([field, source]) => (
                          <DescriptionItem key={field} term={sshInheritedFieldLabel(field)}>
                            {sshProvenanceText(source)}
                          </DescriptionItem>
                        ),
                      )}
                    </DescriptionList>
                  </Disclosure>
                  {target.configuration?.environment.length ? (
                    <Disclosure size="sm" summary={t("Remote environment")}>
                      {target.configuration.environment.map((entry) => (
                        <p className="break-all" key={entry.name}>
                          <Code>
                            {entry.name}={entry.value}
                          </Code>
                        </p>
                      ))}
                    </Disclosure>
                  ) : null}
                </div>
              ))}
              <Text as="p" size="inherit" tone="muted">
                {t(
                  "This runs the saved script on every reviewed target. Approval expires shortly; no retry or reconnect runs it again.",
                )}
              </Text>
              <Button
                variant="primary"
                disabled={busy || frozen}
                disabledReason={frozen ? t("Wait for the current run to finish.") : undefined}
                onClick={() =>
                  void operation(async () => {
                    if (!activeReview || activeReview.expiresAt <= Date.now()) {
                      setReview(undefined);
                      return;
                    }
                    const value = activeReview.value,
                      id = crypto.randomUUID();
                    const proxyApprovals: {
                      serverId: string;
                      ticketId: string;
                    }[] = [];
                    let dispatched = false;
                    try {
                      for (const target of value.targets) {
                        if (!target.endpoint.httpProxy) continue;
                        const targetName = choices.find(
                          (item) => item.id === target.serverId,
                        )?.name;
                        const ticketId = await proxy.request({
                          connectionId: target.serverId,
                          endpoint: target.endpoint,
                          operation: {
                            kind: "runbook",
                            runId: id,
                            automationId: value.profile.id,
                            revision: value.profile.revision,
                            reviewDigest: value.review.digest,
                            serverId: target.serverId,
                          },
                          display: {
                            runbookName: value.profile.name,
                            ...(targetName ? { targetName } : {}),
                          },
                        });
                        if (ticketId) proxyApprovals.push({ serverId: target.serverId, ticketId });
                        if (
                          ticketId === null ||
                          !mounted.current ||
                          scopeRef.current !== scope ||
                          activeReview.expiresAt <= Date.now()
                        )
                          return;
                      }
                      setReview(undefined);
                      setStatus(undefined);
                      setPendingStart({
                        runId: id,
                        automationId: value.profile.id,
                        revision: value.profile.revision,
                      });
                      onRun(id);
                      // Retain this id before dispatch: an ambiguous response is recovered via status only.
                      dispatched = true;
                      const result = await startSshRunbook(
                        value.profile.id,
                        value.profile.revision,
                        value.review.reviewId,
                        id,
                        {
                          ...(selectedIntent ? { intentId: selectedIntent } : {}),
                          ...(proxyApprovals.length ? { proxyApprovals } : {}),
                        },
                      );
                      if (selectedIntent)
                        setIntents((items) => items.filter((item) => item.id !== selectedIntent));
                      if (mounted.current && runRef.current === id && result.runId === id)
                        setStatus(result);
                    } finally {
                      if (!dispatched)
                        await Promise.allSettled(
                          proxyApprovals.map((item) => revokeSshHttpProxyApproval(item.ticketId)),
                        );
                    }
                  })
                }
              >
                {t("Approve and run")}
              </Button>
            </Text>
          ) : review && !activeReview ? (
            <InlineMessage tone="warning">
              {t("Execution review expired or changed. Review again.")}
            </InlineMessage>
          ) : null}
        </div>
      </Modal>
      {proxy.dialog}
    </>
  );
}
