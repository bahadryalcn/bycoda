import { useContext, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { isMessagingProviderEnabled, MessagingProviderMark } from "../../../messaging";
import { isInboxProviderEnabled, useExperimentalFeatures } from "../../model/experimentalFeatures";
import { INBOX_PROVIDERS, inboxProviderMark } from "../InboxSettings";
import { JiraSettings } from "../JiraSettings";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Group, LayerEditorHeadings, RevealedSetting } from "../../../../shared/ui/settings";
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

export function enabledIntegrations(): Integration[] {
  return ALL_INTEGRATIONS.filter((item) =>
    item.capability === "inbox"
      ? isInboxProviderEnabled(item.id)
      : isMessagingProviderEnabled(item.id),
  );
}

const integrationFor = (integrations: readonly Integration[], id: string | null) =>
  integrations.find((item) => item.id === id)?.id;

/**
 * Every enabled service at once, each as one row with its connection state; a row opens its
 * settings in place, one at a time. Opened rows stay mounted so their drafts survive closing and
 * opening another row. A Settings search or link that names a service opens that row; otherwise
 * the topmost row starts open.
 */
export function IntegrationsPage() {
  useLocale();
  useExperimentalFeatures();
  const integrations = enabledIntegrations();
  const revealed = useContext(RevealedSetting);
  const { summaries, refresh } = useServiceSummaries();
  const [selection, setSelection] = useState<{
    open: string | null;
    revealed: string | null;
    visited: Set<string>;
  }>(() => {
    const initial: string | null =
      integrationFor(integrations, revealed) ?? integrations[0]?.id ?? null;
    return { open: initial, revealed, visited: new Set(initial ? [initial] : []) };
  });
  let open = selection.open;
  let visited = selection.visited;
  // Resolve an external Settings search before its scroll/focus effect runs.
  // Manual toggles remain independent until the search target changes.
  if (selection.revealed !== revealed) {
    open = integrationFor(integrations, revealed) ?? open;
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

  const groups = [
    {
      id: "inbox",
      label: t("Inbox"),
      items: integrations.filter((item) => item.capability === "inbox"),
    },
    {
      id: "messages",
      label: t("Messages"),
      items: integrations.filter((item) => item.capability === "messages"),
    },
  ].filter((group) => group.items.length > 0);

  return (
    <div className="inbox-settings integrations-settings">
      <div className="settings-topics">
        {groups.map((group) => (
          <section key={group.id} aria-label={group.label} className="flex min-w-0 flex-col gap-2">
            <SectionLabel as="h2">{group.label}</SectionLabel>
            <ul className="service-list" aria-label={group.label}>
              {group.items.map((item) => (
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
                      <LayerEditorHeadings.Provider value={true}>
                        <Group layout="full" variant="open" id={item.id} title={null}>
                          {item.render(open === item.id)}
                        </Group>
                      </LayerEditorHeadings.Provider>
                    ) : null}
                  </ServiceRow>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
