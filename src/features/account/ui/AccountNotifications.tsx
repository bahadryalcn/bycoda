import { useState, type ReactNode } from "react";
import type {
  NotificationChannel,
  NotificationEventKey,
  NotificationSettings,
} from "@bycoda/account-contracts";
import { t, useLocale } from "../../../shared/i18n";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import {
  DAILY_SUMMARY_ENABLED_DEFAULT,
  DAILY_SUMMARY_TIME_DEFAULT,
  EVENT_OF,
  NOTIFICATION_EVENT_SETTINGS,
  loadDailySummaryEnabled,
  loadDailySummaryTime,
  loadNotificationEvents,
  loadNotificationsEnabled,
  saveDailySummaryEnabled,
  saveDailySummaryTime,
  saveNotificationEvent,
  subscribeDailySummary,
  subscribeNotificationEvents,
  subscribeNotificationsEnabled,
} from "../../notifications/public/preferences";
import { hostPushesEvent } from "../../../shared/lib/hostPushEvents";
import { Text } from "../../../shared/ui/Text";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import {
  Group,
  Row,
  SettingsFeedback,
  Toggle,
  useConfirmedPreferences,
} from "../../../shared/ui/settings";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { TimePicker } from "../../../shared/ui/TimePicker";
import { localTimeZone, useNotificationSettings } from "../hooks/useAccountData";
import { useAccountState } from "../hooks/useAccount";
import { isDeactivated } from "./AccountStatus";
import {
  NOTIFICATION_CHANNELS,
  defaultQuietHours,
  isChannelApplicable,
  isChannelOn,
  isLocked,
  isRequiredChannel,
  setChannel,
  setDailySummaryTime,
  setPushDetails,
  setQuietHours,
  userNotificationEvents,
} from "../model/notificationSettingsModel";
import layout from "./accountNotifications.module.css";

function channelLabel(channel: NotificationChannel): string {
  switch (channel) {
    case "in_app":
      return t("Account feed");
    case "os":
      return t("Desktop");
    case "push":
      return t("Account push");
    case "email":
      return t("Email");
  }
}

function eventLabel(event: NotificationEventKey): string {
  switch (event) {
    case "account.new_device_sign_in":
      return t("Sign-in from a new device");
    case "agent.finished":
      return t("Agent finished");
    case "agent.failed":
      return t("Failed or usage limit");
    case "approval.pending":
      return t("Needs your input");
    case "summary.daily":
      return t("Daily summary");
    case "announcement.published":
      return t("Announcements");
    case "account.deletion_scheduled":
      return t("Account deletion scheduled");
    case "account.phone_connect_approved":
      return t("Phone connected to a computer");
  }
}

type ChangeHandler = (change: (current: NotificationSettings) => NotificationSettings) => void;
/**
 * Delivery time as a typed 24-hour field: any valid minute is allowed (the stored value is not
 * limited to the former hourly list). Half-typed text stays a local draft; only a complete time
 * is saved, and a failed save keeps the typed value beside its Retry.
 */
function DailySummaryTime({
  saved,
  disabled,
  onCommit,
}: {
  saved: string;
  disabled: boolean;
  onCommit: (time: string) => void;
}) {
  const [draft, setDraft] = useState({ source: saved, text: saved });
  if (draft.source !== saved) setDraft({ source: saved, text: saved });
  return (
    <TimePicker
      label={t("Daily summary time")}
      hideLabel
      description=""
      fieldVariant="compact"
      value={draft.text}
      disabled={disabled}
      onChange={(time) => {
        setDraft({ source: saved, text: time });
        if (time && time !== saved) onCommit(time);
      }}
    />
  );
}
function QuietHoursRow({
  settings,
  onChange,
  pending,
  feedback,
}: {
  settings: NotificationSettings;
  onChange: ChangeHandler;
  pending: boolean;
  feedback: ReactNode;
}) {
  const quiet = settings.quietHours;
  const zone = quiet?.timeZone ?? localTimeZone();
  return (
    <Row
      label={t("Schedule")}
      feedback={feedback}
      controlWidth="wide"
      description={quiet ? zone : undefined}
      modified={quiet !== null && !pending}
      onReset={() => onChange((s) => setQuietHours(s, null))}
    >
      {quiet ? (
        <div className={layout.times}>
          <TimePicker
            disabled={pending}
            label={t("From")}
            value={quiet.start}
            onChange={(value) =>
              value &&
              onChange((s) => setQuietHours(s, { ...(s.quietHours ?? quiet), start: value }))
            }
          />
          <TimePicker
            disabled={pending}
            label={t("Until")}
            value={quiet.end}
            onChange={(value) =>
              value && onChange((s) => setQuietHours(s, { ...(s.quietHours ?? quiet), end: value }))
            }
          />
        </div>
      ) : null}
      <Toggle
        disabled={pending}
        label={t("Quiet hours")}
        on={quiet !== null}
        onChange={(on) => onChange((s) => setQuietHours(s, on ? defaultQuietHours(zone) : null))}
      />
    </Row>
  );
}

