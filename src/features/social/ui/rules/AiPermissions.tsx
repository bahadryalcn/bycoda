import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Select } from "../../../../shared/ui/Select";
import { Group, Row } from "../../../../shared/ui/settings";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Text } from "../../../../shared/ui/Text";
import type { HostProject } from "../../../connections/public/protocol";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { AutonomyAction, AutonomyLevel, AutonomyPolicy } from "../../model/autonomy";
import type { SocialClient } from "../../model/socialClient";
import { aiLevelsSummary, levelText, parseDailyLimit } from "../accounts/accountsModel";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { AiSettings } from "../library/AiSettings";
import { AccountAccess } from "./AccountAccess";
import { AccessDialog } from "./AccessDialog";
import {
  aiActionLabel,
  aiSubjects,
  allowAccess,
  changeLevel,
  dailyLimit,
  levelChoices,
  limitsText,
  MAIN_ACTIONS,
  MORE_ACTIONS,
  offersForAccess,
  offersForLevel,
  powerlessSubjects,
  saveFailureText,
  savePolicies,
  sharedValue,
  shownLevel,
  subjectsFor,
  type AccessGrant,
  type AccessOffer,
  type AiSubject,
  type SaveOutcome,
} from "./aiPermissionModel";
import { WorkingHours } from "./WorkingHours";
import { aiLevelKey, useAiLevels, type RulesData } from "./useRules";

type Notice = { text: string; details?: string; failed?: boolean };
/** A change that waits until the owner chose which projects get the access. */
type Asking = {
  title: string;
  offers: AccessOffer[];
  save: (grants: readonly AccessGrant[]) => void;
};

/**
 * What AI may do on its own: a level per action for every account at once or for one, the projects
 * and assistant that may use an account, and the AI model. Each choice is saved at once.
 */
