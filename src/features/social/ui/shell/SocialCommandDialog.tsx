import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError } from "../../../../shared/ui/InlineError";
import { CircleDot, Link, Palette, Plus, Share, UsageIcon, Zap } from "../../../../shared/ui/icons";
import { ListRow } from "../../../../shared/ui/ListRow";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { Modal } from "../../../../shared/ui/Modal";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Text } from "../../../../shared/ui/Text";
import { SOCIAL_PLATFORM_NAMES, type SocialAccount, type SocialCampaign } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import {
  SOCIAL_SCREEN_IDS,
  type SocialAccountsTarget,
  type SocialPostsTarget,
  type SocialRulesTarget,
  type SocialScreenId,
} from "./screens";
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
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Load live accounts and recent campaigns lazily only while the quick-jump dialog is mounted.
  useEffect(() => {
    if (!client || typeof client.sectionSnapshot !== "function") return;
    let alive = true;
    const accountsRead = client.sectionSnapshot({ section: "accounts" }).then((response) => {
      if (alive) setAccounts(response?.snapshot?.accounts ?? []);
    });
    const campaignsRead = client
      .sectionSnapshot({
        section: "campaigns",
        ...(projectId ? { projectId } : {}),
        limit: 20,
      })
      .then((response) => {
        if (alive) setCampaigns(response?.snapshot?.campaigns ?? []);
      });
    void Promise.allSettled([accountsRead, campaignsRead]).then((reads) => {
      if (!alive) return;
      setFailed(reads.some((read) => read.status === "rejected"));
      setLoadingLive(false);
    });
    return () => {
      alive = false;
    };
  }, [client, projectId, attempt]);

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
      screen: "posts",
      target: { openNew: true } satisfies SocialPostsTarget,
    },
    {
      id: "action:new-rule",
      label: t("New rule"),
      keywords: "automation auto reply collect feed series",
      icon: <Zap className="icon-sm" aria-hidden />,
      screen: "rules",
      target: { openNew: true } satisfies SocialRulesTarget,
    },
    {
      id: "action:results",
      label: t("Results"),
      keywords: "analytics stats metrics insights performance",
      icon: <UsageIcon className="icon-sm" aria-hidden />,
      screen: "posts",
      target: { view: "results" } satisfies SocialPostsTarget,
    },
    {
      id: "action:library",
      label: t("Library"),
      keywords: "media clips signatures sets studio",
      icon: <Palette className="icon-sm" aria-hidden />,
      screen: "posts",
      target: { view: "library" } satisfies SocialPostsTarget,
    },
    {
      id: "action:live",
      label: t("Live"),
      keywords: "stream broadcast obs",
      icon: <CircleDot className="icon-sm" aria-hidden />,
      screen: "posts",
      target: { view: "live" } satisfies SocialPostsTarget,
    },
    {
      id: "action:connect-account",
      label: t("Connect account"),
      keywords: "add link oauth browser social account",
      icon: <Link className="icon-sm" aria-hidden />,
      screen: "accounts",
      target: { connect: true } satisfies SocialAccountsTarget,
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
      meta: status ? `${platformName}, ${status}` : platformName,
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
    screen: "posts",
    target: { campaignId: campaign.id } satisfies SocialPostsTarget,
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
    { id: "campaigns", label: t("Recent posts"), items: campaignItems.filter(matches) },
  ].filter((group) => group.items.length > 0);

  const flatItems = groups.flatMap((group) => group.items);
  const clampedIndex = flatItems.length ? Math.min(activeIndex, flatItems.length - 1) : -1;
  const optionId = (index: number) => `${listId}-${index}`;
  const moveTo = (index: number) => {
    setActiveIndex(index);
    list.current
      ?.querySelector(`#${CSS.escape(optionId(index))}`)
      ?.scrollIntoView({ block: "nearest" });
  };

  const runItem = (item: CommandItem) => {
    onNavigate(item.screen, item.target);
    onClose();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || flatItems.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveTo((clampedIndex + 1) % flatItems.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveTo((clampedIndex - 1 + flatItems.length) % flatItems.length);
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
          placeholder={t("Search sections, actions, accounts and posts…")}
          aria-label={t("Jump to…")}
          role="combobox"
          aria-expanded={flatItems.length > 0}
          aria-controls={listId}
          aria-activedescendant={clampedIndex >= 0 ? optionId(clampedIndex) : undefined}
          data-social-command-search=""
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
        />
        {failed ? (
          <InlineError
            retry={{
              onRetry: () => {
                setLoadingLive(true);
                setAttempt(attempt + 1);
              },
              pending: loadingLive,
            }}
          >
            {t("Accounts and posts could not be read, so they may be missing here.")}
          </InlineError>
        ) : null}
        {/* ui-drift-ignore: portal-outside-shared -- The result list inside this Modal; focus stays in the search field. */}
        <div
          ref={list}
          id={listId}
          role="listbox"
          aria-label={t("Jump to…")}
          className="social-command-list flex min-h-0 min-w-0 flex-col gap-(--space-3) overflow-y-auto"
        >
          {groups.map((group) => (
            <div
              key={group.id}
              role="group"
              aria-label={group.label}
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
                    id={optionId(index)}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === clampedIndex}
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
          ))}
        </div>
        {/* The search field clears itself, and an unread list cannot claim that nothing matches. */}
        {!groups.length && !loadingLive && !failed ? (
          <EmptyState size="inline" kind="filtered" description={t("No matches")} />
        ) : null}
        {loadingLive ? <LoadingText>{t("Loading…")}</LoadingText> : null}
      </div>
    </Modal>
  );
}
