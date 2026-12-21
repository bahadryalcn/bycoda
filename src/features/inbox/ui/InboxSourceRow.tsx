import { CountBadge } from "../../../shared/ui/CountBadge";
import type { CSSProperties } from "react";
import { Text } from "../../../shared/ui/Text";
import type { RefObject } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Plus } from "../../../shared/ui/icons";
import { Tab, TabList, Tabs } from "../../../shared/ui/Tabs";
import {
  MessagingProviderMark,
  messagingSourceLabel,
  type MessagingProvider,
} from "../../messaging";
import { INBOX_SOURCE_LABELS, type InboxSource } from "../model/inboxFilters";
import { InboxProviderMark } from "./InboxProviderMark";

function InboxSourceTab({
  source,
  selected,
  count,
  onSelect,
}: {
  source: InboxSource;
  selected: boolean;
  count?: number;
  onSelect: (source: InboxSource) => void;
}) {
  useLocale();
  const label = INBOX_SOURCE_LABELS[source];
  return (
    <Tab
      value={source}
      aria-label={label}
      // Choosing the current source again still returns to its list (clears the open item).
      onClick={() => {
        if (selected) onSelect(source);
      }}
    >
      <span className="flex items-center gap-1.5">
        <InboxProviderMark provider={source} className="block icon-sm shrink-0" />
        <Text size="inherit" tone="inherit" leading="none">
          {label}
        </Text>
        {count ? <CountBadge count={count} aria-hidden="true" /> : null}
      </span>
    </Tab>
  );
}

/** Source tabs (work items, then one per messaging service) and the connect button above every Inbox list. */
export function InboxSourceRow({
  sources,
  count,
  source,
  messagingSources,
  messagingSource,
  onSelect,
  onSelectMessaging,
  connectable,
  connectOpen,
  connectButtonRef,
  onToggleConnect,
}: {
  count?: number;
  sources: readonly InboxSource[];
  source: InboxSource;
  /** Messaging services with an account; each has its own tab. */
  messagingSources: readonly MessagingProvider[];
  /** The open messaging service; null while a work-item source is open. */
  messagingSource: MessagingProvider | null;
  onSelect: (source: InboxSource) => void;
  onSelectMessaging: (provider: MessagingProvider) => void;
  connectable: boolean;
  connectOpen: boolean;
  connectButtonRef: RefObject<HTMLButtonElement | null>;
  onToggleConnect: () => void;
}) {
  useLocale();
  const tabCount = sources.length + messagingSources.length;
  return (
    <div className="flex h-9 shrink-0 items-center gap-0 px-2">
      {tabCount > 0 ? (
        <Tabs
          value={messagingSource ?? source}
          onValueChange={(next) => {
            const provider = messagingSources.find((option) => option === next);
            if (provider) onSelectMessaging(provider);
            else {
              const picked = sources.find((option) => option === next);
              if (picked) onSelect(picked);
            }
          }}
          panels="none"
        >
          <TabList
            label={t("Inbox source")}
            scroll="auto"
            className="min-w-0 basis-0 [flex-grow:var(--layout-flex-grow)]"
            style={{ "--layout-flex-grow": tabCount } as CSSProperties}
          >
            {sources.map((option) => (
              <InboxSourceTab
                key={option}
                source={option}
                count={!messagingSource && source === option ? count : undefined}
                selected={messagingSource === null && source === option}
                onSelect={onSelect}
              />
            ))}
            {messagingSources.map((provider) => (
              <Tab key={provider} value={provider} aria-label={messagingSourceLabel(provider)}>
                <span className="flex items-center gap-1.5">
                  <MessagingProviderMark provider={provider} className="block icon-sm shrink-0" />
                  <Text size="inherit" tone="inherit" leading="none">
                    {messagingSourceLabel(provider)}
                  </Text>
                  {messagingSource === provider && count ? (
                    <CountBadge count={count} aria-hidden="true" />
                  ) : null}
                </span>
              </Tab>
            ))}
          </TabList>
        </Tabs>
      ) : null}
      {connectable ? (
        <Button
          iconOnly
          label={t("Connect an inbox source")}
          variant="ghost"
          ref={connectButtonRef}
          type="button"
          aria-label={t("Connect an inbox source")}
          aria-haspopup="menu"
          aria-expanded={connectOpen}
          onClick={onToggleConnect}
        >
          <Plus className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
