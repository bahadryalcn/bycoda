import { Fragment, useEffect, useRef, type SetStateAction } from "react";
import { Text } from "../../../../shared/ui/Text";
import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { Divider } from "../../../../shared/ui/Divider";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { TextField } from "../../../../shared/ui/TextField";
import { EmptyHint } from "../common/EmptyHint";
import { PlatformIcon } from "../common/PlatformIcon";
import { capabilityReasonText } from "../common/capabilityText";
import type { SocialClient } from "../../model/socialClient";

import type { SocialSnapshot, TikTokCreatorInfo } from "../../model/social";
import type { SocialMediaEditor } from "../../model/socialMediaEditor";
import type { SocialScreenProps } from "../shell/screens";
import { ContentAdapt } from "./ContentAdapt";
import { ContentChannelText } from "./ContentChannelText";
import { ContentEditorAi } from "./ContentEditorAi";
import { ContentFirstComment } from "./ContentFirstComment";
import { ContentMediaField } from "./ContentMediaField";
import { ContentSetField } from "./ContentSetField";
import { ContentSignatureField } from "./ContentSignatureField";
import { ContentWhen } from "./ContentWhen";
import {
  accountText,
  setOverride,
  setPlatform,
  toggleAccount,
  type ContentDraft,
  type ContentMedia,
} from "./contentDraft";
import { accountAvailability, isInstagramStory, selectedAccounts } from "./contentRules";
import { appendSignature, signatureBlock, withAutoSignature } from "./contentSignature";
import { usePostSignatures } from "./useContentKit";
import { publicMediaAccount } from "../../../../integrations/social/publishingFormats";
import { PlatformFields, hasPlatformFields } from "./platform-fields/PlatformFields";
import type { PinterestBoardsState } from "./usePinterestBoards";

export type ContentEditorFieldsProps = {
  client: SocialClient;
  editor: SocialMediaEditor;
  snapshot?: SocialSnapshot;
  projectId?: string;
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  /** The account whose tab is open; undefined shows what every channel shares. */
  channel?: string;
  onChannel: (accountId: string | undefined) => void;
  onMediaBusyChange?: (busy: boolean) => void;
  /** Why the post cannot be changed here (already scheduled). Disables every field. */
  locked?: string;
  aiStopped: boolean;
  creators: Partial<Record<string, TikTokCreatorInfo>>;
  boards: Partial<Record<string, PinterestBoardsState>>;
  onNavigate: SocialScreenProps["onNavigate"];
};

