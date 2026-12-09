import { describeRemoteError } from "../../connections/public/remoteFailure";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { useEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Heading } from "../../../shared/ui/Heading";
import { Badge } from "../../../shared/ui/Badge";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Switch } from "../../../shared/ui/Switch";
import { RefreshCw, Settings, Square } from "../../../shared/ui/icons";
import { Row } from "../../../shared/ui/settings";
import type { ManualProject, ManualSupervisionController } from "../model/assistantManual";
import styles from "./AssistantView.module.css";
import panelStyles from "./ManualSessionSupervision.module.css";
import sessionStyles from "./AssistantSessions.module.css";
import { InlineError } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";

/** The translated reason the Host gives for a conversation that cannot be supervised. */
function ineligibleReason(reason: string | undefined): string {
  switch (reason) {
    case "This conversation belongs to an assistant job.":
      return t("This conversation belongs to an assistant job.");
    case "This conversation is an internal orchestration worker.":
      return t("This conversation is an internal orchestration worker.");
    case "This conversation is a canonical Crew coordinator.":
      return t("This conversation is a canonical Crew coordinator.");
    case "This conversation has a canonical task, planner, review, automation, steward or Crew owner.":
      return t(
        "This conversation has a canonical task, planner, review, automation, steward or Crew owner.",
      );
    case "This conversation retains a canonical unattended-run author.":
      return t("This conversation retains a canonical unattended-run author.");
    default:
      return t("This conversation is not eligible for supervision.");
  }
}

/** Refresh as a quiet icon action; its tooltip is the only label, so it adds no visible text. */
function RefreshIcon({
  onClick,
  loading,
  disabled,
}: {
  onClick: () => void;
  loading?: boolean;
  disabled?: boolean;
}) {
  const waiting = disabled && !loading;
  return (
    <Button
      iconOnly
      variant="ghost"
      label={t("Refresh")}
      loading={loading}
      disabled={disabled}
      disabledReason={waiting ? t("Wait for the current action to finish.") : undefined}
      onClick={onClick}
    >
      <RefreshCw className="icon-sm" aria-hidden="true" />
    </Button>
  );
}