export function AiPermissions({
  client,
  machineId,
  data,
  projects,
  projectId,
  accountId,
  active,
  disabledReason,
  onAccount,
  onConnect,
}: {
  client: SocialClient;
  machineId: string;
  data: RulesData;
  projects: readonly HostProject[];
  projectId?: string;
  accountId?: string;
  active: boolean;
  disabledReason?: string;
  onAccount: (accountId: string) => void;
  onConnect: () => void;
}) {
  const cache = useQueryClient();
  const every = aiSubjects(data.accounts, data.emails);
  const { levels, error, loading } = useAiLevels(client, every, active);
  const chosen = every.filter((subject) => subject.id === accountId);
  const subjects = chosen.length ? chosen : every;
  // A notice belongs to the accounts it was saved for, so another choice of account hides it.
  const [stored, setStored] = useState<Notice & { accountId?: string }>();
  const notice = stored?.accountId === accountId ? stored : undefined;
  const setNotice = (next: Notice | undefined) => setStored(next && { ...next, accountId });
  const [asking, setAsking] = useState<Asking>();
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The change was not saved. Try again."),
  );
  const store = (policies: readonly AutonomyPolicy[]) => {
    for (const policy of policies) cache.setQueryData(aiLevelKey(client, policy.accountId), policy);
    void data.reload();
  };
  /** Runs one change for several accounts and says what was saved. False when any part was not. */
  const save = async (key: string, work: () => Promise<SaveOutcome>): Promise<boolean> => {
    setNotice(undefined);
    const outcome = await write(key, work);
    if (!outcome) return false;
    store(outcome.policies);
    const [failure] = outcome.failed;
    if (failure)
      setNotice({
        failed: true,
        text: saveFailureText(outcome),
        details: presentRemoteError(failure.error, { explicit: true }),
      });
    else if (outcome.unused.length)
      setNotice({
        failed: true,
        text: t("Saved, but no project uses {p0} yet, so AI has nothing to do there.", {
          p0: outcome.unused.join(", "),
        }),
      });
    else if (outcome.granted.length)
      setNotice({
        text: t("Saved. Its project may now do this on {p0}.", {
          p0: outcome.granted.join(", "),
        }),
      });
    return !failure;
  };
  const scope = { projectId, projectIds: projects.map((project) => project.id) };
  /** Access for the only possible project goes along; between several the owner chooses first. */
  const withAccess = (change: Asking) => {
    if (change.offers.some(({ options }) => options.length > 1)) setAsking(change);
    else change.save(change.offers.flatMap(({ options }) => options));
  };
  const setLevel = (action: AutonomyAction, level: AutonomyLevel) => {
    const targets = subjectsFor(action, subjects);
    withAccess({
      title: t("{p0}: {p1}", { p0: aiActionLabel(action), p1: levelText(level) }),
      offers: offersForLevel(targets, levels, action, level, scope),
      save: (grants) =>
        void save(action, () => changeLevel(client.request, targets, action, level, grants)).catch(
          () => undefined,
        ),
    });
  };
  const setLimit = (action: AutonomyAction, limit: number) =>
    save(`${action}:limit`, () =>
      savePolicies(client.request, subjectsFor(action, subjects), {
        limits: { [action]: limit },
      }),
    );

  const aiSettings = (
    <AiSettings
      client={client}
      machineId={machineId}
      policies={data.policies}
      accounts={data.accounts}
      hostOnline={!disabledReason}
      onChanged={() => void data.reload()}
    />
  );
  const failures = data.failures.map((failure) => (
    <InlineError
      key={failure.text}
      details={failure.details}
      retry={{ onRetry: data.retry, label: t("Try again") }}
    >
      {failure.text}
    </InlineError>
  ));
  if (!every.length || (loading && !Object.values(levels).some(Boolean)))
    return (every.length ? loading : data.loading) ? (
      <Skeleton
        delay={false}
        label={t("Loading…")}
        placeholder={<SkeletonList lines={1} rows={5} trailing="control" framed seed={3} />}
      />
    ) : (
      <div className="flex min-w-0 flex-col gap-(--space-5)">
        {failures}
        {data.snapshot ? (
          <>
            <EmptyState
              context="page"
              title={t("Connect an account first")}
              description={t("Then you choose what AI may do with it.")}
              action={{
                label: t("Connect account"),
                variant: "primary",
                onClick: onConnect,
              }}
            />
            {aiSettings}
          </>
        ) : null}
      </div>
    );

  const actionRow = (action: AutonomyAction) => {
    const targets = subjectsFor(action, subjects);
    if (!targets.length) return null;
    const level = sharedValue(targets, levels, (policy) => shownLevel(policy, action));
    const limit = sharedValue(targets, levels, (policy) => dailyLimit(policy, action));
    const powerless = powerlessSubjects(action, targets, levels, projectId);
    const offers = offersForAccess(powerless, levels, action, scope);
    const busy = is(action);
    const note = [
      action === "reply" ? t("A rule that answers by itself does so at every level.") : "",
      level === "autonomous" && limit === "mixed" ? limitsText(targets, levels, action) : "",
    ];
    return (
      <Row
        key={action}
        label={aiActionLabel(action)}
        controlWidth={level === "autonomous" ? "wide" : undefined}
        description={note.filter(Boolean).join(" ") || undefined}
        feedback={
          powerless.length && !busy ? (
            <InlineMessage
              tone="warning"
              live="off"
              action={
                offers.length
                  ? {
                      label: t("Allow it"),
                      disabled: !!disabledReason,
                      onClick: () =>
                        withAccess({
                          title: aiActionLabel(action),
                          offers,
                          save: (grants) =>
                            void save(action, () =>
                              allowAccess(client.request, offers, grants),
                            ).catch(() => undefined),
                        }),
                    }
                  : undefined
              }
            >
              {t("No project may do this on {p0} yet.", {
                p0: powerless.map((subject) => subject.name).join(", "),
              })}
            </InlineMessage>
          ) : null
        }
      >
        <span className="inline-flex max-w-full flex-wrap items-center justify-end gap-(--space-3)">
          {busy ? (
            <LoadingText>{t("Saving…")}</LoadingText>
          ) : level === "autonomous" ? (
            <DailyLimit
              key={`${subjects.map((subject) => subject.id).join()}:${String(limit)}`}
              action={action}
              value={limit}
              disabled={!!disabledReason || is(`${action}:limit`)}
              onSave={(next) => setLimit(action, next)}
            />
          ) : null}
          <Select
            label={aiActionLabel(action)}
            hideLabel
            value={level ?? "unread"}
            disabled={!!disabledReason || busy || level === undefined}
            options={[
              ...(level === undefined ? [{ value: "unread", label: t("Loading…") }] : []),
              ...(level === "mixed" ? [{ value: "mixed", label: t("Mixed (levels)") }] : []),
              ...levelChoices(action).map((value) => ({ value, label: levelText(value) })),
            ]}
            onValueChange={(next) => {
              if (next !== "mixed" && next !== "unread") setLevel(action, next as AutonomyLevel);
            }}
          />
        </span>
      </Row>
    );
  };
  const more = MORE_ACTIONS.filter((action) => subjectsFor(action, subjects).length);
  const moreText = more
    .map((action) => {
      const level = sharedValue(subjectsFor(action, subjects), levels, (policy) =>
        shownLevel(policy, action),
      );
      return level
        ? `${aiActionLabel(action)}: ${level === "mixed" ? t("Mixed (levels)") : levelText(level)}`
        : undefined;
    })
    .filter(Boolean)
    .join(" · ");
  const actsAlone = subjects.some(({ id }) =>
    Object.values(levels[id]?.levels ?? {}).includes("autonomous"),
  );
  const [single] = chosen;

  return (
    <div className="flex min-w-0 flex-col gap-(--ui-space-6)">
      {failures}
      {error ? (
        <InlineError
          details={presentRemoteError(error, { explicit: true })}
          retry={{ onRetry: () => void data.reload(), label: t("Try again") }}
        >
          {t("What AI may do could not be read for every account.")}
        </InlineError>
      ) : null}
      {/* Groups that are siblings bring their own space between them. */}
      <div className="flex min-w-0 flex-col">
        <Group
          title={single ? single.name : t("All accounts")}
          info={t("Platform limits, opt-outs and working hours apply at every level.")}
          feedback={
            failureTitle ? (
              <InlineError details={details}>{failureTitle}</InlineError>
            ) : notice?.failed ? (
              <InlineError details={notice.details}>{notice.text}</InlineError>
            ) : notice ? (
              <InlineMessage tone="success">{notice.text}</InlineMessage>
            ) : null
          }
        >
          {MAIN_ACTIONS.map(actionRow)}
          {more.length ? (
            <Disclosure
              variant="row"
              summary={
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-(--space-2)">
                  <span>{t("More")}</span>
                  <Text as="span" size="caption" tone="muted">
                    {moreText}
                  </Text>
                </span>
              }
            >
              {more.map(actionRow)}
            </Disclosure>
          ) : null}
          {actsAlone ? (
            <WorkingHours
              key={subjects.map((subject) => subject.id).join()}
              client={client}
              subjects={subjects}
              levels={levels}
              disabledReason={disabledReason}
              onSaved={store}
            />
          ) : null}
        </Group>
        {single?.account ? (
          <AccountAccess
            key={single.id}
            client={client}
            account={single.account}
            projects={projects}
            disabledReason={disabledReason}
            onChanged={data.reload}
          />
        ) : !single && every.length > 1 ? (
          <Group title={t("Account by account")}>
            {every.map((subject) => (
              <Row
                key={subject.id}
                label={subject.name}
                description={subjectSummary(subject, levels[subject.id])}
              >
                <Button variant="secondary" size="sm" onClick={() => onAccount(subject.id)}>
                  {t("Change")}
                </Button>
              </Row>
            ))}
          </Group>
        ) : null}
      </div>
      {aiSettings}
      {asking ? (
        <AccessDialog
          title={asking.title}
          offers={asking.offers}
          projects={projects}
          onSave={(grants) => {
            setAsking(undefined);
            asking.save(grants);
          }}
          onClose={() => setAsking(undefined)}
        />
      ) : null}
    </div>
  );
}

