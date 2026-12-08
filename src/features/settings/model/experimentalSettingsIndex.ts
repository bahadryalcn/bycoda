import { t } from "../../../shared/i18n/core";
import { experimentalSettingId, type ExperimentalFeatureId } from "./experimentalFeatures";
import type { SettingsEntry } from "./settings";

const EXPERIMENTAL_CARDS: [id: ExperimentalFeatureId, label: () => string, keywords: string][] = [
  [
    "social",
    () => t("Social Media"),
    "experimental beta social media tiktok live stream instagram x linkedin reddit youtube sosyal medya",
  ],
  [
    "inbox-gitlab",
    () => t("GitLab"),
    "experimental beta inbox gitlab merge request self-managed token",
  ],
  [
    "inbox-azuredevops",
    () => t("Azure DevOps"),
    "experimental beta inbox azure devops ado boards repos pull request pat",
  ],
  ["inbox-linear", () => t("Linear"), "experimental beta inbox linear issues teams api key"],
  [
    "messaging-email",
    () => t("Email"),
    "experimental beta inbox messages email mail gmail yahoo icloud imap smtp e-posta",
  ],
  [
    "messaging-slack",
    () => t("Slack"),
    "experimental beta inbox messages slack workspace channel direct message",
  ],
  [
    "messaging-discord",
    () => t("Discord"),
    "experimental beta inbox messages discord bot channel server",
  ],
  [
    "messaging-teams",
    () => t("Microsoft Teams"),
    "experimental beta inbox messages microsoft teams chat office 365",
  ],
];

export const EXPERIMENTAL_SETTINGS_INDEX: SettingsEntry[] = EXPERIMENTAL_CARDS.map(
  ([id, label, keywords]) => ({
    id: experimentalSettingId(id),
    section: "experimental" as const,
    get label() {
      return label();
    },
    keywords,
  }),
);
