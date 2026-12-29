import type { HostProject } from "../../../../connections/public/protocol";
import { useT } from "../../../../../shared/i18n";
import { InlineMessage } from "../../../../../shared/ui/InlineError";
import type { SocialAccount, SocialSnapshot } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { socialQueryScope } from "../../../model/socialQuery";
import type { SocialScreenProps } from "../../shell/screens";
import { LinkedInAnalytics } from "../../linkedin/LinkedInAnalytics";
import { LinkedInBrowserProfile } from "../../linkedin/LinkedInBrowserProfile";
import { LinkedInCreator } from "../../linkedin/LinkedInCreator";
import { LinkedInLive } from "../../linkedin/LinkedInLive";
import { LinkedInNetwork } from "../../linkedin/LinkedInNetwork";
import { LinkedInPostManagement } from "../../linkedin/LinkedInPostManagement";
import { SnapchatMonetization, SnapchatProfilePanel } from "../SnapchatProfilePanel";
import { SnapchatReviews } from "../SnapchatReviews";
import { SnapchatStoryRemoval } from "../SnapchatStoryRemoval";
import { YouTubeManage } from "../youtube/YouTubeManage";
import { youtubeSections, youtubeViews, type YouTubeSection } from "../youtube/youtubeForms";
import { BrowserInboxHandoff } from "./BrowserInboxHandoff";
import { FacebookBrowserPostDelete } from "./FacebookBrowserPostDelete";
import { FacebookLivePanel } from "./FacebookLivePanel";
import { FacebookManagementRequests } from "./FacebookManagementRequests";
import { FacebookMonetization } from "./FacebookMonetization";
import { FacebookPageActivity } from "./FacebookPageActivity";
import { FacebookProfileEditor } from "./FacebookProfileEditor";
import { FacebookPersonalProfileForm, FacebookProfilePhotos } from "./FacebookProfileForms";
import { InstagramAccountTools } from "./InstagramAccountTools";
import { PublishedPostManagement } from "./PublishedPostManagement";
import { TikTokAccountTools } from "./TikTokAccountTools";
import { ToolIndex, useToolIndex, type ToolTask } from "./ToolIndex";
import { XAccountActions } from "./XAccountActions";

type Props = {
  account: SocialAccount;
  client: SocialClient;
  snapshot: SocialSnapshot;
  projects: HostProject[];
  hostOnline: boolean;
  onChanged(): void;
  youtubeSection?: YouTubeSection;
  onNavigate?: SocialScreenProps["onNavigate"];
};

function access(account: SocialAccount, snapshot: SocialSnapshot, hostOnline: boolean) {
  const local = account.executorId === snapshot.executorId;
  const capabilities = snapshot.capabilities[account.id] ?? [];
  const available = (operation: string) =>
    capabilities.some((row) => row.operation === operation && row.status === "available");
  const browser = account.connection === "browser";
  const chat =
    account.platform === "reddit" &&
    browser &&
    account.connected &&
    account.accessApproved &&
    !!account.platformId &&
    local;
  const published =
    account.connected &&
    local &&
    hostOnline &&
    available("delete") &&
    (account.platform === "reddit" ||
      (account.platform === "telegram" &&
        account.accountType === "channel" &&
        account.connection === "token"));
  return { local, capabilities, available, browser, chat, published };
}

export function hasAccountTools(
  account: SocialAccount,
  snapshot: SocialSnapshot,
  hostOnline: boolean,
) {
  const { local, available, browser, chat, published } = access(account, snapshot, hostOnline);
  switch (account.platform) {
    case "facebook":
      return (
        local &&
        hostOnline &&
        account.connected &&
        (account.accountType === "page" || (account.accountType === "member" && browser))
      );
    case "instagram":
      return browser || available("analytics") || available("webhook");
    case "tiktok":
    case "linkedin":
      return account.connected;
    case "snapchat":
      return browser || account.accountType === "public_profile";
    case "youtube":
    case "x":
      return true;
    default:
      return chat || published;
  }
}