function subjectSummary(
  subject: AiSubject,
  policy: AutonomyPolicy | undefined,
): string | undefined {
  if (!policy) return undefined;
  return subject.account
    ? aiLevelsSummary(policy.levels)
    : t("Email: {p0}", { p0: levelText(shownLevel(policy, "email")) });
}

/** The most AI does by itself in a day. Saved when the field is left; a refused save shows the stored one. */
function DailyLimit({
  action,
  value,
  disabled,
  onSave,
}: {
  action: AutonomyAction;
  value: number | "mixed" | undefined;
  disabled: boolean;
  /** False when the limit was not saved on every account. */
  onSave: (limit: number) => Promise<boolean>;
}) {
  const stored = typeof value === "number" ? String(value) : "";
  const [draft, setDraft] = useState(stored);
  const parsed = parseDailyLimit(draft);
  const save = () => {
    if (!parsed.ok || parsed.value === undefined) {
      setDraft(stored);
      return;
    }
    if (String(parsed.value) !== stored)
      void onSave(parsed.value)
        .catch(() => false)
        .then((saved) => {
          if (!saved) setDraft(stored);
        });
  };
  return (
    <span
      className={`inline-flex items-center gap-(--space-2) ${value === "mixed" ? "w-48" : "w-36"}`}
    >
      <NumberField
        label={t("{p0}: most a day", { p0: aiActionLabel(action) })}
        hideLabel
        min={0}
        max={1_000_000}
        value={draft}
        placeholder={value === "mixed" ? t("Mixed (levels)") : formatNumber(0)}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <Text as="span" size="secondary" tone="muted" className="shrink-0">
        {t("a day")}
      </Text>
    </span>
  );
}
