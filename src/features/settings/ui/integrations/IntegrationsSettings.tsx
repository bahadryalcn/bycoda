import { useContext, useRef, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { isMessagingProviderEnabled, MessagingProviderMark } from "../../../messaging";
import { isInboxProviderEnabled, useExperimentalFeatures } from "../../model/experimentalFeatures";
import { INBOX_PROVIDERS, inboxProviderMark } from "../InboxSettings";
import { JiraSettings } from "../JiraSettings";
import { TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Group, RevealedSetting } from "../../../../shared/ui/settings";
import { DiscordSettings } from "./DiscordSettings";
import { EmailAccountsSettings } from "./EmailAccountsSettings";
import { ServiceTab } from "./ServiceTab";
import { SlackSettings } from "./SlackSettings";
import { TeamsSettings } from "./TeamsSettings";
import { loadingSummary, useServiceSummaries } from "./useServiceSummaries";
import "./IntegrationsSettings.css";

type Integration = {
  /** Tab value and the `SETTINGS_INDEX` reveal id of the card. */
  id: string;
  name: () => string;
  capability: "inbox" | "messages";
  description: () => string;
  icon: ReactNode;
  render: (active: boolean) => ReactNode;
};

/**
 * Work-item sources first, then messaging accounts. Only enabled services get tabs.
 */
const ALL_INTEGRATIONS: readonly Integration[] = [
  ...INBOX_PROVIDERS.map(({ id, name, description, Component }) => ({
    id,
    name,
    capability: "inbox" as const,
    description,
    icon: inboxProviderMark(id),
    render: (active: boolean) => (id === "jira" ? <JiraSettings active={active} /> : <Component />),
  })),
  {
    id: "email",
    name: () => t("Email"),
    capability: "messages",
    description: () => t("Read and send email with Gmail, Yahoo, iCloud or any IMAP/SMTP account."),
    icon: <MessagingProviderMark provider="email" className="icon-md shrink-0" />,
    render: () => <EmailAccountsSettings />,
  },
  {
    id: "slack",
    name: () => t("Slack"),
    capability: "messages",
    description: () => t("Read your Slack channels and direct messages, and reply from bycoda."),
    icon: <MessagingProviderMark provider="slack" className="icon-md shrink-0" />,
    render: () => <SlackSettings />,
  },
  {
    id: "discord",
    name: () => t("Discord"),
    capability: "messages",
    description: () => t("Read the Discord channels you list and reply as your bot."),
    icon: <MessagingProviderMark provider="discord" className="icon-md shrink-0" />,
    render: () => <DiscordSettings />,
  },
  {
    id: "teams",
    name: () => t("Microsoft Teams"),
    capability: "messages",
    description: () => t("Read your Teams chats and reply with your Microsoft account."),
    icon: <MessagingProviderMark provider="teams" className="icon-md shrink-0" />,
    render: () => <TeamsSettings />,
  },
];

export function allIntegrations(): readonly Integration[] {
  return ALL_INTEGRATIONS;
}

export function enabledIntegrations(): Integration[] {
  return ALL_INTEGRATIONS.filter((item) =>
    item.capability === "inbox"
      ? isInboxProviderEnabled(item.id)
      : isMessagingProviderEnabled(item.id),
  );
}

const integrationFor = (integrations: readonly Integration[], id: string | null) =>
  integrations.find((item) => item.id === id)?.id;

/** A search selects its service before reveal runs. Keep visited forms mounted for drafts. */
export function IntegrationsPage({ revealRequest = 0 }: { revealRequest?: number } = {}) {
  useLocale();
  useExperimentalFeatures();
  const integrations = enabledIntegrations();
  const revealed = useContext(RevealedSetting);
  const root = useRef<HTMLDivElement>(null);
  const { summaries, refresh } = useServiceSummaries();
  const [selection, setSelection] = useState(() => {
    const active = integrationFor(integrations, revealed) ?? integrations[0]!.id;
    return { active, revealed, revealRequest, visited: new Set([active]) };
  });
  const revealChanged =
    selection.revealed !== revealed || selection.revealRequest !== revealRequest;
  const target = revealChanged ? integrationFor(integrations, revealed) : undefined;
  const active = target ?? integrationFor(integrations, selection.active) ?? integrations[0]!.id;
  if (revealChanged || active !== selection.active) {
    setSelection({
      active,
      revealed,
      revealRequest,
      visited: new Set([...selection.visited, active]),
    });
  }

  return (
    <div ref={root} className="inbox-settings integrations-settings">
      <Tabs
        value={active}
        onValueChange={(id) => {
          setSelection({
            active: id,
            revealed,
            revealRequest,
            visited: new Set([...selection.visited, id]),
          });
          root.current?.closest("[data-settings-scroller]")?.scrollTo?.({ top: 0 });
          refresh().catch(() => undefined);
        }}
      >
        <div
          {...surfaceAttributes({ variant: "canvas", elevation: "sticky-mask" }, "service-tabs")}
        >
          <TabList label={t("Services")} scroll="wrap">
            {integrations.map((item) => (
              <ServiceTab
                key={item.id}
                id={item.id}
                name={item.name()}
                icon={item.icon}
                summary={summaries[item.id] ?? loadingSummary()}
              />
            ))}
          </TabList>
        </div>
        {integrations.map((item) => (
          <TabPanel key={item.id} value={item.id} keepMounted>
            {selection.visited.has(item.id) && (
              <Group layout="full" id={item.id} title={null}>
                {item.render(active === item.id)}
              </Group>
            )}
          </TabPanel>
        ))}
      </Tabs>
    </div>
  );
}
