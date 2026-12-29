import { Text } from "../../../../shared/ui/Text";
import { useMemo } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { StatusText } from "../../../../shared/ui/StatusText";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { Button } from "../../../../shared/ui/Button";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import { InlineError } from "../../../../shared/ui/InlineError";
import { SortableDataTable, type DataColumn } from "../../../../shared/ui/SortableDataTable";
import { OverflowTooltip } from "../../../../shared/ui/Tooltip";
import type { SocialPerson } from "../../model/audience";
import { stageLabel, stageStatusTone, stageTone, visibleTags } from "./audienceModel";
import { PlatformMarks } from "../common/PlatformIcon";
import { SocialAvatar } from "../common/SocialAvatar";
import "./audience.css";

export type PeopleTableProps = {
  people: readonly SocialPerson[];
  selected: ReadonlySet<string>;
  activePersonId?: string;
  hasMore: boolean;
  loadingMore: boolean;
  moreError?: string;
  onToggle: (personId: string) => void;
  onToggleAll: (personIds: readonly string[], checked: boolean) => void;
  onOpen: (personId: string) => void;
  onLoadMore: () => void;
};

/** Date-only "Updated" caption (year only when it is not the current one); the full time is the title. */
function UpdatedDate({ value }: { value: number }) {
  return (
    <Timestamp
      size="caption"
      tone="muted"
      leading="inherit"
      className="audience-nowrap"
      value={value}
      format="date"
    />
  );
}

/** The sortable columns read their value from the row by key; the cells render from `person`. */
type PersonRow = {
  id: string;
  name: string;
  stage: string;
  updatedAt: number;
  person: SocialPerson;
};

function PersonCell({ person, onOpen }: { person: SocialPerson; onOpen: (id: string) => void }) {
  const handle = person.handles.find((item) => item.username)?.username;
  const caption = handle ? `@${handle.replace(/^@/, "")}` : person.emails[0]?.address;
  return (
    <div className="audience-person">
      <SocialAvatar name={person.name} size="sm" />
      <div className="audience-person-text">
        <OverflowTooltip label={person.name}>
          <Button variant="link" size="sm" truncate onClick={() => onOpen(person.id)}>
            {person.name}
          </Button>
        </OverflowTooltip>
        {caption ? (
          <OverflowTooltip label={caption}>
            <Text size="caption" tone="muted" leading="inherit" truncate>
              {caption}
            </Text>
          </OverflowTooltip>
        ) : null}
      </div>
    </div>
  );
}

function AccountsCell({ person }: { person: SocialPerson }) {
  const platforms = [...new Set(person.handles.map((handle) => handle.platform))];
  return platforms.length ? <PlatformMarks platforms={platforms} size="xs" /> : "–";
}

function TagsCell({ person }: { person: SocialPerson }) {
  if (!person.tags.length) return "–";
  const { shown, hidden } = visibleTags(person.tags, 2);
  const inline = shown.join(", ");
  return (
    <span className="audience-tags-cell">
      <OverflowTooltip label={inline}>
        <Text size="caption" tone="secondary" leading="inherit" truncate>
          {inline}
        </Text>
      </OverflowTooltip>
      {hidden > 0 ? (
        <InfoPopover
          label={t("All tags")}
          icon={
            <Text size="caption" tone="muted" leading="inherit" className="audience-nowrap">
              +{formatNumber(hidden)}
            </Text>
          }
        >
          <ul className="audience-list">
            {person.tags.map((tag) => (
              <li key={tag}>{tag}</li>
            ))}
          </ul>
        </InfoPopover>
      ) : null}
    </span>
  );
}

/**
 * Sort key that matches no column: every row compares as empty, so the Host order stays as it is.
 * Used while more pages remain, because a sort would only reorder the loaded page.
 */
const HOST_ORDER = { key: "", direction: "asc" } as const;

/**
 * Compact people table. Rows open the person panel; checkboxes select for bulk actions.
 * Name, Status and Updated sort once every page is loaded. Until then the headers are
 * not sortable and the Host order is shown.
 */
// shortcut: sorting waits for the last page; move the sort key into the people.list keyset cursor to sort across pages.
export function PeopleTable({
  people,
  selected,
  activePersonId,
  hasMore,
  loadingMore,
  moreError,
  onToggle,
  onToggleAll,
  onOpen,
  onLoadMore,
}: PeopleTableProps) {
  const rows = useMemo<PersonRow[]>(
    () =>
      people.map((person) => ({
        id: person.id,
        name: person.name,
        stage: stageLabel(person.stage),
        updatedAt: person.updatedAt,
        person,
      })),
    [people],
  );
  const columns = useMemo<DataColumn<PersonRow>[]>(
    () => [
      {
        key: "name",
        sizing: "flex",
        sortable: !hasMore,
        label: t("Name"),
        render: (_, row) => <PersonCell person={row.person} onOpen={onOpen} />,
      },
      {
        key: "accounts",
        sizing: "content",
        label: t("Accounts"),
        sortable: false,
        hideBelow: "sm",
        render: (_, row) => <AccountsCell person={row.person} />,
      },
      {
        key: "stage",
        sizing: "content",
        sortable: !hasMore,
        label: t("Status"),
        render: (_, row) => (
          <StatusText
            tone={stageStatusTone(row.person.stage)}
            icon={<StatusDot tone={stageTone(row.person.stage)} />}
          >
            {stageLabel(row.person.stage)}
          </StatusText>
        ),
      },
      {
        key: "tags",
        sizing: "content",
        label: t("Tags"),
        sortable: false,
        hideBelow: "md",
        render: (_, row) => <TagsCell person={row.person} />,
      },
      {
        key: "updatedAt",
        sizing: "content",
        sortable: !hasMore,
        label: t("Updated"),
        render: (_, row) => <UpdatedDate value={row.person.updatedAt} />,
      },
    ],
    [onOpen, hasMore],
  );
  // The table reports the whole selection; translate it into the per-person calls the screen uses.
  const onSelectionChange = (keys: string[]) => {
    const next = new Set(keys);
    const added = people.filter((p) => next.has(p.id) && !selected.has(p.id)).map((p) => p.id);
    const removed = people.filter((p) => !next.has(p.id) && selected.has(p.id)).map((p) => p.id);
    if (added.length === 1 && !removed.length) onToggle(added[0]!);
    else if (removed.length === 1 && !added.length) onToggle(removed[0]!);
    else if (added.length) onToggleAll(added, true);
    else if (removed.length) onToggleAll(removed, false);
  };
  return (
    <SortableDataTable
      rows={rows}
      columns={columns}
      rowKey="id"
      caption={t("People")}
      sortState={hasMore ? HOST_ORDER : undefined}
      scrollKey="social:people"
      selectable
      selectedKeys={[...selected]}
      onSelectionChange={onSelectionChange}
      selectAllLabel={t("Select all people on this page")}
      rowLabel={(row) => t("Select {p0}", { p0: row.name })}
      selectionFooter={false}
      onRowActivate={(key) => onOpen(key)}
      activeKey={activePersonId}
      footer={
        moreError ? (
          <InlineError details={moreError} retry={{ onRetry: onLoadMore, pending: loadingMore }}>
            {t("Could not load more people.")}
          </InlineError>
        ) : hasMore ? (
          <CollectionFooter
            standalone
            hasMore
            onLoadMore={onLoadMore}
            loadMoreLabel={t("Load more people")}
            loadMoreButtonProps={{ variant: "secondary", loading: loadingMore }}
          />
        ) : null
      }
    />
  );
}
