import { MetaLine } from "../../../shared/ui/MetaLine";
import { InlineAction } from "../../../shared/ui/ActionHost";
import { providerLabel } from "../../../shared/lib/providerLabel";
import { t, useLocale } from "../../../shared/i18n";
import { CollectionRow } from "../../../shared/ui/CollectionRow";
import { X } from "../../../shared/ui/icons";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import type { InboxComposerCard } from "../model/githubTasks";
import { InboxProviderMark } from "./InboxProviderMark";

type Props = {
  card: InboxComposerCard;
  onDismiss?: () => void;
  /** In a sent message, whose bubble already has its own spacing. */
  embedded?: boolean;
};

export function InboxMiniCard({ card, onDismiss, embedded = false }: Props) {
  useLocale();
  const kindLabel =
    card.kind === "pr"
      ? card.provider === "gitlab"
        ? t("Merge request")
        : t("Pull request")
      : t("Issue");
  const serviceLabel = providerLabel(card.provider);

  return (
    <div data-inbox-card className={embedded ? undefined : "px-3 pt-2"}>
      <CollectionRow
        leading={<InboxProviderMark provider={card.provider} className="icon-sm" />}
        title={card.title}
        secondary={<MetaLine items={[kindLabel, card.identifier, card.source]} />}
        action={
          onDismiss ? (
            <InlineAction
              label={t("Remove {p0} {p1}", { p0: kindLabel, p1: card.identifier })}
              type="button"
              onClick={onDismiss}
            >
              <X className="icon-xs" strokeWidth={1.5} />
            </InlineAction>
          ) : undefined
        }
        primary={{
          tooltip: t("Open in {p0}", { p0: serviceLabel }),
          type: "button",
          "aria-label": t("Open {p0} {p1} in {p2}", {
            p0: kindLabel,
            p1: card.identifier,
            p2: serviceLabel,
          }),
          disabled: !card.url,
        }}
        onOpen={() => {
          if (card.url) openUrlSafely(card.url);
        }}
      />
    </div>
  );
}
