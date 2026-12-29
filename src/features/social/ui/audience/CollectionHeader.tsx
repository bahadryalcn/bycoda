import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Heading } from "../../../../shared/ui/Heading";
import { Pencil, Trash2 } from "../../../../shared/ui/icons";
import { Text } from "../../../../shared/ui/Text";
import type { SocialList } from "../../model/audience";
import { collectionKind, filterSummary, listDisplayName } from "./audienceModel";
import "./audience.css";

export type CollectionHeaderProps = {
  /** The open list or smart list; undefined renders nothing (All people needs no repeated header). */
  list: SocialList | undefined;
  onEdit: (list: SocialList) => void;
  onDelete: (list: SocialList) => void;
};

/**
 * Plain words about a collection only where they add something: why the Commenters list is locked
 * and what a smart list matches. Plain lists need no sentence.
 */
function collectionSummary(list: SocialList): string | undefined {
  const kind = collectionKind(list);
  if (kind === "commenters")
    return t("Filled by the Commenters rule. It cannot be renamed or deleted.");
  if (kind === "list") return undefined;
  const parts = filterSummary(list.filter);
  return parts.length
    ? t("Smart list. Matches all of: {p0}.", { p0: parts.join("; ") })
    : t("Smart list. Updates by itself as people change.");
}

/** Title strip above the people table when a specific list or smart list is open. */
export function CollectionHeader({ list, onEdit, onDelete }: CollectionHeaderProps) {
  if (!list) return null;
  const kind = collectionKind(list);
  const summary = collectionSummary(list);
  return (
    <header className="audience-collection-head">
      <div className="audience-collection-title">
        <Heading as="h2" size="section" truncate>
          {listDisplayName(list)}
        </Heading>
        {kind !== "commenters" ? (
          <span className="audience-collection-actions">
            <Button
              variant="ghost"
              size="sm"
              startIcon={<Pencil className="icon-sm" aria-hidden="true" />}
              onClick={() => onEdit(list)}
            >
              {kind === "segment" ? t("Edit smart list") : t("Rename")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              tone="danger"
              startIcon={<Trash2 className="icon-sm" aria-hidden="true" />}
              onClick={() => onDelete(list)}
            >
              {t("Delete")}
            </Button>
          </span>
        ) : null}
      </div>
      {summary ? (
        <Text as="p" size="caption" tone="secondary" leading="snug" className="audience-muted">
          {summary}
        </Text>
      ) : null}
    </header>
  );
}