type AccountDelivery = {
  settings: NotificationSettings;
  zone: string;
  save: ReturnType<typeof useNotificationSettings>["save"];
};

function Channels({
  event,
  account,
  onChange,
}: {
  event: NotificationEventKey;
  account: AccountDelivery;
  onChange: ChangeHandler;
}) {
  const { settings, save } = account;
  return (
    <div className={layout.delivery}>
      <div className={layout.channels}>
        {NOTIFICATION_CHANNELS.map((channel) => {
          if (isRequiredChannel(event, channel)) {
            if (channel === "os") return null;
            return (
              <Text key={channel} size="secondary">
                {channelLabel(channel)} ({t("Required")})
              </Text>
            );
          }
          if (isLocked(event) || !isChannelApplicable(event, channel)) return null;
          return (
            <Checkbox
              key={channel}
              label={channelLabel(channel)}
              checked={isChannelOn(settings, event, channel)}
              disabled={save.isPending}
              onChange={(e) => {
                const enabled = e.currentTarget.checked;
                onChange((current) => setChannel(current, event, channel, enabled));
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

function NotificationChoices({
  account,
  feedback: loadFeedback,
}: {
  account?: AccountDelivery;
  feedback?: ReactNode;
}) {
  useLocale();
  const [desktop] = useStoredPreferenceState(
    loadNotificationsEnabled,
    subscribeNotificationsEnabled,
  );
  const [events] = useStoredPreferenceState(loadNotificationEvents, subscribeNotificationEvents);
  const [localSummary] = useStoredPreferenceState(loadDailySummaryEnabled, subscribeDailySummary);
  const [localTime] = useStoredPreferenceState(loadDailySummaryTime, subscribeDailySummary);
  const { commit, pending, feedback } = useConfirmedPreferences();
  const update =
    (id: string): ChangeHandler =>
    (change) => {
      if (account)
        commit(id, {
          write: async () => {
            await account.save.mutateAsync(change);
          },
        });
    };
  const busy = (id: string) => pending(id) || !!account?.save.isPending;
  const summary = "summary.daily";
  const summaryEnabled = account ? isChannelOn(account.settings, summary, "os") : localSummary;
  const summaryTime = account?.settings.dailySummaryTime ?? localTime;
  const scheduled =
    (desktop && summaryEnabled) ||
    (!!account &&
      NOTIFICATION_CHANNELS.some(
        (channel) => channel !== "os" && isChannelOn(account.settings, summary, channel),
      ));
  const saveTime = (value: string) =>
    account
      ? update("summary-time")((s) => setDailySummaryTime(s, value))
      : commit("summary-time", { write: () => saveDailySummaryTime(value) });
  const localOnlyReason = t("Enable Desktop notifications first");
  const resetSummary = () =>
    account
      ? update(summary)((s) => setChannel(s, summary, "os", DAILY_SUMMARY_ENABLED_DEFAULT))
      : commit(summary, { write: () => saveDailySummaryEnabled(DAILY_SUMMARY_ENABLED_DEFAULT) });
  return (
    <>
      <Group
        title={t("What to notify about")}
        feedback={loadFeedback}
        descriptionVisible
        description={
          account
            ? [
                !desktop && t("Desktop alerts are off on this computer. Your choices are saved."),
                t(
                  "This computer reports agent events to the feed only when you’re away and account push is on.",
                ),
              ]
                .filter(Boolean)
                .join(" ")
            : undefined
        }
      >
        {NOTIFICATION_EVENT_SETTINGS.map(({ id, label, description }) => {
          if (id === "taskbar") return null;
          const event = EVENT_OF[id];
          const local = (on: boolean) =>
            commit(event, { write: () => saveNotificationEvent(id, on) });
          const checked = account ? isChannelOn(account.settings, event, "os") : events[id];
          return (
            <Row
              key={event}
              id={`notification-event-${id}`}
              label={label}
              controlWidth={account ? "fill" : "default"}
              description={
                account && hostPushesEvent(id)
                  ? t(
                      "Paired phones use their own alerts. This computer does not report this event to the account.",
                    )
                  : undefined
              }
              info={id === "input" || id === "failed" ? description : undefined}
              dependsOn={account ? undefined : desktop}
              disabledReason={account ? undefined : localOnlyReason}
              feedback={feedback(event)}
              modified={(!!account || desktop) && !checked && !busy(event)}
              onReset={() =>
                account ? update(event)((s) => setChannel(s, event, "os", true)) : local(true)
              }
            >
              {account ? (
                <Channels event={event} account={account} onChange={update(event)} />
              ) : (
                <Toggle
                  label={label}
                  on={checked}
                  disabled={!desktop || busy(event)}
                  onChange={local}
                />
              )}
            </Row>
          );
        })}
        {account &&
          userNotificationEvents()
            .filter(
              ({ key }) =>
                key !== summary && !Object.values(EVENT_OF).some((event) => event === key),
            )
            .sort((a, b) => Number(a.mandatory) - Number(b.mandatory))
            .map(({ key }) => (
              <Row
                key={key}
                label={eventLabel(key)}
                controlWidth="fill"
                feedback={feedback(key)}
                description={
                  key === "account.new_device_sign_in"
                    ? t("Security alerts can appear on permitted desktops even during quiet hours.")
                    : undefined
                }
              >
                <Channels event={key} account={account} onChange={update(key)} />
              </Row>
            ))}
        {account && (
          <Row
            label={t("Show details in phone notifications")}
            description={t(
              "Off by default: phone notifications then say only that something needs you, without project or session names.",
            )}
            feedback={feedback("details")}
            modified={account.settings.pushShowDetails && !busy("details")}
            onReset={() => update("details")((s) => setPushDetails(s, false))}
          >
            <Toggle
              label={t("Show details in phone notifications")}
              on={account.settings.pushShowDetails}
              disabled={busy("details")}
              onChange={(on) => update("details")((s) => setPushDetails(s, on))}
            />
          </Row>
        )}
      </Group>
      <Group title={t("Daily summary")}>
        <Row
          id="daily-summary"
          label={account ? t("Channels") : t("Desktop")}
          controlWidth={account ? "fill" : "default"}
          dependsOn={account ? undefined : desktop}
          disabledReason={account ? undefined : localOnlyReason}
          info={
            <InfoPopover label={t("Daily summary")}>
              {t(
                "One daily notification summarizes background tasks and epics across machines. The time uses this computer’s local clock; if the app opens later, the summary is delivered then. Click it to open the summary.",
              )}
            </InfoPopover>
          }
          feedback={feedback(summary)}
          modified={
            (!!account || desktop) &&
            summaryEnabled !== DAILY_SUMMARY_ENABLED_DEFAULT &&
            !busy(summary)
          }
          onReset={resetSummary}
        >
          {account ? (
            <Channels event={summary} account={account} onChange={update(summary)} />
          ) : (
            <Toggle
              label={t("Daily summary")}
              on={summaryEnabled}
              disabled={!desktop || busy(summary)}
              onChange={(on) => commit(summary, { write: () => saveDailySummaryEnabled(on) })}
            />
          )}
        </Row>
        <Row
          label={t("Delivery time")}
          dependsOn={scheduled}
          description={
            account
              ? t("Background work ({p0}) · Yesterday’s account activity ({p1})", {
                  p0: localTimeZone(),
                  p1: account.zone,
                })
              : undefined
          }
          disabledReason={desktop || account ? t("Enable Daily summary first") : localOnlyReason}
          feedback={feedback("summary-time")}
          modified={
            scheduled && summaryTime !== DAILY_SUMMARY_TIME_DEFAULT && !busy("summary-time")
          }
          onReset={() => saveTime(DAILY_SUMMARY_TIME_DEFAULT)}
        >
          <DailySummaryTime
            saved={summaryTime}
            disabled={!scheduled || busy("summary-time")}
            onCommit={saveTime}
          />
        </Row>
      </Group>
      {account && (
        <Group
          title={t("Quiet hours")}
          descriptionVisible
          description={t(
            "Skip optional account push and desktop alerts during these hours. Local alerts and email are unchanged.",
          )}
        >
          <QuietHoursRow
            settings={account.settings}
            onChange={update("quiet")}
            pending={busy("quiet")}
            feedback={feedback("quiet")}
          />
        </Group>
      )}
    </>
  );
}

export function AccountNotifications({ zone }: { zone: string }) {
  const { query, save } = useNotificationSettings();
  const feedback = query.isError ? (
    <SettingsFeedback state="error" action={{ label: t("Retry"), onClick: () => query.refetch() }}>
      {t("Could not load your notification settings.")}
    </SettingsFeedback>
  ) : query.isPending ? (
    <SettingsFeedback state="loading">{t("Loading…")}</SettingsFeedback>
  ) : undefined;
  return (
    <NotificationChoices
      account={query.data && !query.isError ? { settings: query.data, zone, save } : undefined}
      feedback={feedback}
    />
  );
}

/** Keep desktop choices available without an editable account. */
export function SignedInAccountNotifications() {
  const account = useAccountState();
  return account.phase === "signed-in" && !isDeactivated(account.context.user) ? (
    <AccountNotifications key={account.context.user.id} zone={account.context.user.timeZone} />
  ) : (
    <NotificationChoices />
  );
}
