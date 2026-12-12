import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Globe } from "../../../shared/ui/icons";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Group, Row, Toggle, useConfirmedPreferences } from "../../../shared/ui/settings";
import { MessagingProviderMark } from "../../messaging";
import { inboxProviderMark } from "./InboxSettings";
import {
  EXPERIMENTAL_FEATURE_DEFAULT,
  experimentalFeatureSettings,
  experimentalSettingId,
  useExperimentalFeatures,
  type ExperimentalFeatureGroup,
  type ExperimentalFeatureId,
} from "../model/experimentalFeatures";

type ExperimentalChoice = {
  id: ExperimentalFeatureId;
  group: ExperimentalFeatureGroup;
  label: string;
  description: string;
  icon: ReactNode;
};

function experimentalChoices(): ExperimentalChoice[] {
  return [
    {
      id: "social",
      group: "messages",
      label: t("Social Media"),
      description: t("Manage social accounts, drafts and conversations."),
      icon: <Globe aria-hidden="true" className="icon-md shrink-0" strokeWidth={1.5} />,
    },
    {
      id: "inbox-gitlab",
      group: "inbox",
      label: t("GitLab"),
      description: t("Merge requests from GitLab.com or a self-managed instance."),
      icon: inboxProviderMark("gitlab"),
    },
    {
      id: "inbox-azuredevops",
      group: "inbox",
      label: t("Azure DevOps"),
      description: t("Pull requests and Boards work items from your ADO organization."),
      icon: inboxProviderMark("azuredevops"),
    },
    {
      id: "inbox-linear",
      group: "inbox",
      label: t("Linear"),
      description: t("Issues assigned to you, from the teams you pick."),
      icon: inboxProviderMark("linear"),
    },
    {
      id: "messaging-email",
      group: "messages",
      label: t("Email"),
      description: t("Read and send email with Gmail, Yahoo, iCloud or any IMAP/SMTP account."),
      icon: <MessagingProviderMark provider="email" className="icon-md shrink-0" />,
    },
    {
      id: "messaging-slack",
      group: "messages",
      label: t("Slack"),
      description: t("Read your Slack channels and direct messages, and reply from bycoda."),
      icon: <MessagingProviderMark provider="slack" className="icon-md shrink-0" />,
    },
    {
      id: "messaging-discord",
      group: "messages",
      label: t("Discord"),
      description: t("Read the Discord channels you list and reply as your bot."),
      icon: <MessagingProviderMark provider="discord" className="icon-md shrink-0" />,
    },
    {
      id: "messaging-teams",
      group: "messages",
      label: t("Microsoft Teams"),
      description: t("Read your Teams chats and reply with your Microsoft account."),
      icon: <MessagingProviderMark provider="teams" className="icon-md shrink-0" />,
    },
  ];
}

function ExperimentalHelp() {
  useLocale();
  return (
    <InfoPopover label={t("About experimental features")} width={340}>
      <p>
        {t(
          "Opt-in features and connections under active development. Turning one off hides it from the interface without deleting saved accounts or data.",
        )}
      </p>
    </InfoPopover>
  );
}

export function ExperimentalPage() {
  useLocale();
  const features = useExperimentalFeatures();
  const { commit, pending, feedback } = useConfirmedPreferences();

  const save = (id: ExperimentalFeatureId, next: boolean) => {
    const setting = experimentalFeatureSettings[id];
    commit(id, {
      write: () => {
        setting.save(next);
      },
      verify: () => setting.load() === next,
    });
  };

  const choices = experimentalChoices();
  const groups: { id: ExperimentalFeatureGroup; title: string; info?: ReactNode }[] = [
    // Social Media joins Messages so no group holds a single switch; one help covers the page.
    { id: "messages", title: t("Messages"), info: <ExperimentalHelp /> },
    { id: "inbox", title: t("Inbox connections") },
  ];

  return (
    <div className="settings-topics">
      {groups.map((group) => (
        <Group key={group.id} title={group.title} info={group.info}>
          {choices
            .filter((choice) => choice.group === group.id)
            .map(({ id, label, description, icon }) => (
              <Row
                key={id}
                id={experimentalSettingId(id)}
                label={
                  <span className="inline-flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="inline-flex shrink-0 items-center justify-center"
                    >
                      {icon}
                    </span>
                    <span>{label}</span>
                  </span>
                }
                description={description}
                modified={features[id] !== EXPERIMENTAL_FEATURE_DEFAULT && !pending(id)}
                onReset={() => save(id, EXPERIMENTAL_FEATURE_DEFAULT)}
                feedback={feedback(id)}
              >
                <Toggle
                  label={label}
                  on={features[id]}
                  disabled={pending(id)}
                  onChange={(next) => save(id, next)}
                />
              </Row>
            ))}
        </Group>
      ))}
    </div>
  );
}
