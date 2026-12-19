import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { CircleAlert, Link, Plus, Share, UsageIcon, Zap } from "../../../../shared/ui/icons";
import { ListRow } from "../../../../shared/ui/ListRow";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { Modal } from "../../../../shared/ui/Modal";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Text } from "../../../../shared/ui/Text";
import { SOCIAL_PLATFORM_NAMES, type SocialAccount, type SocialCampaign } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { SOCIAL_SCREEN_IDS, type SocialScreenId } from "./screens";
import { SCREEN_ICONS, screenLabel } from "./SocialNav";

export type SocialCommandDialogProps = {
  client: SocialClient | null;
  projectId?: string;
  onNavigate: (screen: SocialScreenId, target?: unknown) => void;
  onClose: () => void;
};

type CommandItem = {
  id: string;
  label: string;
  meta?: string;
  keywords?: string;
  icon: ReactNode;
  screen: SocialScreenId;
  target?: unknown;
};

type CommandGroup = {
  id: string;
  label: string;
  items: CommandItem[];
};

/**
 * Quick Jump & Search modal for the Social Media Control Room.
 * Filters sections, quick actions, live accounts, and recent campaigns without leaving the keyboard.
 */
export function SocialCommandDialog({
  client,
  projectId,
  onNavigate,
  onClose,
}: SocialCommandDialogProps) {
  useLocale();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [campaigns, setCampaigns] = useState<SocialCampaign[]>([]);
  const [loadingLive, setLoadingLive] = useState(() =>
    Boolean(client && typeof client.sectionSnapshot === "function"),
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Load live accounts and recent campaigns lazily only while the quick-jump dialog is mounted.
  useEffect(() => {
    if (!client || typeof client.sectionSnapshot !== "function") return;
    let alive = true;
    const accountsRead = client
      .sectionSnapshot({ section: "accounts" })
      .then((response) => {
        if (alive) setAccounts(response?.snapshot?.accounts ?? []);
      })
      .catch(() => undefined);
    const campaignsRead = client
      .sectionSnapshot({
        section: "campaigns",
        ...(projectId ? { projectId } : {}),
        limit: 20,
      })
      .then((response) => {
        if (alive) setCampaigns(response?.snapshot?.campaigns ?? []);
      })
      .catch(() => undefined);
    void Promise.allSettled([accountsRead, campaignsRead]).finally(() => {
      if (alive) setLoadingLive(false);
    });
    return () => {
      alive = false;
    };
  }, [client, projectId]);

  const sectionItems: CommandItem[] = SOCIAL_SCREEN_IDS.map((screen) => {
    const Icon = SCREEN_ICONS[screen];
    return {
      id: `section:${screen}`,
      label: screenLabel(screen),
      keywords: screen,
      icon: <Icon className="icon-sm" aria-hidden />,
      screen,
    };
  });

  const actionItems: CommandItem[] = [
    {
      id: "action:new-post",
      label: t("New post"),
      keywords: "create compose schedule post content",
      icon: <Plus className="icon-sm" aria-hidden />,
      screen: "content",
      target: { openNew: true },
    },
    {
      id: "action:automations",
      label: t("Automations"),
      keywords: "rules auto reply inbox",
      icon: <Zap className="icon-sm" aria-hidden />,
      screen: "inbox",
      target: { view: "automations" },
    },
    {
      id: "action:analytics",
      label: t("View Analytics"),
      keywords: "analytics stats metrics insights performance",
      icon: <UsageIcon className="icon-sm" aria-hidden />,
      screen: "analytics",
    },
    {
      id: "action:accounts-attention",
      label: t("Accounts needing attention"),
      keywords: "accounts warning error reconnect expired health",
      icon: <CircleAlert className="icon-sm" aria-hidden />,
      screen: "accounts",
      target: { filter: "attention" },
    },
    {
      id: "action:connect-account",
      label: t("Connect account"),
      keywords: "add link oauth browser social account",
      icon: <Link className="icon-sm" aria-hidden />,
      screen: "accounts",
    },
  ];

  const accountItems: CommandItem[] = accounts.map((account) => {
    const platformName = SOCIAL_PLATFORM_NAMES[account.platform] ?? account.platform;
    const status = !account.connected
      ? t("Needs attention")
      : account.paused
        ? t("Paused")
        : undefined;
    return {
      id: `account:${account.id}`,
      label: account.name,
      meta: status ? `${platformName} · ${status}` : platformName,
      keywords: `${account.platform} ${platformName} ${account.accountType}`,
      icon: <Link className="icon-sm" aria-hidden />,
      screen: "accounts",
      target: { accountId: account.id },
    };
  });

  const campaignItems: CommandItem[] = campaigns.map((campaign) => ({
    id: `campaign:${campaign.id}`,
    label: campaign.name,
    meta: campaign.paused ? t("Paused") : undefined,
    keywords: campaign.variants.map((variant) => variant.text).join(" "),
    icon: <Share className="icon-sm" aria-hidden />,
    screen: "content",
    target: { campaignId: campaign.id },
  }));

  const needle = query.trim().toLocaleLowerCase();
  const matches = (item: CommandItem) => {
    if (!needle) return true;
    return (
      item.label.toLocaleLowerCase().includes(needle) ||
      (item.meta?.toLocaleLowerCase().includes(needle) ?? false) ||
      (item.keywords?.toLocaleLowerCase().includes(needle) ?? false)
    );
  };

  const groups: CommandGroup[] = [
    { id: "sections", label: t("Sections"), items: sectionItems.filter(matches) },
    { id: "actions", label: t("Quick actions"), items: actionItems.filter(matches) },
    { id: "accounts", label: t("Accounts"), items: accountItems.filter(matches) },
    { id: "campaigns", label: t("Recent campaigns"), items: campaignItems.filter(matches) },
  ].filter((group) => group.items.length > 0);

  const flatItems = groups.flatMap((group) => group.items);
  const clampedIndex = flatItems.length ? Math.min(activeIndex, flatItems.length - 1) : -1;

  const runItem = (item: CommandItem) => {
    onNavigate(item.screen, item.target);
    onClose();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (flatItems.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % flatItems.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
    } else if (event.key === "Enter") {
      const selected = flatItems[clampedIndex];
      if (!selected) return;
      event.preventDefault();
      runItem(selected);
    }
  };

  let runningIndex = 0;

  return (
    <Modal
      title={t("Jump to…")}
      size="md"
      fitViewport={false}
      motion="none"
      initialFocus="[data-social-command-search]"
      onClose={onClose}
    >
      <div className="flex min-h-0 min-w-0 flex-col gap-(--space-3)" data-social-command-dialog="">
        <SearchInput
          appearance="field"
          fieldSize="md"
          value={query}
          placeholder={t("Search sections, actions, accounts, or campaigns…")}
          aria-label={t("Jump to…")}
          data-social-command-search=""
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
        />
        <div className="social-command-list flex min-h-0 min-w-0 flex-col gap-(--space-3) overflow-y-auto">
          {groups.length > 0 ? (
            groups.map((group) => (
              <div
                key={group.id}
                className="flex min-h-0 min-w-0 flex-none flex-col gap-(--space-1)"
              >
                <SectionLabel as="div" variant="inline">
                  {group.label}
                </SectionLabel>
                {group.items.map((item) => {
                  const index = runningIndex;
                  runningIndex += 1;
                  return (
                    <ListRow
                      key={item.id}
                      active={index === clampedIndex}
                      icon={item.icon}
                      trailing={
                        item.meta ? (
                          <Text size="caption" tone="secondary" truncate>
                            {item.meta}
                          </Text>
                        ) : undefined
                      }
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => runItem(item)}
                    >
                      <span className="flex min-w-0 flex-auto items-center gap-(--space-2)">
                        <Text size="secondary" tone="inherit" truncate>
                          {item.label}
                        </Text>
                      </span>
                    </ListRow>
                  );
                })}
              </div>
            ))
          ) : (
            <EmptyState
              size="inline"
              kind="filtered"
              description={t("No matches")}
              onReset={() => {
                setQuery("");
                setActiveIndex(0);
              }}
              resetLabel={t("Clear search")}
            />
          )}
          {loadingLive ? <LoadingText>{t("Loading…")}</LoadingText> : null}
        </div>
      </div>
    </Modal>
  );
}
