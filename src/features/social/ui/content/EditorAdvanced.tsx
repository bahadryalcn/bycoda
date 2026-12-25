import { t } from "../../../../shared/i18n";
import { Text } from "../../../../shared/ui/Text";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { TextField } from "../../../../shared/ui/TextField";
import type { SocialSnapshot } from "../../model/social";
import type { ContentDraft } from "./contentDraft";
import { RepeatField } from "./RepeatField";

export type EditorAdvancedProps = {
  draft: ContentDraft;
  onDraft: (next: ContentDraft) => void;
  snapshot?: SocialSnapshot;
  projectId?: string;
  disabled: boolean;
};

/** Optional settings, closed by default: campaign name, repeat, brand facts and UTM. */
export function EditorAdvanced({
  draft,
  onDraft,
  snapshot,
  projectId,
  disabled,
}: EditorAdvancedProps) {
  const facts = snapshot?.profiles.find((profile) => profile.projectId === projectId)?.facts ?? [];
  const { utm } = draft;
  const setUtm = (patch: Partial<typeof utm>) => onDraft({ ...draft, utm: { ...utm, ...patch } });
  return (
    <Disclosure summary={t("More options")}>
      <div className="content-advanced-body">
        <TextField
          label={t("Campaign name")}
          disabled={disabled}
          value={draft.name}
          onChange={(event) => onDraft({ ...draft, name: event.target.value })}
        />
        <RepeatField draft={draft} onDraft={onDraft} disabled={disabled} />
        {facts.length ? (
          <FieldGroup
            legend={t("Brand facts")}
            gap="sm"
            className="content-advanced-group"
            disabled={disabled}
          >
            {facts.map((fact) => (
              <Checkbox
                checked={draft.factIds.includes(fact.id)}
                onChange={(event) =>
                  onDraft({
                    ...draft,
                    factIds: event.target.checked
                      ? [...draft.factIds, fact.id]
                      : draft.factIds.filter((id) => id !== fact.id),
                  })
                }
                label={
                  <span>
                    <Text as="span" weight="medium">
                      {fact.topic}
                    </Text>{" "}
                    {fact.text}
                  </span>
                }
                key={fact.id}
                size="body"
                leading="inherit"
                className="content-check"
              />
            ))}
          </FieldGroup>
        ) : null}
        <FieldGroup
          legend={t("Link tags (UTM)")}
          gap="sm"
          className="content-advanced-group"
          disabled={disabled}
        >
          <TextField
            label={t("Source")}
            value={utm.source}
            onChange={(event) => setUtm({ source: event.target.value })}
          />
          <TextField
            label={t("Medium")}
            value={utm.medium}
            onChange={(event) => setUtm({ medium: event.target.value })}
          />
          <TextField
            label={t("Campaign tag")}
            value={utm.campaign}
            onChange={(event) => setUtm({ campaign: event.target.value })}
          />
        </FieldGroup>
      </div>
    </Disclosure>
  );
}
