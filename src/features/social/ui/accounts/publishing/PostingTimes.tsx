import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatNumber, getLocale, t } from "../../../../../shared/i18n";
import { Badge } from "../../../../../shared/ui/Badge";
import { Button } from "../../../../../shared/ui/Button";
import { Checkbox } from "../../../../../shared/ui/Checkbox";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { Heading } from "../../../../../shared/ui/Heading";
import { Plus, Trash2 } from "../../../../../shared/ui/icons";
import { InfoTooltip } from "../../../../../shared/ui/InfoPopover";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../../shared/ui/LoadingText";
import { SearchableSelect } from "../../../../../shared/ui/SearchableSelect";
import { Skeleton } from "../../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../../shared/ui/SkeletonList";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { TimePicker } from "../../../../../shared/ui/TimePicker";
import type { BestTimesResult, PostingSlots } from "../../../model/publishingKit";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { invalidateKit } from "../../common/kitCache";
import { kitErrorText, kitKey } from "../../content/useContentKit";
import { accountBlockedReason } from "../blockedReason";
import { useAccountWrite } from "../useAccountWrite";
import {
  ALL_DAYS,
  bestTimeLabel,
  draftFrom,
  hasBestTime,
  isoWeekdays,
  MAX_POSTING_TIMES,
  missingPostsText,
  postingTimesInput,
  timeZoneChoices,
  withBestTime,
  type PostingDraft,
} from "./postingTimesModel";

export type PostingTimesProps = {
  client: SocialClient;
  account: SocialAccount;
  disabled: boolean;
};

/**
 * The weekly times one account posts at. The editor and the calendar take the next free one.
 * Unsaved changes stay when a save fails or the times are read again.
 */