/** Accounts, text per channel, AI, media, time and the platform options of the open channel. */
export function ContentEditorFields(props: ContentEditorFieldsProps) {
  const {
    client,
    editor,
    snapshot,
    projectId,
    draft,
    onDraft,
    channel,
    onChannel,
    onMediaBusyChange,
    locked,
    aiStopped,
    creators,
    boards,
    onNavigate,
  } = props;
  const accounts = snapshot?.accounts ?? [];
  const selected = selectedAccounts(draft, accounts);
  const publicMedia = selected.some(publicMediaAccount)
    ? selected.every(publicMediaAccount) && !snapshot?.publicMediaUploads
      ? "public-only"
      : "mixed"
    : undefined;
  const youtubeUploadAccount = selected.every(
    (account) =>
      account.platform === "youtube" &&
      account.connection !== "browser" &&
      snapshot?.capabilities[account.id]?.some(
        (item) => item.operation === "media" && item.status === "available",
      ),
  )
    ? selected[0]?.id
    : undefined;
  const disabled = !!locked;
  // Uploads may finish after this editor unmounts; update its retained workspace current draft.
  const changeMedia = (change: (media: ContentMedia[]) => ContentMedia[]) =>
    onDraft((current) => ({ ...current, media: change(current.media) }));
  const mediaBlocked =
    selected.length > 0 &&
    selected.every((account) => {
      const media = snapshot?.capabilities[account.id]?.find((item) => item.operation === "media");
      return !media || media.status !== "available";
    });
  const mediaReason = selected.length
    ? capabilityReasonText(
        snapshot?.capabilities[selected[0]!.id]?.find((item) => item.operation === "media") ?? {
          status: "unsupported",
          reasonCode: "unsupported.not_yet",
        },
      )
    : undefined;

  const signatureQuery = usePostSignatures(client, projectId);
  const signatures = signatureQuery.data ?? [];
  const textRef = useRef<HTMLTextAreaElement>(null);
  const signed =
    projectId && signatureQuery.data && !locked
      ? withAutoSignature(draft, projectId, signatureQuery.data)
      : draft;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs the stored draft and the textarea's caret with the signature list, which arrives from the Host after the first render.
  useEffect(() => {
    if (signed === draft) return;
    const field = textRef.current;
    const focused = !!field && field.ownerDocument.activeElement === field;
    const caret = focused ? field.selectionStart : 0;
    onDraft((current) => (current === draft ? signed : current));
    // Setting the value moves the caret behind the signature; typing continues before it.
    if (field && (focused || !draft.text.trim()))
      requestAnimationFrame(() => field.setSelectionRange(caret, caret));
  }, [signed, draft, onDraft]);

  const captioned = selected.filter((account) => !isInstagramStory(account, draft));
  const texted = captioned.length ? captioned : selected;
  const openAccount = selected.find((account) => account.id === channel);
  const editableText =
    !openAccount || (draft.overrides[openAccount.id] && texted.includes(openAccount));
  const optionAccounts = (openAccount ? [openAccount] : selected).filter((account) =>
    hasPlatformFields(account, draft.media),
  );
  return (
    <div className="content-fields">
      <ContentSetField
        client={client}
        projectId={projectId}
        accounts={accounts}
        signatures={signatures}
        draft={draft}
        onDraft={onDraft}
        locked={locked}
      />
      <FieldGroup
        legend={t("Accounts")}
        layout="stack"
        gap="sm"
        className="content-accounts"
        disabled={disabled}
      >
        {accounts.length === 0 ? (
          <EmptyHint
            message={t("No accounts yet. Connect one in Accounts & Settings.")}
            action={{ label: t("Accounts & Settings"), onClick: () => onNavigate("accounts") }}
          />
        ) : (
          accounts.map((account) => {
            const availability = accountAvailability(account, { projectId, snapshot, draft });
            const checked = draft.accountIds.includes(account.id);
            const row = (
              <Checkbox
                size="body"
                checked={checked}
                disabled={availability.disabled && !checked}
                disabledReason={availability.reason}
                onChange={() =>
                  onDraft({ ...draft, accountIds: toggleAccount(draft.accountIds, account.id) })
                }
                label={
                  <>
                    <PlatformIcon platform={account.platform} className="icon-sm" />
                    <span>{account.name}</span>
                  </>
                }
                className="content-check content-account"
              />
            );
            return (
              <Fragment key={account.id}>
                {availability.disabled && availability.reason ? (
                  <div className="flex items-center gap-2">
                    {row}
                    <InfoPopover label={t("{p0}: {p1}", { p0: account.name, p1: t("Help") })}>
                      {availability.reason}
                    </InfoPopover>
                  </div>
                ) : (
                  row
                )}
              </Fragment>
            );
          })
        )}
        {/* Chosen accounts that are gone from the snapshot: shown checked so the owner can uncheck them. */}
        {draft.accountIds
          .filter((id) => !accounts.some((account) => account.id === id))
          .map((id) => (
            <Checkbox
              checked
              onChange={() =>
                onDraft({ ...draft, accountIds: toggleAccount(draft.accountIds, id) })
              }
              label={<Text tone="secondary">{t("Account no longer available")}</Text>}
              key={id}
              className="content-check content-account"
            />
          ))}
      </FieldGroup>
      <div className="content-text">
        <ContentChannelText
          accounts={selected}
          channel={openAccount?.id}
          onChannel={onChannel}
          draft={draft}
          onDraft={onDraft}
          locked={locked}
          textRef={textRef}
        >
          <TextField
            label={t("Link")}
            type="url"
            disabled={disabled}
            value={draft.link}
            onChange={(event) => onDraft({ ...draft, link: event.target.value })}
          />
        </ContentChannelText>
        {editableText ? (
          <ContentSignatureField
            signatures={signatures}
            error={signatureQuery.error}
            text={openAccount ? accountText(draft, openAccount.id) : draft.text}
            onText={(change) =>
              onDraft((current) =>
                openAccount
                  ? setOverride(
                      current,
                      openAccount.id,
                      change(accountText(current, openAccount.id)),
                    )
                  : { ...current, text: change(current.text) },
              )
            }
            disabled={disabled}
          />
        ) : null}
        <div className="content-ai-tools">
          {openAccount ? null : (
            <ContentEditorAi
              client={client}
              projectId={projectId}
              accountCount={selected.length}
              aiStopped={aiStopped}
              disabled={disabled}
              onNavigate={onNavigate}
              onUse={(result) =>
                onDraft((current) => ({
                  ...current,
                  text: appendSignature(result.text, signatureBlock(current.text, signatures)),
                  name: result.name ?? current.name,
                  link: result.link ?? current.link,
                }))
              }
            />
          )}
          {/* Mounted for every tab, so switching channels keeps a running request and its suggestions. */}
          <ContentAdapt
            client={client}
            projectId={projectId}
            accounts={texted}
            channel={openAccount?.id}
            draft={draft}
            aiStopped={aiStopped}
            locked={locked}
            onUse={(texts) =>
              onDraft((current) =>
                texts.reduce((next, item) => setOverride(next, item.accountId, item.text), current),
              )
            }
          />
        </div>
        {openAccount ? null : (
          <ContentFirstComment
            accounts={selected}
            draft={draft}
            onDraft={onDraft}
            disabled={disabled}
            now={wallClockNow()}
          />
        )}
      </div>
      <ContentMediaField
        client={client}
        editor={editor}
        projectId={projectId}
        media={draft.media}
        allowTikTokPhotoUrls={selected.some(
          (account) =>
            account.platform === "tiktok" &&
            account.connection !== "browser" &&
            draft.platform[account.id]?.tiktok?.mediaType === "photo",
        )}
        allowDocument={
          selected.length > 0 && selected.every((account) => account.platform === "linkedin")
        }
        youtubeAccountId={youtubeUploadAccount}
        disabled={disabled || mediaBlocked}
        disabledReason={locked ?? (mediaBlocked ? mediaReason : undefined)}
        publicMedia={publicMedia}
        onChange={changeMedia}
        onBusyChange={onMediaBusyChange}
      />
      <ContentWhen
        client={client}
        projectId={projectId}
        accounts={selected}
        draft={draft}
        onDraft={onDraft}
        locked={disabled}
      />
      {optionAccounts.map((account) => (
        <section key={account.id} className="content-platform-section" aria-label={account.name}>
          <Divider decorative />
          <div className="content-platform-heading">
            <PlatformIcon platform={account.platform} className="icon-sm" />
            <Text size="body" weight="medium" leading="inherit">
              {t("{p0} options", { p0: account.name })}
            </Text>
          </div>
          <PlatformFields
            account={account}
            value={draft.platform[account.id] ?? {}}
            media={draft.media}
            disabled={disabled}
            creator={creators[account.id]}
            boards={boards[account.id]}
            posts={snapshot?.jobs ?? []}
            onChange={(next) => onDraft(setPlatform(draft, account.id, next))}
          />
        </section>
      ))}
      {/* Keeps the options of the whole post apart from those of the last account. */}
      {optionAccounts.length ? <Divider decorative /> : null}
    </div>
  );
}
