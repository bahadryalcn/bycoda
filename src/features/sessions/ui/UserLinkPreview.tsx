import { useContext, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { ClampText } from "../../../shared/ui/ClampText";
import { Text, type TextTone } from "../../../shared/ui/Text";
import { Heading } from "../../../shared/ui/Heading";
import { Badge } from "../../../shared/ui/Badge";
import { BadgeList } from "../../../shared/ui/BadgeList";
import { Button } from "../../../shared/ui/Button";
import { Link, linkContentAttributes } from "../../../shared/ui/Link";
import { TOOLTIP_DELAY_MS, Tooltip } from "../../../shared/ui/Tooltip";
import { t, useLocale, useT } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import {
  CircleDot,
  CircleX,
  ExternalLink,
  GitCompare,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type IconComponent,
} from "../../../shared/ui/icons";
import { useHoverCard } from "../../../shared/ui/HoverCard";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { FileActionError } from "../../files/public/FileActionError";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import {
  isHostDevelopmentUrl,
  isRemoteServerLink,
  openWorkspaceUrl,
  useDevelopmentLinkMachine,
  ServerLinkMenu,
} from "../../connections/public/workspaceUrls";
import { UserLinkIcon } from "./UserLinkIcon";
import { TranscriptSessionId } from "./TranscriptSessionId";
import { ChatIntegrationOpenContext } from "./ChatIntegrationOpenContext";
import { IntegrationLinkChip } from "./IntegrationLinkChip";
import { PullRequestPanelContext } from "./PrWatchMessageRow";
import { pullRequestOpensInPanel } from "../model/pullRequestLinkRoute";
import { openExternal } from "../../../platform/tauri/openExternal";
import { InboxProviderMark } from "../../inbox/public/workItemMentions";
import { PrLiveStatus } from "../../pull-requests/public/snapshot";
import {
  WORK_ITEM_PROVIDER_NAMES,
  type CodeHostWorkItem,
  type WorkItemLink,
} from "../../../shared/model/workItemLinks";
import {
  formatRelativeTime,
  githubWorkItem,
  githubWorkItemDetails,
  peekGithubWorkItem,
  peekGithubWorkItemDetails,
  type GithubWorkItem,
  type GithubWorkItemDetails,
} from "../../inbox/model/githubTasks";
import {
  fetchLinkPreviewMetadata,
  type LinkPreviewMetadata,
  type UserLink,
} from "../model/linkPreview";

export function UserLinkPreview({
  link,
  cwd,
  compact = false,
  label,
}: {
  link: UserLink;
  cwd?: string;
  compact?: boolean;
  label?: ReactNode;
}) {
  useLocale();
  const target = link.workItem;
  if (target?.provider === "github") {
    return (
      <GithubWorkItemPreview
        key={`${cwd || "."}:${target.repo}:${target.kind}:${target.number}`}
        target={target}
        cwd={cwd}
        compact={compact}
        label={label}
      />
    );
  }
  if (target) return <WorkItemLinkChip target={target} cwd={cwd} compact={compact} label={label} />;
  if (link.integrationPage)
    return <IntegrationLinkChip target={link.integrationPage} cwd={cwd} label={label} />;
  return <GenericLinkPreview key={`${cwd ?? ""}:${link.url}`} link={link} cwd={cwd} />;
}

/** The pull request a GitHub link names, as the Host's pull request service reads it. */
function githubPullRequestRef(target: CodeHostWorkItem) {
  return { host: "github.com" as const, repo: target.repo, number: target.number };
}

const openOnSite = (url: string) => void openExternal(url).catch(() => undefined);

/**
 * Where a plain click on a work item link opens in the app (`onOpen`), absent when it has no
 * in-app place and the link opens in the browser. A pull request of the chat's project opens in
 * the session's pull request panel (as the watch row and composer line do); any other item, or a
 * pull request the panel cannot show, opens as a document beside the conversation.
 */
function useWorkItemOpener(target: WorkItemLink, cwd: string | undefined): { onOpen?: () => void } {
  const openItem = useContext(ChatIntegrationOpenContext);
  const pullRequestPanel = useContext(PullRequestPanelContext);
  const panel = target.provider === "github" && target.kind === "pr" ? pullRequestPanel : null;
  const elsewhere = () => (openItem ? openItem(target, cwd) : openOnSite(target.url));
  if (panel && target.provider === "github")
    return {
      onOpen: () => {
        const { repo, number, url } = target;
        void pullRequestOpensInPanel(cwd, repo).then(
          (inPanel) => (inPanel ? panel({ kind: "pr", repo, number, url }) : elsewhere()),
          elsewhere,
        );
      },
    };
  return openItem ? { onOpen: () => elsewhere() } : {};
}

function WorkItemLinkChip({
  target,
  cwd,
  compact,
  label,
  accessibleLabel,
  onActivate,
  ...props
}: {
  target: WorkItemLink;
  cwd?: string;
  compact: boolean;
  label?: ReactNode;
  accessibleLabel?: string;
  onActivate?: () => void;
} & Omit<React.ComponentProps<typeof Link>, "href" | "children" | "target">) {
  const t = useT();
  const { onOpen: open } = useWorkItemOpener(target, cwd);
  const provider = WORK_ITEM_PROVIDER_NAMES[target.provider];
  const kind =
    target.kind === "pr"
      ? target.provider === "gitlab"
        ? t("Merge request")
        : t("Pull request")
      : t("Issue");
  const numberRef = target.ref.startsWith("#") || target.ref.startsWith("!");
  return (
    <Link
      {...props}
      href={target.url}
      dir="auto"
      appearance="chip"
      data-user-link-preview
      data-work-item-link={target.provider}
      data-github-work-item-chip={target.provider === "github" ? target.kind : undefined}
      data-compact={compact || undefined}
      aria-label={accessibleLabel ? `${provider} · ${accessibleLabel}` : undefined}
      className={`mx-0.5 inline-flex max-w-full items-center gap-1 ${compact ? "align-middle" : "align-[-0.25em]"}`}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.shiftKey || event.altKey) return;
        event.stopPropagation();
        onActivate?.();
        // Mod-click opens the item on its site, as the session list badge does.
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault();
          openOnSite(target.url);
          return;
        }
        if (!open) return;
        event.preventDefault();
        open();
      }}
      onAuxClick={(event) => {
        if (event.button !== 1 || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        openOnSite(target.url);
      }}
    >
      <Text
        size={compact ? "caption" : "caption"}
        tone={target.kind === "pr" ? "accent" : "neutral"}
        weight="medium"
        {...surfaceAttributes(
          { radius: "row", tone: target.kind === "pr" ? "accent" : "neutral" },
          `inline-flex min-w-0 items-center gap-1 ${compact ? "h-4.5" : "h-5"} px-1.5`,
        )}
      >
        <InboxProviderMark provider={target.provider} className="icon-sm shrink-0" />
        <Text size="inherit" tone="inherit" weight="medium" truncate>
          {provider} · {numberRef ? `${kind} ` : ""}
          {target.ref}
        </Text>
        {target.provider === "github" && target.kind === "pr" ? (
          <PrLiveStatus cwd={cwd} pullRequest={githubPullRequestRef(target)} />
        ) : null}
      </Text>
      {label ? (
        <Text size="caption" tone="secondary" truncate>
          {label}
        </Text>
      ) : null}
    </Link>
  );
}

