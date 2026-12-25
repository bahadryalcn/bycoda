import type { ReactNode, Ref, SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Tab, TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { Text } from "../../../../shared/ui/Text";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import type { SocialAccount } from "../../model/social";
import { PlatformIcon } from "../common/PlatformIcon";
import { clearOverride, setOverride, type ContentDraft } from "./contentDraft";
import { isInstagramStory, unsavedStoryTexts } from "./contentRules";

export type ContentChannelTextProps = {
  accounts: SocialAccount[];
  /** The open channel, or undefined for the text every channel shares. */
  channel?: string;
  onChannel: (accountId: string | undefined) => void;
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  /** Why the post cannot be changed right now. */
  locked?: string;
  textRef?: Ref<HTMLTextAreaElement>;
  /** Fields that belong to the whole post, shown under the shared text. */
  children?: ReactNode;
};

const ALL = "all";

/** The post text: one shared text, and one tab per account that can hold its own. */
export function ContentChannelText({
  accounts,
  channel,
  onChannel,
  draft,
  onDraft,
  locked,
  textRef,
  children,
}: ContentChannelTextProps) {
  const disabled = !!locked;
  const confirmation = useConfirm();
  const account = accounts.find((item) => item.id === channel);
  const own = account && draft.overrides[account.id];
  const captionless =
    !!account &&
    isInstagramStory(account, draft) &&
    accounts.some((item) => !isInstagramStory(item, draft));
  const unsaved = unsavedStoryTexts(draft, accounts);
  const share = async (accountId: string, text: string) => {
    const same = !text.trim() || text === draft.text;
    if (
      same ||
      (await confirmation.confirm({
        title: t("Use shared text?"),
        message: t("The text written for this channel will be removed."),
        confirmLabel: t("Use shared text"),
      }))
    )
      onDraft((current) => clearOverride(current, accountId));
  };
  const field = !account ? (
    <>
      <TextareaField
        ref={textRef}
        label={t("Post")}
        disabled={disabled}
        minRows={4}
        maxRows={12}
        autosize
        value={draft.text}
        onChange={(event) => onDraft({ ...draft, text: event.target.value })}
      />
      {children}
    </>
  ) : captionless ? (
    unsaved.includes(account) ? null : (
      <InlineMessage tone="neutral" live="off">
        {t("Instagram publishes a Story without text.")}
      </InlineMessage>
    )
  ) : (
    <>
      <TextareaField
        label={t("Post")}
        disabled={disabled}
        readOnly={!own}
        minRows={4}
        maxRows={12}
        autosize
        value={own ? own.text : draft.text}
        onChange={(event) => onDraft(setOverride(draft, account.id, event.target.value))}
      />
      <Button
        variant="secondary"
        size="sm"
        className="content-action"
        disabled={disabled}
        disabledReason={locked}
        onClick={() =>
          own
            ? void share(account.id, own.text).catch(() => undefined)
            : onDraft((current) => setOverride(current, account.id, current.text))
        }
      >
        {own ? t("Use shared text") : t("Edit for this channel")}
      </Button>
    </>
  );
  const text = (
    <>
      {field}
      {unsaved.length ? (
        <InlineMessage tone="warning">
          {t(
            "The text written for {p0} is not saved, because Instagram publishes a Story without text.",
            { p0: unsaved.map((item) => item.name).join(", ") },
          )}
        </InlineMessage>
      ) : null}
    </>
  );
  // Without accounts there is one text and nothing to switch between.
  if (!accounts.length) return <div className="content-text">{text}</div>;
  return (
    <Tabs
      value={account?.id ?? ALL}
      onValueChange={(value) => onChannel(value === ALL ? undefined : value)}
      panels="shared"
    >
      <TabList label={t("Channels")} scroll="wrap">
        <Tab value={ALL}>{t("All channels")}</Tab>
        {accounts.map((item) => (
          <Tab
            key={item.id}
            value={item.id}
            icon={<PlatformIcon platform={item.platform} className="icon-sm" />}
            accessory={
              draft.overrides[item.id] ? (
                <Text size="caption" tone="muted">
                  {t("Own text")}
                </Text>
              ) : undefined
            }
          >
            {item.name}
          </Tab>
        ))}
      </TabList>
      <TabPanel className="content-text content-channel-panel">{text}</TabPanel>
      {confirmation.dialog}
    </Tabs>
  );
}
