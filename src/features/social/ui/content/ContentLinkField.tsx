import type { SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { TextField } from "../../../../shared/ui/TextField";
import { X } from "../../../../shared/ui/icons";
import type { ContentDraft, UtmDraft } from "./contentDraft";

/** The link under the post, with the tags that tell its visitors apart in web analytics. */
export function ContentLinkField({
  draft,
  onDraft,
  locked,
  onRemove,
}: {
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  /** Why the post cannot be changed. */
  locked?: string;
  onRemove: () => void;
}) {
  const { utm } = draft;
  const setUtm = (patch: Partial<UtmDraft>) =>
    onDraft((current) => ({ ...current, utm: { ...current.utm, ...patch } }));
  return (
    <div className="content-extra" data-editor-field="link">
      <div className="content-extra-row">
        <TextField
          label={t("Link")}
          type="url"
          disabled={!!locked}
          value={draft.link}
          onChange={(event) => {
            const link = event.target.value;
            onDraft((current) => ({ ...current, link }));
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          label={t("Remove link")}
          disabled={!!locked}
          disabledReason={locked}
          onClick={onRemove}
        >
          <X className="icon-sm" aria-hidden />
        </Button>
      </div>
      {draft.link.trim() ? (
        <Disclosure
          summary={t("Track this link")}
          variant="row"
          size="sm"
          defaultOpen={Object.values(utm).some((part) => part.trim())}
        >
          <FieldGroup
            legend={t("Track this link")}
            hideLegend
            layout="row"
            gap="sm"
            disabled={!!locked}
          >
            <TextField
              label={t("Source")}
              value={utm.source}
              onChange={(event) => setUtm({ source: event.target.value })}
            />
            <TextField
              label={t("Medium (link)")}
              value={utm.medium}
              onChange={(event) => setUtm({ medium: event.target.value })}
            />
            <TextField
              label={t("Campaign")}
              value={utm.campaign}
              onChange={(event) => setUtm({ campaign: event.target.value })}
            />
          </FieldGroup>
        </Disclosure>
      ) : null}
    </div>
  );
}
