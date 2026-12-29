import type { SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { X } from "../../../../shared/ui/icons";
import { Text } from "../../../../shared/ui/Text";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import type { SocialAccount } from "../../model/social";
import type { ContentDraft } from "./contentDraft";
import { accountLabel, contentVariants, firstCommentExclusion } from "./contentRules";

export type CommentExclusion = { account: SocialAccount; reason: string };

/** The chosen accounts that will not get the first comment, each with its reason. */
export function firstCommentExclusions(
  accounts: SocialAccount[],
  draft: ContentDraft,
  now: number,
): CommentExclusion[] {
  return contentVariants({ draft, accounts, now }).flatMap((variant, index) => {
    const reason = firstCommentExclusion(accounts[index]!, variant);
    return reason ? [{ account: accounts[index]!, reason }] : [];
  });
}

/** The comment each account adds under its own post, with the accounts that will not get one. */
export function ContentFirstComment({
  excluded,
  draft,
  onDraft,
  locked,
  onRemove,
}: {
  excluded: CommentExclusion[];
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  /** Why the post cannot be changed. */
  locked?: string;
  onRemove: () => void;
}) {
  return (
    <div className="content-extra" data-editor-field="comment">
      <div className="content-extra-row">
        <TextareaField
          label={t("First comment")}
          disabled={!!locked}
          minRows={2}
          maxRows={6}
          autosize
          value={draft.firstComment}
          onChange={(event) => {
            const firstComment = event.target.value;
            onDraft((current) => ({ ...current, firstComment }));
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          label={t("Remove first comment")}
          disabled={!!locked}
          disabledReason={locked}
          onClick={onRemove}
        >
          <X className="icon-sm" aria-hidden />
        </Button>
      </div>
      {draft.firstComment.trim() && excluded.length ? (
        <Text as="ul" size="caption" tone="muted" className="content-excluded">
          {excluded.map(({ account, reason }) => (
            <li key={account.id}>
              {t("Not added on {p0}: {p1}", { p0: accountLabel(account), p1: reason })}
            </li>
          ))}
        </Text>
      ) : null}
    </div>
  );
}
