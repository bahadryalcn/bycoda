import { t } from "../../../../shared/i18n";
import { Text } from "../../../../shared/ui/Text";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import type { SocialAccount } from "../../model/social";
import type { ContentDraft } from "./contentDraft";
import { accountLabel, contentVariants, firstCommentExclusion } from "./contentRules";

/** The comment each account adds under its own post, with the accounts that will not get one. */
export function ContentFirstComment({
  accounts,
  draft,
  onDraft,
  disabled,
  now,
}: {
  accounts: SocialAccount[];
  draft: ContentDraft;
  onDraft: (next: ContentDraft) => void;
  disabled: boolean;
  now: number;
}) {
  const written = !!draft.firstComment.trim();
  const excluded = contentVariants({ draft, accounts, now }).flatMap((variant, index) => {
    const reason = firstCommentExclusion(accounts[index]!, variant);
    return reason ? [{ account: accounts[index]!, reason }] : [];
  });
  // A typed comment stays visible even when the last account that supported it is unchecked.
  if (!written && excluded.length === accounts.length) return null;
  return (
    <div className="content-text">
      <TextareaField
        label={t("First comment")}
        disabled={disabled}
        minRows={2}
        maxRows={6}
        autosize
        value={draft.firstComment}
        onChange={(event) => onDraft({ ...draft, firstComment: event.target.value })}
      />
      {written && excluded.length ? (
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