export function ManualSessionSupervision({
  controller,
  projects,
  settings = false,
  query = "",
  environmentId,
  onSettings,
  onOpenSession,
  onDraftStateChange,
  saveRef,
}: {
  controller: ManualSupervisionController;
  projects: readonly ManualProject[];
  settings?: boolean;
  query?: string;
  environmentId?: string;
  onSettings?: () => void;
  onOpenSession?: (id: string, environmentId?: string) => void | Promise<void>;
  onDraftStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
  /** Settings shell's single Save: receives the save routine, which throws on failure. */
  saveRef?: { current: (() => Promise<void>) | null };
}) {
  const { data, pending, stopping, problem, chief } = controller;
  const visible = projects.filter((project) => project.id);
  const projectIds = new Set(visible.map((project) => project.id!));
  const [selected, setSelected] = useState<string[]>(
    () => data?.policy.projectIds.filter((id) => projectIds.has(id)) ?? [],
  );
  const dirty = useRef(false);
  const editVersion = useRef<number | null>(null);
  // With saveRef the supervision switch is a draft too, so the shell's one Save applies it.
  const [draftEnabled, setDraftEnabled] = useState<boolean | null>(null);
  const draftMode = settings && !!saveRef;
  const [opening, setOpening] = useState("");
  const [openProblem, setOpenProblem] = useState<{ message: string; details?: string } | null>(
    null,
  );
  const navigation = useRef(0);
  useEffect(
    () => () => {
      navigation.current++;
    },
    [],
  );
  useEffect(() => {
    if (data && !dirty.current)
      setSelected(data.policy.projectIds.filter((id) => projectIds.has(id)));
  }, [data?.policy.version, projects]);
  useEffect(() => {
    onDraftStateChange?.({
      dirty: dirty.current,
      pending: !!pending || stopping,
    });
  }, [onDraftStateChange, selected, draftEnabled, pending, stopping, data?.policy.version]);
  const selectedVisible = selected.filter((id) => projectIds.has(id));
  const scopeChanged =
    dirty.current && editVersion.current !== null && data?.policy.version !== editVersion.current;
  const enabled = data?.policy.enabled === true;
  const shownEnabled = draftEnabled ?? enabled;
  const grants = (data?.grants ?? []).filter(
    (grant) => grant.active && projectIds.has(grant.source.projectId),
  );
  const candidates = (data?.candidates ?? []).filter((candidate) =>
    projectIds.has(candidate.projectId),
  );
  const matching = (title: string) =>
    !query.trim() || title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  // The Turn off button carries the pending state; the badge keeps the last known state meanwhile.
  const status = problem
    ? t("Unknown")
    : !data && pending
      ? t("Loading…")
      : !data
        ? t("Unknown")
        : enabled
          ? t("Enabled")
          : t("Off");
  const supervising = !problem && !!data && enabled;
  function markDirty() {
    if (!dirty.current) editVersion.current = data?.policy.version ?? null;
    dirty.current = true;
  }
  async function commit(next: boolean) {
    if (await controller.save(next, selectedVisible, editVersion.current ?? data?.policy.version)) {
      dirty.current = false;
      editVersion.current = null;
      setDraftEnabled(null);
      return true;
    }
    return false;
  }
  useEffect(() => {
    if (!saveRef) return;
    saveRef.current = async () => {
      if (!dirty.current) return;
      if (!(await commit(shownEnabled)))
        throw new Error(
          t("Manual supervision was not saved. Check the message above and try again."),
        );
    };
  });
  useEffect(
    () => () => {
      if (saveRef) saveRef.current = null;
    },
    [saveRef],
  );
  async function open(sessionId: string) {
    if (opening || !onOpenSession) return;
    const generation = ++navigation.current;
    setOpening(sessionId);
    setOpenProblem(null);
    try {
      if (environmentId) await onOpenSession(sessionId, environmentId);
      else await onOpenSession(sessionId);
    } catch (cause) {
      if (generation === navigation.current) setOpenProblem(describeRemoteError(cause));
    } finally {
      if (generation === navigation.current) setOpening("");
    }
  }
  // The controller's request runner reports its own failures in `problem`.
  const reload = () => void controller.refresh();
  const off = data && (enabled || (pending && pending !== "list") || stopping) && (
    <Button
      iconOnly={settings}
      label={t("Turn off supervision")}
      size="sm"
      startIcon={<Square className="icon-sm" />}
      loading={stopping}
      loadingLabel={t("Turning off…")}
      onClick={() => void controller.off()}
    >
      {settings ? undefined : t("Turn off supervision")}
    </Button>
  );
  const idle =
    !settings &&
    data &&
    !enabled &&
    !grants.length &&
    !problem &&
    (!pending || pending === "list") &&
    !stopping;
  if (idle)
    return (
      <section
        {...surfaceAttributes(
          { variant: "card", frame: "card", radius: "card" },
          sessionStyles.frame,
        )}
        aria-label={t("Manual session supervision")}
      >
        <div className={sessionStyles.statusRow}>
          <div className={sessionStyles.statusText}>
            <div className={sessionStyles.titleGroup}>
              <Heading size="item" level={2}>
                {t("Manual session supervision")}
              </Heading>
              <Badge size="sm">{t("Off")}</Badge>
            </div>
            <Text as="p" leading="normal" className={sessionStyles.description}>
              {t("Only enrolled conversations in selected projects are supervised.")}
            </Text>
          </div>
          <div className={sessionStyles.actions}>
            {onSettings && (
              <Button startIcon={<Settings className="icon-sm" />} onClick={onSettings}>
                {t("Settings")}
              </Button>
            )}
            <RefreshIcon loading={pending === "list"} disabled={!!pending} onClick={reload} />
          </div>
        </div>
      </section>
    );
  const refresh = settings ? (
    <Button
      startIcon={<RefreshCw className="icon-sm" />}
      loading={pending === "list" && Boolean(data)}
      disabled={!!pending || stopping}
      disabledReason={pending !== "list" ? t("Wait for the current action to finish.") : undefined}
      onClick={reload}
    >
      {t("Refresh")}
    </Button>
  ) : (
    <RefreshIcon
      loading={pending === "list" && Boolean(data)}
      disabled={!!pending || stopping}
      onClick={reload}
    />
  );
  const blockedReason =
    pending || stopping
      ? t("Wait for the current action to finish.")
      : !chief
        ? t("Manual session supervision needs a work mode that runs jobs.")
        : t("Manual supervision state is unavailable. Refresh to retry.");
  const chiefNotice = !chief
    ? t("Manual session supervision needs a work mode that runs jobs.")
    : "";
  // Settings rows are direct children of the dialog's group so the shared row layout applies.
  if (settings)
    return (
      <>
        <Row
          label={t("Supervise my conversations")}
          description={t("Only enrolled conversations in selected projects are supervised.")}
        >
          {off}
          {!draftMode && refresh}
          <Switch
            aria-label={t("Supervise my conversations")}
            checked={shownEnabled}
            disabled={stopping || (!shownEnabled && (!!pending || !chief || !data))}
            onCheckedChange={(value) => {
              if (draftMode) {
                markDirty();
                setDraftEnabled(value);
              } else if (value) void commit(true);
              else void controller.off();
            }}
          />
        </Row>
        <div
          {...surfaceAttributes({ frame: "pane", edge: "responsive-start" }, panelStyles.notices)}
        >
          <LiveText
            size="caption"
            tone="secondary"
            leading="inherit"
            className={styles.muted}
            text={chiefNotice}
          />
          {problem && (
            <InlineError className={styles.error} details={problem.details}>
              {problem.message}
            </InlineError>
          )}
          {!data ? (
            pending ? (
              <LoadingText size="caption" delay={false} className={styles.muted}>
                {t("Loading…")}
              </LoadingText>
            ) : (
              <InlineError text={{ size: "caption" }}>
                {t("Manual supervision state is unavailable. Refresh to retry.")}
              </InlineError>
            )
          ) : null}
          <LiveText
            size="caption"
            tone="secondary"
            leading="inherit"
            className={styles.muted}
            text={scopeChanged ? t("Project scope changed. Your unsaved selection is kept.") : ""}
          />
          <LiveText
            size="caption"
            tone="secondary"
            leading="inherit"
            className={styles.muted}
            text={
              !visible.length
                ? t("No visible projects are available. Add or unlock a project to select it.")
                : ""
            }
          />
        </div>
        <Row
          label={t("Selected projects")}
          description={t(
            "Saving project scope does not enroll conversations. Choose each conversation in Sessions.",
          )}
          stacked
          feedback={
            scopeChanged ? (
              <Button
                onClick={() => {
                  dirty.current = false;
                  editVersion.current = null;
                  setDraftEnabled(null);
                  setSelected(data?.policy.projectIds.filter((id) => projectIds.has(id)) ?? []);
                }}
              >
                {t("Reload saved scope")}
              </Button>
            ) : undefined
          }
        >
          <div className={panelStyles.picker}>
            <SearchableSelect
              hideLabel
              multiple
              label={t("Selected projects")}
              searchPlaceholder={t("Search projects…")}
              noOptionsLabel={t("No visible projects are available.")}
              value={selectedVisible}
              options={visible.map((project) => ({
                value: project.id!,
                label: project.name,
                description: project.path,
                keywords: project.id,
              }))}
              showSelectedValues
              disabled={!!pending || stopping || !chief || !data || !shownEnabled}
              onChange={(projectIds) => {
                markDirty();
                setSelected(projectIds);
              }}
              footer={({ close }) => (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={selectedVisible.length === visible.length}
                  disabledReason={t("All projects are already selected.")}
                  onClick={() => {
                    markDirty();
                    setSelected(visible.map((project) => project.id!));
                    close();
                  }}
                >
                  {t("Select all projects")}
                </Button>
              )}
            />
          </div>
        </Row>
        {!saveRef && (
          <div
            {...surfaceAttributes({ frame: "pane", edge: "block-start" }, panelStyles.footerAction)}
          >
            {/* The "Selected projects" row above already says that saving does not enroll. */}
            <Button
              loading={pending === "policy"}
              disabled={!!pending || stopping || !chief || !data}
              disabledReason={blockedReason}
              onClick={() => void commit(enabled)}
            >
              {t("Save project scope")}
            </Button>
          </div>
        )}
      </>
    );
  return (
    <section
      {...surfaceAttributes(
        { variant: "card", frame: "card", radius: "card" },
        sessionStyles.frame,
      )}
      aria-label={t("Manual session supervision")}
    >
      <div className={sessionStyles.statusRow}>
        <div className={sessionStyles.statusText}>
          <div className={sessionStyles.titleGroup}>
            <Heading size="item" level={2}>
              {t("Manual session supervision")}
            </Heading>
            {!data && pending ? null : (
              <Badge size="sm" tone={supervising ? "success" : "neutral"}>
                {status}
              </Badge>
            )}
          </div>
          <Text as="p" leading="normal" className={sessionStyles.description}>
            {t("Only enrolled conversations in selected projects are supervised.")}
          </Text>
        </div>
        <div className={sessionStyles.actions}>
          {onSettings && (
            <Button startIcon={<Settings className="icon-sm" />} onClick={onSettings}>
              {t("Choose projects in Settings")}
            </Button>
          )}
          {off}
          {refresh}
        </div>
      </div>
      <LiveText
        size="caption"
        tone="secondary"
        leading="inherit"
        className={styles.muted}
        text={chiefNotice}
      />
      {problem && (
        <InlineError className={styles.error} details={problem.details}>
          {problem.message}
        </InlineError>
      )}
      {!data ? (
        pending ? (
          <LoadingText size="caption" delay={false} className={styles.muted}>
            {t("Loading…")}
          </LoadingText>
        ) : (
          <InlineError text={{ size: "caption" }}>
            {t("Manual supervision state is unavailable. Refresh to retry.")}
          </InlineError>
        )
      ) : null}
      <LiveText
        size="caption"
        tone="secondary"
        leading="inherit"
        className={styles.muted}
        text={data && !enabled ? t("Manual session supervision is off.") : ""}
      />
      {grants
        .filter((grant) =>
          matching(
            grant.title ||
              candidates.find((candidate) => candidate.sessionId === grant.sessionId)?.title ||
              "",
          ),
        )
        .map((grant) => {
          const candidate = candidates.find((value) => value.sessionId === grant.sessionId);
          const title = grant.title || candidate?.title || t("Enrolled conversation");
          const effective =
            enabled && chief && data?.policy.projectIds.includes(grant.source.projectId);
          return (
            <div
              {...surfaceAttributes({ frame: "pane", edge: "block-end" }, panelStyles.row)}
              key={grant.id}
            >
              <div className={panelStyles.rowText}>
                <Text as="strong" size="body" tone="inherit" weight="medium" leading="inherit">
                  {title}
                </Text>
                <Text as="p" leading="inherit">
                  {visible.find((project) => project.id === grant.source.projectId)?.name}
                </Text>
                <Text
                  as="span"
                  size="caption"
                  tone="secondary"
                  leading="inherit"
                  className={styles.muted}
                >
                  {effective ? t("Enrollment saved") : t("Supervision paused")}
                </Text>
                <LiveText
                  size="caption"
                  tone="secondary"
                  leading="inherit"
                  className={styles.muted}
                  text={
                    candidate?.enrolledSourceChanged
                      ? t("Execution changed. Enroll again to supervise this source.")
                      : ""
                  }
                />
                {candidate && !candidate.eligible && (
                  <Text
                    as="p"
                    size="caption"
                    tone="secondary"
                    leading="inherit"
                    className={styles.muted}
                  >
                    {ineligibleReason(candidate.reason)}
                  </Text>
                )}
              </div>
              {onOpenSession && (
                <Button
                  disabled={!!opening}
                  disabledReason={t("Wait for the current action to finish.")}
                  loading={opening === grant.sessionId}
                  onClick={() => void open(grant.sessionId)}
                >
                  {t("Open session")}
                </Button>
              )}
              {candidate?.enrolledSourceChanged && (
                <Button
                  loading={pending === `enroll:${candidate.sessionId}`}
                  disabled={!!pending || stopping || !effective || !candidate.eligible}
                  disabledReason={
                    pending || stopping
                      ? t("Wait for the current action to finish.")
                      : !candidate.eligible
                        ? ineligibleReason(candidate.reason)
                        : t("Supervision is paused for this project.")
                  }
                  onClick={() => void controller.enroll(candidate)}
                >
                  {t("Enroll again")}
                </Button>
              )}
              <Button
                loading={pending === `revoke:${grant.id}`}
                disabled={!!pending || stopping}
                disabledReason={t("Wait for the current action to finish.")}
                onClick={() => void controller.revoke(grant)}
              >
                {t("Revoke supervision")}
              </Button>
            </div>
          );
        })}
      {candidates
        .filter(
          (candidate) =>
            !grants.some((grant) => grant.sessionId === candidate.sessionId) &&
            matching(candidate.title),
        )
        .map((candidate) => {
          const inScope = data?.policy.projectIds.includes(candidate.projectId);
          return (
            <div
              {...surfaceAttributes({ frame: "pane", edge: "block-end" }, panelStyles.row)}
              key={candidate.sessionId}
            >
              <div className={panelStyles.rowText}>
                <Text as="strong" size="body" tone="inherit" weight="medium" leading="inherit">
                  {candidate.title || t("Untitled session")}
                </Text>
                <Text as="p" leading="inherit">
                  {visible.find((project) => project.id === candidate.projectId)?.name}
                </Text>
                {!candidate.eligible && (
                  <Text
                    as="p"
                    size="caption"
                    tone="secondary"
                    leading="inherit"
                    className={styles.muted}
                  >
                    {ineligibleReason(candidate.reason)}
                  </Text>
                )}
                {candidate.eligible && !inScope && (
                  <Text
                    as="p"
                    size="caption"
                    tone="secondary"
                    leading="inherit"
                    className={styles.muted}
                  >
                    {t("Select this project in Settings before enrolling.")}
                  </Text>
                )}
              </div>
              <Button
                loading={pending === `enroll:${candidate.sessionId}`}
                disabled={
                  !!pending || stopping || !enabled || !chief || !inScope || !candidate.eligible
                }
                disabledReason={
                  pending || stopping
                    ? t("Wait for the current action to finish.")
                    : !candidate.eligible
                      ? ineligibleReason(candidate.reason)
                      : !chief
                        ? t("Manual session supervision needs a work mode that runs jobs.")
                        : !enabled
                          ? t("Manual session supervision is off.")
                          : t("Select this project in Settings before enrolling.")
                }
                onClick={() => void controller.enroll(candidate)}
              >
                {t("Enroll conversation")}
              </Button>
            </div>
          );
        })}
      {data && !grants.length && !candidates.length && (
        <EmptyState
          size="inline"
          kind="empty"
          inset="panel"
          description={t("No visible conversations are available for enrollment.")}
        />
      )}
      {openProblem && (
        <InlineError className={styles.error} details={openProblem.details}>
          {openProblem.message}
        </InlineError>
      )}
    </section>
  );
}