export function AccountTools(props: Props) {
  const { client, account, snapshot, hostOnline } = props;
  const key = JSON.stringify([
    socialQueryScope(client),
    account.executorId,
    account.id,
    account.platformId,
    account.connection,
    account.accountType,
  ]);
  return hasAccountTools(account, snapshot, hostOnline) ? (
    <PlatformTasks key={key} {...props} />
  ) : null;
}

function PlatformTasks({
  account,
  client,
  snapshot,
  hostOnline,
  projects,
  onChanged,
  youtubeSection,
  onNavigate,
}: Props) {
  const t = useT();
  const index = useToolIndex(youtubeSection);
  const { local, capabilities, available, browser, chat, published } = access(
    account,
    snapshot,
    hostOnline,
  );
  const disabled = !hostOnline;
  const common = { account, client };
  const localProps = { ...common, disabled: disabled || !local };
  const accountId = account.id;
  const tasks: ToolTask[] = [];
  const results = () => onNavigate?.("posts", { view: "results", accountId });

  switch (account.platform) {
    case "instagram":
      return (
        <InstagramAccountTools
          {...common}
          capabilities={capabilities}
          projects={projects}
          disabled={disabled}
        />
      );
    case "x":
      return <XAccountActions {...common} disabled={disabled} />;
    case "tiktok":
      return (
        <TikTokAccountTools
          {...localProps}
          disabled={localProps.disabled || account.paused}
          projects={projects}
          onChanged={onChanged}
        />
      );
    case "facebook": {
      const page = account.accountType === "page";
      if (page && !browser)
        tasks.push(
          {
            id: "reviews",
            group: "reviews",
            label: t("Facebook requests"),
            panel: <FacebookManagementRequests client={client} accountId={accountId} />,
          },
          {
            id: "posts",
            group: "content",
            label: t("Manage posts"),
            panel: <FacebookPageActivity client={client} accountId={accountId} />,
          },
          {
            id: "mentions",
            group: "messages",
            label: t("Mentions"),
            panel: <FacebookPageActivity client={client} accountId={accountId} mentions />,
          },
          {
            id: "metrics",
            group: "insights",
            label: t("Page insights"),
            panel: <FacebookPageActivity client={client} accountId={accountId} insightsOnly />,
          },
          {
            id: "live",
            group: "live",
            label: t("Live video"),
            panel: (
              <FacebookLivePanel
                client={client}
                accountId={accountId}
                canStream={available("live.transmit")}
              />
            ),
          },
        );
      if (browser && available("delete"))
        tasks.push({
          id: "posts",
          group: "content",
          label: t("Manage posts"),
          panel: <FacebookBrowserPostDelete client={client} accountId={accountId} />,
        });
      tasks.push(
        {
          id: "profile",
          group: "profile",
          label: t("Edit profile"),
          panel: page ? (
            <FacebookProfileEditor {...common} />
          ) : (
            <FacebookPersonalProfileForm {...common} />
          ),
        },
        {
          id: "photos",
          group: "profile",
          label: t("Facebook profile photos"),
          panel: <FacebookProfilePhotos {...common} />,
        },
      );
      if (page)
        tasks.push({
          id: "earnings",
          group: "insights",
          label: browser ? t("Monetization") : t("Earnings"),
          panel: <FacebookMonetization {...common} />,
        });
      break;
    }
    case "linkedin": {
      const member = account.accountType === "member";
      const organization = account.accountType === "organization";
      if (!browser || member)
        tasks.push({
          id: "metrics",
          group: "insights",
          label: t("Analytics"),
          run: onNavigate ? results : undefined,
          panel: <LinkedInAnalytics {...common} disabled={disabled} />,
        });
      if (account.connection === "oauth")
        tasks.push(
          {
            id: "review",
            group: "reviews",
            label: t("Open an existing review"),
            panel: <LinkedInPostManagement {...localProps} reviewOnly />,
          },
          {
            id: "posts",
            group: "content",
            label: t("Manage LinkedIn posts"),
            panel: <LinkedInPostManagement {...localProps} />,
          },
        );
      if (browser) {
        tasks.push({
          id: "inbox",
          group: "messages",
          label: t("Messages"),
          panel: <LinkedInNetwork {...localProps} view="inbox" />,
        });
        if (member)
          tasks.push(
            {
              id: "connections",
              group: "messages",
              label: t("Connections"),
              panel: <LinkedInNetwork {...localProps} view="connections" />,
            },
            {
              id: "groups",
              group: "messages",
              label: t("Groups"),
              panel: <LinkedInNetwork {...localProps} view="groups" />,
            },
          );
      }
      if (organization || (browser && member))
        tasks.push({
          id: "profile",
          group: "profile",
          label: t("Edit profile"),
          panel: <LinkedInBrowserProfile {...localProps} />,
        });
      tasks.push(
        {
          id: "articles",
          group: "content",
          label: t("Articles and newsletters"),
          panel: <LinkedInCreator {...localProps} />,
        },
        {
          id: "live",
          group: "live",
          label: t("Stream setup"),
          panel: <LinkedInLive {...localProps} />,
        },
      );
      if (organization && account.connection === "oauth")
        tasks.push({
          id: "comments",
          group: "live",
          label: t("Live comments"),
          panel: <LinkedInLive {...localProps} commentsOnly />,
        });
      break;
    }
    case "snapchat": {
      const blocked =
        localProps.disabled ||
        !account.connected ||
        !account.accessApproved ||
        account.paused ||
        (!browser && !available("profile.read"));
      tasks.push(
        {
          id: "reviews",
          group: "reviews",
          label: t("Snapchat reviews"),
          panel: (
            <SnapchatReviews
              client={client}
              accountId={accountId}
              accountName={account.name}
              disabled={disabled}
              canApprove={!blocked}
            />
          ),
        },
        {
          id: "profile",
          group: "profile",
          label: t("Snapchat Public Profile"),
          panel: (
            <SnapchatProfilePanel
              {...common}
              capabilities={capabilities}
              disabled={disabled}
              onThisComputer={local}
              onChanged={onChanged}
            />
          ),
        },
      );
      if (browser)
        tasks.push({
          id: "monetization",
          group: "insights",
          label: t("Monetization"),
          panel: <SnapchatMonetization {...common} disabled={blocked} />,
        });
      if (!browser && onNavigate)
        tasks.push({
          id: "metrics",
          group: "insights",
          label: t("Snapchat insights"),
          run: results,
          panel: null,
        });
      if (browser && account.accountType === "public_profile")
        tasks.push({
          id: "story",
          group: "content",
          label: t("Public Story"),
          panel: <SnapchatStoryRemoval {...common} disabled={blocked} />,
        });
      break;
    }
    case "youtube": {
      const groups = {
        channel: "profile",
        videos: "content",
        comments: "messages",
        subscriptions: "messages",
        community: "content",
        live: "live",
        analytics: "insights",
        review: "reviews",
      } as const;
      for (const item of youtubeSections(browser)) {
        const section = item.value as YouTubeSection;
        const views = youtubeViews(section, browser);
        for (const view of views.length ? views : [undefined]) {
          tasks.push({
            id: view?.value ?? section,
            group: groups[section],
            label:
              view?.label ??
              (section === "review"
                ? t("Waiting for review")
                : section === "analytics" && browser
                  ? t("Monetization")
                  : item.label),
            panel: (
              <YouTubeManage
                {...localProps}
                capabilities={capabilities}
                section={section}
                view={view?.value}
              />
            ),
          });
        }
      }
      break;
    }
    default:
      if (chat)
        tasks.push({
          id: "chat",
          group: "messages",
          label: t("Direct messages"),
          panel: (
            <BrowserInboxHandoff
              accountId={accountId}
              client={client}
              disabled={disabled}
              instruction={t("Continue in Reddit Chat.")}
            />
          ),
        });
      if (published && (account.platform === "reddit" || account.platform === "telegram"))
        tasks.push({
          id: "posts",
          group: "content",
          label: t("Manage posts"),
          panel: (
            <PublishedPostManagement
              platform={account.platform}
              accountId={accountId}
              accountName={account.name}
              client={client}
            />
          ),
        });
  }
  return (
    <>
      {!hostOnline ? (
        <InlineMessage>{t("Wait until this computer is online.")}</InlineMessage>
      ) : null}
      <ToolIndex index={index} tasks={tasks} />
    </>
  );
}
