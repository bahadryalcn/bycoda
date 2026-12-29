import { SocialStatusDot } from "../common/SocialStatusDot";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { t } from "../../../../shared/i18n";
import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { ListBullet } from "../../../../shared/ui/icons";
import { Button } from "../../../../shared/ui/Button";
import { ContinuousList } from "../../../../shared/ui/ContinuousList";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { SocialAvatar } from "../common/SocialAvatar";
import { groupInboxItemsByPost, statusText, statusTone } from "./inboxModel";
import type { InboxGroupMode, InboxItem } from "./inboxTypes";
import "./inbox.css";

/** Typical row height with a two-line preview and a tag line; the virtualizer measures the real rows. */
const ROW_ESTIMATE = 96;

/**
 * One conversation. The tags popover sits beside its row button.
 */
function InboxRow({
  item,
  selected,
  draftReady,
  onSelect,
}: {
  item: InboxItem;
  selected: boolean;
  draftReady?: boolean;
  onSelect(threadId: string): void;
}) {
  const unread = item.status === "unread";
  const name = item.person?.name ?? item.title;
  return (
    <div className="inbox-row-item">
      <Button
        variant="item"
        layout="inline"
        className="inbox-row"
        selected={selected}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(item.threadId)}
      >
        <SocialAvatar name={name} platform={item.platform} size="md" />
        <span className="inbox-row-body">
          <span className="inbox-row-top">
            {unread ? <SocialStatusDot label={t("Unread")} /> : null}
            <Text
              as="span"
              size="secondary"
              tone={unread ? "primary" : "secondary"}
              weight={unread ? "medium" : "regular"}
              truncate
              className="inbox-row-title"
              data-unread={unread || undefined}
            >
              {name}
            </Text>
            <Timestamp
              className="inbox-row-time"
              size="caption"
              tone="muted"
              leading="inherit"
              value={item.at}
              format="relative"
            />
          </span>
          {item.person && item.title !== name && item.title !== item.preview ? (
            <Text size="secondary" tone="secondary" leading="inherit" truncate>
              {item.title}
            </Text>
          ) : null}
          <Text size="caption" tone="muted" leading="inherit" truncate>
            {draftReady ? t("Draft ready") : item.kind === "comment" ? t("Comment") : t("Message")}{" "}
            · {item.preview}
          </Text>
          {unread ? null : (
            <span className="inbox-row-meta">
              <SocialStatusDot tone={statusTone(item.status)} label={statusText(item.status)} />
            </span>
          )}
        </span>
      </Button>
      {item.tags.length > 0 ? (
        <InfoPopover
          className="inbox-row-tags"
          label={t("Tags")}
          icon={<ListBullet className="icon-sm" aria-hidden />}
        >
          <ul>
            {item.tags.map((tag) => (
              <li key={tag}>{tag}</li>
            ))}
          </ul>
        </InfoPopover>
      ) : null}
    </div>
  );
}

type GroupedInboxEntry =
  | { entryKind: "header"; key: string; title: string; count: number }
  | { entryKind: "item"; key: string; item: InboxItem };

/** Compact conversation list. One row per thread, flat or grouped by post context. */
export function InboxList({
  items,
  draftIds,
  selectedId,
  stateKey,
  groupMode = "all",
  loading,
  hasMore,
  loadingMore,
  onSelect,
  onMore,
}: {
  items: InboxItem[];
  draftIds?: ReadonlySet<string>;
  selectedId?: string;
  /** Scopes the window and retained scroll: account and status filters, not the search text. */
  stateKey: string;
  /** Flat list ("all") or grouped under post headers ("by_post"). */
  groupMode?: InboxGroupMode;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onSelect(threadId: string): void;
  onMore(): void;
}) {
  if (loading)
    return (
      <Skeleton
        label={t("Loading conversations…")}
        placeholder={<SkeletonList leading="avatar" lines={2} rows={6} trailing="text" seed={11} />}
      />
    );
  if (groupMode === "by_post") {
    const entries: GroupedInboxEntry[] = [];
    for (const group of groupInboxItemsByPost(items)) {
      if (group.title)
        entries.push({
          entryKind: "header",
          key: group.key,
          title: group.title,
          count: group.items.length,
        });
      for (const item of group.items) {
        entries.push({ entryKind: "item", key: item.threadId, item });
      }
    }
    return (
      <div className="inbox-list">
        <ContinuousList
          fill
          label={t("Conversations")}
          items={entries}
          itemKey={(entry) => entry.key}
          stateKey={stateKey}
          requiredKey={selectedId ?? null}
          estimateSize={ROW_ESTIMATE}
          hasMore={hasMore}
          loading={loadingMore}
          onLoadMore={onMore}
          renderItem={(entry) =>
            entry.entryKind === "header" ? (
              <div className="inbox-group-header">
                <SectionLabel count={entry.count}>{entry.title}</SectionLabel>
              </div>
            ) : (
              <InboxRow
                item={entry.item}
                draftReady={draftIds?.has(entry.item.threadId)}
                selected={entry.item.threadId === selectedId}
                onSelect={onSelect}
              />
            )
          }
        />
      </div>
    );
  }
  return (
    <div className="inbox-list">
      <ContinuousList
        fill
        label={t("Conversations")}
        items={items}
        itemKey={(item) => item.threadId}
        stateKey={stateKey}
        requiredKey={selectedId ?? null}
        estimateSize={ROW_ESTIMATE}
        hasMore={hasMore}
        loading={loadingMore}
        onLoadMore={onMore}
        renderItem={(item) => (
          <InboxRow
            item={item}
            draftReady={draftIds?.has(item.threadId)}
            selected={item.threadId === selectedId}
            onSelect={onSelect}
          />
        )}
      />
    </div>
  );
}
