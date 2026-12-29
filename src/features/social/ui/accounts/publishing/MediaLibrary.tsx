import { useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { t } from "../../../../../shared/i18n";
import { BadgeList } from "../../../../../shared/ui/BadgeList";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { CollectionFooter } from "../../../../../shared/ui/ContinuousList";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { Modal } from "../../../../../shared/ui/Modal";
import { SearchInput } from "../../../../../shared/ui/SearchInput";
import { SegmentedControl } from "../../../../../shared/ui/SegmentedControl";
import { DataTable, DataTableRow } from "../../../../../shared/ui/SortableDataTable";
import { TagInput } from "../../../../../shared/ui/TagInput";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import { Timestamp } from "../../../../../shared/ui/Timestamp";
import type { LibraryItem } from "../../../model/publishingKit";
import type { SocialMedia } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { invalidateKit } from "../../common/kitCache";
import { RecordActions, RecordDialogActions } from "../../common/RecordControls";
import { MediaThumb } from "../../content/MediaThumb";
import { kitErrorText, useMediaLibrary } from "../../content/useContentKit";
import { useAccountWrite } from "../useAccountWrite";
import "../../content/editor.css";

/** The Host's own limits for one item. */
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;

function kindText(kind: SocialMedia["kind"]): string {
  switch (kind) {
    case "image":
      return t("Image");
    case "video":
      return t("Video");
    case "document":
      return t("Document");
    case "audio":
      return t("Audio");
  }
}

function Tags({ item }: { item: LibraryItem }) {
  return item.tags.length ? (
    <BadgeList
      size="xs"
      label={t("Tags")}
      items={item.tags.map((tag) => ({ id: tag, label: tag }))}
    />
  ) : null;
}

/** Media saved for later posts: find, rename, tag and delete. The post editor adds and picks it. */
export function MediaLibrary({
  client,
  projectId,
  disabledReason,
  onOpenClips,
}: {
  client: SocialClient;
  projectId?: string;
  /** Why items cannot be changed now; undefined while they can. */
  disabledReason?: string;
  /** Optional shortcut to Clips when the library has no files yet. */
  onOpenClips?: () => void;
}) {
  const cache = useQueryClient();
  const [view, setView] = useState("grid");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<LibraryItem>();
  const query = useDeferredValue(search.trim());
  const library = useMediaLibrary(client, { projectId, query });
  const confirmation = useConfirm();
  const items = library.data?.pages.flatMap((page) => page.items) ?? [];
  const trulyEmpty =
    !query && !search.trim() && !items.length && !library.isFetching && !library.error;

  const remove = (item: LibraryItem) =>
    void confirmation
      .confirm({
        title: t("Delete {p0} from the library?", { p0: item.name }),
        message: t("It can no longer be picked for new posts."),
        consequences: [t("Posts that already use this file keep it.")],
        confirmLabel: t("Delete"),
        onConfirm: async () => {
          await client.request("library.delete", { id: item.id });
          invalidateKit(cache, client);
        },
      })
      .catch(() => undefined);
  const actions = (item: LibraryItem) => (
    <span className="inline-flex shrink-0 items-center">
      <RecordActions
        name={item.name}
        disabledReason={disabledReason}
        onEdit={() => setEditing(item)}
        onDelete={() => remove(item)}
      />
    </span>
  );

  if (trulyEmpty) {
    return (
      <EmptyState
        context="page"
        title={t("No media yet")}
        description={t("The library is empty. Save media to it from the post editor.")}
        action={onOpenClips ? { label: t("Make clips"), onClick: onOpenClips } : undefined}
      />
    );
  }

  return (
    <div className="content-library">
      <div className="content-library-filters">
        <SearchInput
          standalone
          appearance="field"
          containerClassName="content-library-search"
          aria-label={t("Search the library")}
          placeholder={t("Search")}
          value={search}
          maxLength={200}
          onChange={(event) => setSearch(event.target.value)}
        />
        <SegmentedControl
          label={t("Library view")}
          value={view}
          onValueChange={setView}
          options={[
            { value: "grid", label: t("Grid") },
            { value: "list", label: t("List") },
          ]}
        />
      </div>
      {!items.length ? null : view === "grid" ? (
        <ul className="content-library-grid" aria-label={t("Media library")}>
          {items.map((item) => (
            <li key={item.id} className="flex min-w-0 flex-col gap-(--space-1)">
              <MediaThumb client={client} media={item.media} />
              <Text size="secondary" truncate>
                {item.name}
              </Text>
              <Tags item={item} />
              <span className="mt-auto flex min-w-0 items-center justify-between gap-(--space-1)">
                <Text as="span" size="caption" tone="muted">
                  {kindText(item.media.kind)}
                </Text>
                {actions(item)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <DataTable
          caption={t("Media library")}
          headers={[
            { label: t("Name") },
            { label: t("Type") },
            { label: t("Tags") },
            { label: t("Added") },
            { label: t("Actions"), hidden: true },
          ]}
        >
          {items.map((item) => (
            <DataTableRow
              key={item.id}
              cells={[
                <span key="name" className="flex min-w-0 items-center gap-(--space-2)">
                  <span className="w-10 shrink-0">
                    <MediaThumb client={client} media={item.media} />
                  </span>
                  <Text as="span" size="secondary" truncate>
                    {item.name}
                  </Text>
                </span>,
                kindText(item.media.kind),
                <Tags key="tags" item={item} />,
                <Timestamp key="added" value={item.createdAt} format="date" />,
                actions(item),
              ]}
            />
          ))}
        </DataTable>
      )}
      <CollectionFooter
        empty={!items.length}
        emptyMessage={
          query
            ? t("No matches")
            : t("The library is empty. Save media to it from the post editor.")
        }
        loading={library.isFetching}
        error={library.error ? kitErrorText(library.error) : null}
        onRetry={() => void library.refetch().catch(() => undefined)}
        hasMore={library.hasNextPage}
        onLoadMore={() => void library.fetchNextPage().catch(() => undefined)}
      />
      {editing ? (
        <LibraryItemDialog
          client={client}
          item={editing}
          disabledReason={disabledReason}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
      {confirmation.dialog}
    </div>
  );
}

function LibraryItemDialog({
  client,
  item,
  disabledReason,
  onClose,
}: {
  client: SocialClient;
  item: LibraryItem;
  disabledReason?: string;
  onClose: () => void;
}) {
  const cache = useQueryClient();
  const [name, setName] = useState(item.name);
  const [tags, setTags] = useState(item.tags);
  const { failureTitle, details, is, write } = useAccountWrite(t("The item could not be saved."));
  const saving = is("item");
  const save = () =>
    void write("item", () =>
      client.request<LibraryItem>("library.update", { id: item.id, name: name.trim(), tags }),
    )
      .then((saved) => {
        if (!saved) return;
        invalidateKit(cache, client);
        onClose();
      })
      .catch(() => undefined);
  return (
    <Modal
      title={t("Edit media")}
      size="md"
      closeDisabled={saving}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <RecordDialogActions
          failureTitle={failureTitle}
          details={details}
          blocked={disabledReason ?? (name.trim() ? undefined : t("Enter a name."))}
          saving={saving}
          onCancel={onClose}
          onSave={save}
        />
      }
    >
      <div className="flex min-w-0 flex-col gap-(--space-3)">
        <TextField
          label={t("Name")}
          value={name}
          maxLength={200}
          disabled={saving}
          onChange={(event) => setName(event.target.value)}
        />
        <TagInput
          label={t("Tags")}
          value={tags}
          maxTags={MAX_TAGS}
          inputProps={{ disabled: saving, maxLength: MAX_TAG_LENGTH }}
          onValueChange={setTags}
        />
      </div>
    </Modal>
  );
}
