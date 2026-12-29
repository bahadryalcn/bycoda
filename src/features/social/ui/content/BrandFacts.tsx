import type { SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { Text } from "../../../../shared/ui/Text";
import type { PublicFact } from "../../model/social";
import type { ContentDraft } from "./contentDraft";

/** The verified brand facts this post is based on. */
export function BrandFacts({
  facts,
  draft,
  onDraft,
  disabled,
}: {
  facts: PublicFact[];
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  disabled: boolean;
}) {
  if (!facts.length) return null;
  return (
    <FieldGroup legend={t("Brand facts")} gap="sm" disabled={disabled}>
      {facts.map((fact) => (
        <Checkbox
          key={fact.id}
          size="body"
          leading="inherit"
          className="content-check"
          checked={draft.factIds.includes(fact.id)}
          onChange={(event) => {
            const { checked } = event.target;
            onDraft((current) => ({
              ...current,
              factIds: checked
                ? [...current.factIds, fact.id]
                : current.factIds.filter((id) => id !== fact.id),
            }));
          }}
          label={
            <span>
              <Text as="span" weight="medium">
                {fact.topic}
              </Text>{" "}
              {fact.text}
            </span>
          }
        />
      ))}
    </FieldGroup>
  );
}