export function PostingTimes({ client, account, disabled }: PostingTimesProps) {
  const cache = useQueryClient();
  const key = [...kitKey(client, "slots.list"), account.id];
  const times = useQuery({
    queryKey: key,
    queryFn: async () => {
      const list = await client.request<PostingSlots[]>("slots.list", { accountIds: [account.id] });
      const own = list.find((item) => item.accountId === account.id);
      if (!own) throw new Error("The Host returned no posting times for this account.");
      return own;
    },
  });
  const [edit, setEdit] = useState<PostingDraft>();
  const [formMessage, setFormMessage] = useState("");
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The posting times could not be saved. Try again."),
  );
  const confirmation = useConfirm();

  const saved = times.data;
  if (!saved)
    return (
      <section
        {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "social-card")}
        aria-label={t("Posting times")}
      >
        {times.isError ? (
          <InlineError
            details={kitErrorText(times.error)}
            retry={{ onRetry: () => void times.refetch(), pending: times.isFetching }}
          >
            {t("The posting times could not be read.")}
          </InlineError>
        ) : (
          <Skeleton
            delay={false}
            label={t("Loading…")}
            placeholder={<SkeletonList lines={1} rows={3} trailing="control" seed={5} />}
          />
        )}
      </section>
    );

  const draft = edit ?? draftFrom(saved);
  const built = postingTimesInput(account.id, draft);
  const stored = postingTimesInput(account.id, draftFrom(saved));
  const changed =
    !built.ok || !stored.ok || JSON.stringify(built.input) !== JSON.stringify(stored.input);
  const locked = disabled || is("slots");
  const lockedReason = locked ? accountBlockedReason(disabled) : undefined;
  const change = (next: PostingDraft) => {
    setEdit(next);
    setFormMessage("");
  };
  const changeRow = (id: string, patch: Partial<PostingDraft["rows"][number]>) =>
    change({
      ...draft,
      rows: draft.rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    });
  const accept = (result: PostingSlots) => {
    cache.setQueryData(key, result);
    setEdit(undefined);
    setFormMessage("");
    invalidateKit(cache, client);
  };
  const save = () => {
    if (!built.ok) {
      setFormMessage(built.message);
      return;
    }
    void write("slots", () => client.request<PostingSlots>("slots.save", built.input))
      .then((result) => result && accept(result))
      .catch(() => undefined);
  };
  const reset = () =>
    void confirmation
      .confirm({
        title: t("Use the default posting times?"),
        message: t("The times and the time zone you saved for {p0} are removed.", {
          p0: account.name,
        }),
        confirmLabel: t("Use defaults"),
        onConfirm: async () =>
          accept(await client.request<PostingSlots>("slots.reset", { accountId: account.id })),
      })
      .catch(() => undefined);

  return (
    <section
      {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "social-card")}
      aria-label={t("Posting times")}
    >
      {times.isError ? (
        <InlineError
          details={kitErrorText(times.error)}
          retry={{ onRetry: () => void times.refetch(), pending: times.isFetching }}
        >
          {t("The posting times could not be read.")}
        </InlineError>
      ) : null}
      <div className="social-field-row">
        <SearchableSelect
          label={t("Time zone")}
          value={draft.timeZone}
          disabled={locked}
          disabledReason={lockedReason}
          options={timeZoneChoices(draft.timeZone).map((zone) => ({
            value: zone,
            label: zone.replace(/_/g, " "),
            keywords: zone,
          }))}
          onChange={(timeZone) => change({ ...draft, timeZone })}
          searchLocale={getLocale()}
        />
        {saved.isDefault && !edit ? <Badge size="sm">{t("Default times")}</Badge> : null}
      </div>
      {draft.rows.length ? (
        <ul className="flex min-w-0 flex-col gap-(--space-2)" aria-label={t("Posting times")}>
          {draft.rows.map((row) => (
            <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-(--space-3)">
              <TimePicker
                label={t("Time")}
                hideLabel
                fieldSize="sm"
                value={row.time}
                disabled={locked}
                onChange={(time) => changeRow(row.id, { time })}
              />
              <FieldGroup
                legend={t("Days for {p0}", { p0: row.time || t("Time") })}
                hideLegend
                layout="row"
              >
                {isoWeekdays(getLocale()).map(({ day, label }) => (
                  <Checkbox
                    key={day}
                    label={label}
                    checked={row.days.includes(day)}
                    disabled={locked}
                    disabledReason={lockedReason}
                    onChange={(event) =>
                      changeRow(row.id, {
                        days: event.target.checked
                          ? [...row.days, day]
                          : row.days.filter((item) => item !== day),
                      })
                    }
                    className="social-check"
                  />
                ))}
              </FieldGroup>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                label={t("Remove {p0}", { p0: row.time || t("Time") })}
                disabled={locked}
                disabledReason={lockedReason}
                onClick={() =>
                  change({ ...draft, rows: draft.rows.filter((item) => item.id !== row.id) })
                }
              >
                <Trash2 className="icon-sm" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState size="inline" description={t("Add at least one posting time.")} />
      )}
      <div className="social-field-row">
        <Button
          variant="primary"
          size="sm"
          loading={is("slots")}
          disabled={disabled || !changed}
          disabledReason={disabled ? accountBlockedReason(true) : undefined}
          onClick={save}
        >
          {t("Save posting times")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          startIcon={<Plus className="icon-sm" aria-hidden />}
          disabled={locked || draft.rows.length >= MAX_POSTING_TIMES}
          disabledReason={
            draft.rows.length >= MAX_POSTING_TIMES
              ? t("An account can have at most {p0} posting times.", {
                  p0: formatNumber(MAX_POSTING_TIMES),
                })
              : undefined
          }
          onClick={() =>
            change({
              ...draft,
              rows: [...draft.rows, { id: crypto.randomUUID(), days: [...ALL_DAYS], time: "" }],
            })
          }
        >
          {t("Add time")}
        </Button>
        {edit ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={locked}
            disabledReason={lockedReason}
            onClick={() => {
              setEdit(undefined);
              setFormMessage("");
            }}
          >
            {t("Discard changes")}
          </Button>
        ) : null}
        {saved.isDefault ? null : (
          <Button
            variant="ghost"
            size="sm"
            disabled={locked}
            disabledReason={lockedReason}
            onClick={reset}
          >
            {t("Use defaults")}
          </Button>
        )}
      </div>
      {formMessage ? <InlineError>{formMessage}</InlineError> : null}
      {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
      <BestTimes
        client={client}
        accountId={account.id}
        draft={draft}
        locked={locked}
        onDraft={change}
      />
      {confirmation.dialog}
    </section>
  );
}

function BestTimes({
  client,
  accountId,
  draft,
  locked,
  onDraft,
}: {
  client: SocialClient;
  accountId: string;
  draft: PostingDraft;
  locked: boolean;
  onDraft: (next: PostingDraft) => void;
}) {
  const best = useQuery({
    // Analytics reads the same answer under this key.
    queryKey: kitKey(client, "metrics.bestTimes", accountId),
    queryFn: () => client.request<BestTimesResult>("metrics.bestTimes", { accountId }),
    staleTime: 60_000,
  });
  const result = best.data;
  const addReason = (included: boolean) =>
    included || !result
      ? undefined
      : result.timeZone !== draft.timeZone
        ? t("These times are in {p0}. Save the new time zone first.", { p0: result.timeZone })
        : draft.rows.length >= MAX_POSTING_TIMES
          ? t("An account can have at most {p0} posting times.", {
              p0: formatNumber(MAX_POSTING_TIMES),
            })
          : undefined;
  return (
    <div className="social-stack">
      <span className="social-detail-topic">
        <Heading size="item" level={4}>
          {t("Best times")}
        </Heading>
        <InfoTooltip>
          {t("Hours when posts of this account did better than its average post.")}
        </InfoTooltip>
      </span>
      {best.isError ? (
        <InlineError
          details={kitErrorText(best.error)}
          retry={{ onRetry: () => void best.refetch(), pending: best.isFetching }}
        >
          {t("The best times could not be read.")}
        </InlineError>
      ) : null}
      {best.isPending ? <LoadingText>{t("Loading…")}</LoadingText> : null}
      {result && !result.enough ? (
        <Text as="p" size="secondary" tone="muted">
          {missingPostsText(Math.max(1, result.minimumPosts - result.posts))}
        </Text>
      ) : null}
      {result?.enough && !result.times.length ? (
        <EmptyState size="inline" description={t("No hour stands out yet.")} />
      ) : null}
      {result?.enough && result.times.length ? (
        <ul className="flex max-w-md min-w-0 flex-col gap-(--space-2)" aria-label={t("Best times")}>
          {result.times.map((time) => {
            const included = hasBestTime(draft, time);
            const label = bestTimeLabel(time);
            const reason = addReason(included);
            return (
              <li
                key={`${time.day}:${time.hour}`}
                className="flex min-w-0 flex-wrap items-center gap-(--space-3)"
              >
                <Text as="span" size="secondary" weight="medium" className="min-w-36">
                  {label}
                </Text>
                <Text as="span" size="caption" tone="muted" className="flex-1">
                  {t("{p0}× the average, {p1} posts", {
                    p0: formatNumber(time.score, { maximumFractionDigits: 1 }),
                    p1: formatNumber(time.posts),
                  })}
                </Text>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={included ? undefined : t("Add {p0}", { p0: label })}
                  disabled={locked || included || !!reason}
                  disabledReason={reason}
                  onClick={() => onDraft(withBestTime(draft, time))}
                >
                  {included ? t("Added") : t("Add")}
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
