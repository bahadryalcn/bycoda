import { useContext, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { isPausedMessagingProvider, MessagingProviderMark } from "../../../messaging";
import { INBOX_PROVIDERS, inboxProviderMark } from "../InboxSettings";
import { JiraSettings } from "../JiraSettings";
import { Group, RevealedSetting } from "../../../../shared/ui/settings";
import { DiscordSettings } from "./DiscordSettings";
import { EmailAccountsSettings } from "./EmailAccountsSettings";
import { ServiceRow } from "./ServiceRow";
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
 * Work-item sources first, then the accounts Messages reads and replies through. Paused messaging
 * providers keep their cards here but are not offered.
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
    description: () =>
      t("Read and reply to mail from Gmail, Yahoo, iCloud or any IMAP/SMTP account."),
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

export const INTEGRATIONS = ALL_INTEGRATIONS.filter((item) => !isPausedMessagingProvider(item.id));

const integrationFor = (id: string | null) => INTEGRATIONS.find((item) => item.id === id)?.id;

/**
 * Every service at once, each as one row with its connection state; a row opens its settings in
 * place, one at a time. Opened rows stay mounted so their drafts survive closing and opening
 * another row. A Settings search or link that names a service opens that row.
 */
export function IntegrationsPage() {
  useLocale();
  const revealed = useContext(RevealedSetting);
  const { summaries, refresh } = useServiceSummaries();
  const [selection, setSelection] = useState(() => {
    const initial = integrationFor(revealed) ?? null;
    return { open: initial, revealed, visited: new Set(initial ? [initial] : []) };
  });
  let open = selection.open;
  let visited = selection.visited;
  // Resolve an external Settings search before its scroll/focus effect runs.
  // Manual toggles remain independent until the search target changes.
  if (selection.revealed !== revealed) {
    open = integrationFor(revealed) ?? open;
    visited = open && !visited.has(open) ? new Set([...visited, open]) : visited;
    setSelection({ open, revealed, visited });
  }
  const setOpen = (id: string, next: boolean) => {
    setSelection((current) => ({
      ...current,
      open: next ? id : current.open === id ? null : current.open,
      visited:
        next && !current.visited.has(id) ? new Set([...current.visited, id]) : current.visited,
    }));
    // The panel may have changed the connection; read it again once it closes or opens.
    refresh().catch(() => undefined);
  };

  return (
    <div className="inbox-settings integrations-settings">
      <div className="settings-topics">
        <ul className="service-list" aria-label={t("Services")}>
          {INTEGRATIONS.map((item) => (
            <li key={item.id}>
              <ServiceRow
                id={item.id}
                name={item.name()}
                icon={item.icon}
                summary={summaries[item.id] ?? loadingSummary()}
                open={open === item.id}
                onOpenChange={(next) => setOpen(item.id, next)}
                onRetry={() => {
                  refresh().catch(() => undefined);
                }}
              >
                {visited.has(item.id) ? (
                  <Group
                    layout="full"
                    id={item.id}
                    title={t("Connection")}
                    info={item.description()}
                  >
                    {item.render(open === item.id)}
                  </Group>
                ) : null}
              </ServiceRow>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
