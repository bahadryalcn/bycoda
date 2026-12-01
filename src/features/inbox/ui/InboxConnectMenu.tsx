import { t, useLocale } from "../../../shared/i18n";
import { INBOX_SOURCE_LABELS, type ConnectableInboxSource } from "../model/inboxFilters";
import { InboxProviderMark } from "./InboxProviderMark";
import type { PopoverAnchor } from "../../../shared/ui/Popover";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import {
  MessagingProviderMark,
  messagingSourceLabel,
  type MessagingProvider,
} from "../../messaging";

export function InboxConnectMenu({
  anchor,
  sources,
  messagingSources,
  onConnect,
  onConnectMessaging,
  onClose,
}: {
  anchor: PopoverAnchor;
  sources: ConnectableInboxSource[];
  /** Offered messaging services that have no account yet. */
  messagingSources: readonly MessagingProvider[];
  onConnect: (source: ConnectableInboxSource) => void;
  onConnectMessaging: (provider: MessagingProvider) => void;
  onClose: () => void;
}) {
  useLocale();
  return (
    <DropdownMenu
      anchor={anchor}
      label={t("Connect an inbox source")}
      size="sm"
      items={[
        ...sources.map((source) => ({
          kind: "item" as const,
          id: source,
          label: INBOX_SOURCE_LABELS[source],
          icon: <InboxProviderMark provider={source} className="block icon-sm shrink-0" />,
        })),
        ...messagingSources.map((provider) => ({
          kind: "item" as const,
          id: provider,
          label: messagingSourceLabel(provider),
          icon: <MessagingProviderMark provider={provider} className="block icon-sm shrink-0" />,
        })),
      ]}
      onClose={onClose}
      onPick={(id) => {
        const provider = messagingSources.find((provider) => provider === id);
        if (provider) {
          onConnectMessaging(provider);
          return;
        }
        const source = sources.find((source) => source === id);
        if (source) onConnect(source);
      }}
    />
  );
}
