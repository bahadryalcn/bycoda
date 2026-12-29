import { useDeferredValue, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { Select } from "../../../../shared/ui/Select";
import { Text } from "../../../../shared/ui/Text";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { LibraryItem } from "../../model/publishingKit";
import type { SocialMedia } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { SocialMediaEditor } from "../../model/socialMediaEditor";
import type { ContentMedia } from "./contentDraft";
import {
  isAttached,
  libraryPickProblem,
  mediaFromLibrary,
  type LibraryPickRules,
} from "./contentLibrary";
import { MediaThumb } from "./MediaThumb";
import { kitErrorText, useMediaLibrary } from "./useContentKit";

/** Attaches saved media to the post. It stays open, so several pictures can be picked in a row. */
export function MediaLibraryDialog({
  client,
  editor,
  projectId,
  rules,
  onPick,
  onClose,
}: {
  client: SocialClient;
  editor: SocialMediaEditor;
  projectId?: string;
  rules: LibraryPickRules;
  onPick: (media: ContentMedia) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<SocialMedia["kind"] | "">("");
  const [pickError, setPickError] = useState<string>();
  const pending = useSocialPending();
  const library = useMediaLibrary(client, {
    projectId,
    kind: kind || undefined,
    query: useDeferredValue(search.trim()),
  });
  const items = library.data?.pages.flatMap((page) => page.items) ?? [];
  const attaching = pending.any;
  const pick = (item: LibraryItem) =>
    void pending
      .run(item.id, async () => {
        setPickError(undefined);
        // The post holds its own claim, so removing the item from the library keeps the file.
        if (item.media.uploadId) await editor.claimExisting(item.media.uploadId);
        onPick(mediaFromLibrary(item));
      })
      .catch((caught: unknown) => setPickError(kitErrorText(caught)));
  return (
    <Modal
      title={t("Library")}
      size="lg"
      height="tall"
      closeDisabled={attaching}
      onClose={onClose}
      footer={
        <ModalActions>
          <Button
            variant="primary"
            size="sm"
            disabled={attaching}
            disabledReason={t("Wait for the current action to finish.")}
            onClick={onClose}
          >
            {t("Done")}
          </Button>
        </ModalActions>
      }
    >
      <div className="content-library">
        <div className="content-library-filters">
          <SearchInput
            standalone
            appearance="field"
            containerClassName="content-library-search"
            aria-label={t("Search the library")}
            placeholder={t("Search")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Select
            label={t("Media type")}
            hideLabel
            value={kind}
            options={[
              { value: "", label: t("All") },
              { value: "image", label: t("Images") },
              { value: "video", label: t("Videos") },
              { value: "document", label: t("Documents") },
            ]}
            onValueChange={(value) => setKind(value as SocialMedia["kind"] | "")}
          />
        </div>
        {pickError ? (
          <InlineError details={pickError}>{t("The file could not be attached.")}</InlineError>
        ) : null}
        {items.length ? (
          <ul className="content-library-grid">
            {items.map((item) => {
              const attached = isAttached(item, rules.media);
              const problem = libraryPickProblem(item, rules);
              const closed =
                problem ??
                (attaching && !pending.is(item.id)
                  ? t("Wait for the current action to finish.")
                  : undefined);
              return (
                <li key={item.id}>
                  <Button
                    variant="item"
                    layout="media"
                    size="sm"
                    className="content-library-item"
                    aria-label={t("Attach {p0}", { p0: item.name })}
                    aria-pressed={attached}
                    loading={pending.is(item.id)}
                    disabled={!!closed}
                    disabledReason={closed}
                    data-blocked={problem && !attached ? "" : undefined}
                    onClick={() => pick(item)}
                  >
                    <MediaThumb client={client} media={item.media} />
                    <Text size="secondary" truncate>
                      {item.name}
                    </Text>
                    {/* Seen without hovering: what is in the post already, and why a file cannot be. */}
                    {attached ? (
                      <Text size="caption" tone="success">
                        {t("Attached (media)")}
                      </Text>
                    ) : problem ? (
                      <Text size="caption" tone="muted">
                        {problem}
                      </Text>
                    ) : null}
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <CollectionFooter
          empty={!items.length}
          emptyMessage={search.trim() || kind ? t("No matches") : t("The library is empty.")}
          loading={library.isFetching}
          error={library.error ? kitErrorText(library.error) : null}
          onRetry={() => void library.refetch().catch(() => undefined)}
          hasMore={library.hasNextPage}
          onLoadMore={() => void library.fetchNextPage().catch(() => undefined)}
        />
      </div>
    </Modal>
  );
}
