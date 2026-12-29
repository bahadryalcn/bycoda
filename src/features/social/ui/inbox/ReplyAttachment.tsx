import { t } from "../../../../shared/i18n";
import { InlineError } from "../../../../shared/ui/InlineError";
import type { SocialMedia } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { ReviewAttachment } from "../content/ReviewAttachment";

type Props = {
  client: SocialClient;
  draftId: string;
  accountId: string;
  media: SocialMedia;
  index: number;
  inspect: (ok: boolean) => void;
};
export function ReplyAttachment({ client, draftId, accountId, media, index, inspect }: Props) {
  if (!media.uploadId && !media.url?.startsWith("https://"))
    return <InlineError>{t("This attachment cannot be verified here.")}</InlineError>;
  return (
    <ReviewAttachment
      key={JSON.stringify([draftId, accountId, media, index])}
      client={client}
      scope={{ draftId, accountId }}
      item={media}
      index={index}
      inspect={inspect}
    />
  );
}