function GenericLinkPreview({ link, cwd }: { link: UserLink; cwd?: string }) {
  const [metadata, setMetadata] = useState<LinkPreviewMetadata | null>(null);
  const [faviconFailed, setFaviconFailed] = useState(false);
  const [openError, setOpenError] = useState<string>();
  const [serverMenu, setServerMenu] = useState<{ x: number; y: number }>();
  const sessionId = useContext(TranscriptSessionId);
  const development = isHostDevelopmentUrl(link.url);
  const machine = useDevelopmentLinkMachine(cwd, link.url);

  const mounted = useRef(true);
  const requested = useRef(false);
  const restTimer = useRef<number | null>(null);

  // Drops a pending rest timer and ignores a late page title once the chip unmounts.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (restTimer.current !== null) window.clearTimeout(restTimer.current);
    };
  }, []);

  // Fetching a page title and icon contacts the linked host, so it starts only from user
  // intent (a rested pointer or keyboard focus), once per chip, never from mounting.
  const load = () => {
    if (development || requested.current) return;
    requested.current = true;
    void fetchLinkPreviewMetadata(link.url)
      .then((value) => {
        if (mounted.current) setMetadata(value);
      })
      .catch((error) => {
        console.warn("UserLinkPreview operation failed", error);
      });
  };
  const cancelRest = () => {
    if (restTimer.current === null) return;
    window.clearTimeout(restTimer.current);
    restTimer.current = null;
  };

  const openDevelopmentLink = () => {
    if (!cwd) return;
    setOpenError(undefined);
    void openWorkspaceUrl(cwd, link.url, sessionId).catch((error: unknown) => {
      setOpenError(presentRemoteError(error, { explicit: true }));
    });
  };
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.stopPropagation();
    if (!development || !cwd || event.defaultPrevented) return;
    event.preventDefault();
    openDevelopmentLink();
  };

  const title = machine
    ? `${machine} · ${link.url.replace(/^https?:\/\//i, "")}`
    : metadata?.title?.trim() || link.host;
  const favicon = faviconFailed ? null : metadata?.faviconDataUrl;

  const preview = (
    <Tooltip label={title !== link.host ? link.url : undefined}>
      <Link
        href={link.url}
        data-user-link-preview
        unstyled
        {...surfaceAttributes(
          { variant: "card", radius: "pill" },
          "group mx-0.5 inline-flex h-5.5 max-w-full items-center gap-1.5 ps-1.5 pe-2 align-[1px] text-(--transcript-ink-emphasis) no-underline",
        )}
        onClick={open}
        onContextMenu={(event) => {
          if (!isRemoteServerLink(cwd, link.url)) return;
          event.preventDefault();
          event.stopPropagation();
          setServerMenu({ x: event.clientX, y: event.clientY });
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch" || development || requested.current) return;
          cancelRest();
          restTimer.current = window.setTimeout(() => {
            restTimer.current = null;
            load();
          }, TOOLTIP_DELAY_MS);
        }}
        onPointerLeave={cancelRest}
        onFocus={(event) => {
          if (event.target.matches(":focus-visible")) load();
        }}
        onAuxClick={(event) => {
          if (event.button === 1 && development && cwd) open(event);
        }}
      >
        <Text
          as="span"
          size="caption"
          weight="medium"
          className="inline-flex icon-md shrink-0 items-center justify-center overflow-hidden uppercase"
        >
          {favicon ? (
            <img
              src={favicon}
              alt=""
              draggable={false}
              className="icon-sm object-contain"
              onError={() => setFaviconFailed(true)}
            />
          ) : (
            <UserLinkIcon link={link} className="icon-sm" />
          )}
        </Text>
        <Text
          as="span"
          size="inherit"
          tone="inherit"
          weight="medium"
          truncate
          {...linkContentAttributes("user-link-preview-title min-w-0 max-w-72")}
        >
          {title}
        </Text>
      </Link>
    </Tooltip>
  );
  return (
    <>
      {preview}
      {openError ? (
        <FileActionError details={openError} onDismiss={() => setOpenError(undefined)} />
      ) : null}
      {serverMenu && cwd ? (
        <ServerLinkMenu
          {...serverMenu}
          cwd={cwd}
          href={link.url}
          onOpen={openDevelopmentLink}
          onError={setOpenError}
          onClose={() => setServerMenu(undefined)}
        />
      ) : null}
    </>
  );
}

function GithubWorkItemPreview({
  target,
  cwd,
  compact,
  label,
}: {
  target: WorkItemLink & CodeHostWorkItem;
  cwd?: string;
  compact: boolean;
  label?: ReactNode;
}) {
  const workItem = target;
  const t = useT();
  const { onOpen: open } = useWorkItemOpener(target, cwd);
  const mounted = useRef(true);
  const requestStarted = useRef(false);
  const [item, setItem] = useState<GithubWorkItem | null>(() =>
    peekGithubWorkItem(workItem.repo, workItem.kind, workItem.number, cwd || "."),
  );
  const [details, setDetails] = useState<GithubWorkItemDetails | null>(() =>
    peekGithubWorkItemDetails(workItem.repo, workItem.kind, workItem.number, cwd || "."),
  );
  const [loadState, setLoadState] = useState<"idle" | "loading" | "ready" | "unavailable">(
    item || details ? "ready" : "idle",
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = () => {
    if (requestStarted.current) return;
    requestStarted.current = true;
    const cachedItem =
      item ?? peekGithubWorkItem(workItem.repo, workItem.kind, workItem.number, cwd || ".");
    const cachedDetails =
      details ??
      peekGithubWorkItemDetails(workItem.repo, workItem.kind, workItem.number, cwd || ".");
    if (!cachedItem || !cachedDetails) setLoadState("loading");

    void Promise.allSettled([
      cachedItem
        ? Promise.resolve(cachedItem)
        : githubWorkItem(cwd || ".", workItem.repo, workItem.kind, workItem.number),
      cachedDetails
        ? Promise.resolve(cachedDetails)
        : githubWorkItemDetails(cwd || ".", workItem.repo, workItem.kind, workItem.number),
    ]).then(([itemResult, detailsResult]) => {
      if (itemResult.status === "rejected" || detailsResult.status === "rejected") {
        requestStarted.current = false;
      }
      if (!mounted.current) return;
      if (itemResult.status === "fulfilled") setItem(itemResult.value);
      if (detailsResult.status === "fulfilled") {
        setDetails(detailsResult.value);
      }
      setLoadState(
        itemResult.status === "fulfilled" || detailsResult.status === "fulfilled"
          ? "ready"
          : "unavailable",
      );
    });
  };

  // Rested hover or keyboard focus previews the item; opening starts its (cached) load.
  const hover = useHoverCard({
    side: "top",
    align: "start",
    width: 360,
    className: "font-sans",
    "aria-label": t("Work item preview"),
    onOpenChange: (open) => {
      if (open) load();
    },
  });

  const itemTitle = item?.title.trim();
  const openParams = {
    p1: workItem.number,
    p2: workItem.repo,
    p3: itemTitle ? `: ${itemTitle}` : "",
  };
  const openLabel =
    workItem.kind === "pr"
      ? t("Open pull request #{p1} in {p2}{p3}", openParams)
      : t("Open issue #{p1} in {p2}{p3}", openParams);

  return (
    <>
      <WorkItemLinkChip
        {...hover.trigger}
        target={target}
        cwd={cwd}
        compact={compact}
        label={label}
        accessibleLabel={openLabel}
        onActivate={hover.close}
      />
      {hover.card(() => (
        <Text as="div" size="inherit" tone="neutral">
          <GithubWorkItemCard
            parsed={workItem}
            cwd={cwd}
            item={item}
            details={details}
            loadState={loadState}
            open={
              open
                ? () => {
                    hover.close();
                    open();
                  }
                : undefined
            }
            openOnGithub={() => {
              hover.close();
              openOnSite(target.url);
            }}
          />
        </Text>
      ))}
    </>
  );
}

function GithubWorkItemCard({
  parsed,
  cwd,
  item,
  details,
  loadState,
  open,
  openOnGithub,
}: {
  parsed: CodeHostWorkItem;
  cwd?: string;
  item: GithubWorkItem | null;
  details: GithubWorkItemDetails | null;
  loadState: "idle" | "loading" | "ready" | "unavailable";
  /** Shows the item in the app; absent when the link has no place there. */
  open?: () => void;
  openOnGithub: () => void;
}) {
  const t = useT();
  const status = workItemStatus(parsed.kind, item, t);
  const summary = plainTextSummary(details?.body ?? "");
  const updated = item?.updatedAt ? formatRelativeTime(item.updatedAt) : "";
  const assignees = item?.assignees ?? [];
  const labels = item?.labels ?? [];
  const hasBranches = parsed.kind === "pr" && details?.baseRefName && details?.headRefName;

  return (
    <div className="min-w-0 text-start">
      <Text as="div" size="caption" tone="inherit" className="flex min-w-0 items-center gap-2">
        <InboxProviderMark provider="github" className="icon-sm shrink-0" />
        <Text size="inherit" tone="secondary" weight="medium" truncate className="min-w-0 flex-1">
          {parsed.repo}
        </Text>
        {parsed.kind === "pr" ? (
          <PrLiveStatus
            cwd={cwd}
            pullRequest={githubPullRequestRef(parsed)}
            fallback={<WorkItemStatusBadge status={status} />}
          />
        ) : (
          <WorkItemStatusBadge status={status} />
        )}
        {open ? (
          <Button variant="secondary" size="sm" onClick={open}>
            {t("Show details")}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          label={t("Open on GitHub")}
          onClick={openOnGithub}
        >
          <ExternalLink className="icon-sm" />
        </Button>
      </Text>

      {item ? (
        <>
          <Heading size="item" lines={2} className="mt-2">
            {item.title}
          </Heading>
          {summary ? (
            <ClampText as="p" lines={3} expandable={false} size="caption" className="mt-1.5">
              {summary}
            </ClampText>
          ) : null}
        </>
      ) : loadState === "idle" || loadState === "loading" ? (
        <GithubWorkItemCardSkeleton />
      ) : (
        <div className="mt-2">
          <Heading size="item">
            {parsed.kind === "pr" ? t("Pull request") : t("Issue")} #{parsed.number}
          </Heading>
          {summary ? (
            <ClampText as="p" lines={3} expandable={false} size="caption" className="mt-1.5">
              {summary}
            </ClampText>
          ) : null}
        </div>
      )}

      {details?.author || updated ? (
        <Text
          as="div"
          size="caption"
          tone="secondary"
          className="mt-2.5 flex min-w-0 items-center gap-1.5"
        >
          {details?.author ? (
            <GithubPerson name={details.author} avatarUrl={details.authorAvatarUrl} />
          ) : null}
          {details?.author && updated ? <span aria-hidden>·</span> : null}
          {updated ? (
            <span className="shrink-0">
              {t("Updated ")}
              {updated}
            </span>
          ) : null}
        </Text>
      ) : null}

      {hasBranches ? (
        <Text
          as="div"
          size="caption"
          tone="secondary"
          {...surfaceAttributes(
            { radius: "row", variant: "inset" },
            "mt-2 flex min-w-0 items-center gap-1.5 px-2 py-1.5",
          )}
        >
          <GitCompare className="icon-sm shrink-0" aria-hidden="true" />
          <Text size="inherit" tone="inherit" truncate className="min-w-0 font-mono">
            {details.baseRefName} ← {details.headRefName}
          </Text>
        </Text>
      ) : null}

      {labels.length > 0 || assignees.length > 0 ? (
        <div className="mt-2.5 flex min-w-0 items-center gap-1.5">
          <BadgeList
            label={t("Labels")}
            max={3}
            className="min-w-0 flex-1"
            items={labels.map((label, index) => ({
              id: `${index}:${label.name}`,
              label: label.name,
              icon: (
                <span
                  aria-hidden="true"
                  {...surfaceAttributes(
                    { radius: "pill", variant: "user-color" },
                    "size-1.5 shrink-0",
                  )}
                  style={{ "--surface-user-color": labelColor(label.color) } as React.CSSProperties}
                />
              ),
            }))}
          />
          {assignees.length > 0 ? (
            <div
              className="flex shrink-0 -space-x-1"
              aria-label={t("Assigned to {p0}", {
                p0: assignees.map((person) => person.login).join(", "),
              })}
            >
              {assignees.slice(0, 3).map((person) => (
                <GithubAvatar
                  key={person.login}
                  name={person.login}
                  avatarUrl={person.avatarUrl}
                  size={18}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function GithubWorkItemCardSkeleton() {
  const t = useT();
  return <Skeleton lines={3} label={t("Loading GitHub details")} className="mt-2.5" />;
}

function GithubPerson({ name, avatarUrl }: { name: string; avatarUrl?: string }) {
  useLocale();
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <GithubAvatar name={name} avatarUrl={avatarUrl} size={16} />
      <Text size="inherit" tone="secondary" weight="medium" truncate className="min-w-0">
        {name}
      </Text>
    </span>
  );
}

function GithubAvatar({
  name,
  avatarUrl,
  size,
}: {
  name: string;
  avatarUrl?: string;
  size: number;
}) {
  useLocale();
  const [failed, setFailed] = useState(!avatarUrl);
  if (!avatarUrl || failed) {
    return (
      <Text
        as="span"
        size="glyph"
        tone="secondary"
        weight="medium"
        aria-hidden="true"
        {...surfaceAttributes(
          { radius: "pill", frame: "card", edge: "all", variant: "card" },
          "grid shrink-0 place-items-center size-(--avatar-size) border-(--ui-tone-neutral-border)",
        )}
        style={
          {
            "--avatar-size": `${size}px`,
            "--text-glyph-size": `${Math.max(8, size * 0.45)}px`,
          } as React.CSSProperties
        }
      >
        {name.trim().charAt(0).toUpperCase() || "?"}
      </Text>
    );
  }
  return (
    <img
      src={avatarUrl}
      alt=""
      width={size}
      height={size}
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setFailed(true)}
      {...surfaceAttributes(
        { radius: "circle", frame: "card", variant: "card" },
        "shrink-0 object-cover [width:var(--layout-width)] [height:var(--layout-height)]",
      )}
      style={
        {
          "--layout-width": size === undefined ? undefined : size + "px",
          "--layout-height": size === undefined ? undefined : size + "px",
        } as CSSProperties
      }
    />
  );
}

type Translate = typeof t;

function WorkItemStatusBadge({ status }: { status: ReturnType<typeof workItemStatus> }) {
  return (
    <Badge tone="neutral" icon={<status.Icon tone={status.tone} aria-hidden="true" />}>
      {status.label}
    </Badge>
  );
}

function workItemStatus(
  kind: CodeHostWorkItem["kind"],
  item: GithubWorkItem | null,
  t: Translate,
): { Icon: IconComponent; label: string; tone: TextTone } {
  if (!item) {
    return {
      Icon: kind === "pr" ? GitPullRequest : CircleDot,
      label: kind === "pr" ? t("Pull request") : t("Issue"),
      tone: "secondary",
    };
  }
  if (item?.draft) {
    return {
      Icon: GitPullRequestDraft,
      label: t("Draft"),
      tone: "secondary",
    };
  }
  if (item?.state === "merged") {
    return {
      Icon: GitMerge,
      label: t("Merged"),
      tone: "accent",
    };
  }
  if (item?.state === "closed") {
    return {
      Icon: kind === "pr" ? GitPullRequestClosed : CircleX,
      label: t("Closed"),
      tone: "danger",
    };
  }
  return {
    Icon: kind === "pr" ? GitPullRequest : CircleDot,
    label: t("Open"),
    tone: "success",
  };
}

function plainTextSummary(value: string): string {
  return value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/[`*_>#~|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function labelColor(value: string): string {
  return /^[\da-f]{6}$/i.test(value.trim()) ? `#${value.trim()}` : "currentColor";
}
