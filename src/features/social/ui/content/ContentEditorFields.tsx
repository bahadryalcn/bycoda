import { useEffect, useRef, useState, type ReactNode, type SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import type { DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Plus } from "../../../../shared/ui/icons";
import { Tab, TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import type { SocialSnapshot, TikTokCreatorInfo } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { SocialMediaEditor } from "../../model/socialMediaEditor";
import { PlatformIcon } from "../common/PlatformIcon";
import type { SocialScreenProps } from "../shell/screens";
import { BrandFacts } from "./BrandFacts";
import type { ContentAdaptState } from "./ContentAdapt";
import { ContentEditorAi } from "./ContentEditorAi";
import { ContentFirstComment, firstCommentExclusions } from "./ContentFirstComment";
import { ContentLinkField } from "./ContentLinkField";
import { ContentWhen } from "./ContentWhen";
import {
  accountText,
  clearOverride,
  repeats,
  setOverride,
  setPlatform,
  type ContentDraft,
} from "./contentDraft";
import { isInstagramStory, selectedAccounts, unsavedStoryTexts } from "./contentRules";
import {
  appendSignature,
  chooseSignature,
  signatureBlock,
  withAutoSignature,
} from "./contentSignature";
import { AccountPicker } from "./EditorAccounts";
import { EditorComposer } from "./EditorComposer";
import { focusEditorField } from "./editorFocus";
import { PlatformFields, hasPlatformFields } from "./platform-fields/PlatformFields";
import { useComposerMedia } from "./useComposerMedia";
import { kitErrorText, usePostSignatures } from "./useContentKit";
import type { PinterestBoardsState } from "./usePinterestBoards";

export type ContentEditorFieldsProps = {
  client: SocialClient;
  editor: SocialMediaEditor;
  snapshot?: SocialSnapshot;
  projectId?: string;
  /** The project choice, beside the accounts it limits. */
  project?: ReactNode;
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  /** The account whose tab is open; undefined shows what every account shares. */
  tab?: string;
  onTab: (accountId: string | undefined) => void;
  picking: boolean;
  onPicking: (open: boolean) => void;
  onMediaBusyChange?: (busy: boolean) => void;
  /** Why the post cannot be changed here (already scheduled). Disables every field. */
  locked?: string;
  adapt: ContentAdaptState;
  creators: Partial<Record<string, TikTokCreatorInfo>>;
  boards: Partial<Record<string, PinterestBoardsState>>;
  onNavigate: SocialScreenProps["onNavigate"];
};

const ALL = "all";

/** Where the post goes, what it says and when. An account's tab holds only what is its own. */
export function ContentEditorFields({
  client,
  editor,
  snapshot,
  projectId,
  project,
  draft,
  onDraft,
  tab,
  onTab,
  picking,
  onPicking,
  onMediaBusyChange,
  locked,
  adapt,
  creators,
  boards,
  onNavigate,
}: ContentEditorFieldsProps) {
  const confirmation = useConfirm();
  const root = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const accountsRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const aiRef = useRef<HTMLButtonElement>(null);
  const [writing, setWriting] = useState(false);
  const [opened, setOpened] = useState<{ link?: boolean; comment?: boolean }>({});
  const disabled = !!locked;
  const selected = selectedAccounts(draft, snapshot?.accounts ?? []);
  // With one account its tab is the whole post, so nothing has to be looked for in a second one.
  const only = selected.length === 1 ? selected[0] : undefined;
  const account = only ?? selected.find((item) => item.id === tab);
  const whole = !account || !!only;
  const own = account && draft.overrides[account.id];

  const signatureQuery = usePostSignatures(client, projectId);
  const signatures = signatureQuery.data ?? [];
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

  const media = useComposerMedia({
    client,
    editor,
    projectId,
    snapshot,
    accounts: selected,
    draft,
    onDraft,
    locked,
    anchor: addRef,
    onBusyChange: onMediaBusyChange,
  });

  /** Changes the text the open tab shows: the account's own, else the shared one. */
  const changeText = (change: (text: string) => string) =>
    onDraft((current) =>
      account && current.overrides[account.id]
        ? setOverride(current, account.id, change(accountText(current, account.id)))
        : { ...current, text: change(current.text) },
    );
  const shareText = async (accountId: string, text: string) => {
    const same = !text.trim() || text === draft.text;
    if (
      same ||
      (await confirmation.confirm({
        title: t("Use shared text?"),
        message: t("The text written for this account will be removed."),
        confirmLabel: t("Use shared text"),
      }))
    )
      onDraft((current) => clearOverride(current, accountId));
  };

  const comment = firstCommentExclusions(selected, draft, wallClockNow());
  const showsLink = whole && (!!draft.link || !!opened.link);
  // A repeating post takes no comment, so only a written one stays, to be removed.
  const showsComment = whole && (!!draft.firstComment || (!!opened.comment && !repeats(draft)));
  const noComment = repeats(draft)
    ? t("A repeating post cannot add a first comment.")
    : selected.length && comment.length === selected.length
      ? t("The chosen accounts take no first comment from Bycoda.")
      : undefined;
  const extras: DropdownMenuItem[] = whole
    ? [
        ...(showsLink ? [] : [{ kind: "item" as const, id: "link", label: t("Link") }]),
        ...(showsComment
          ? []
          : [
              {
                kind: "item" as const,
                id: "comment",
                label: t("First comment"),
                disabled: !!noComment,
                disabledReason: noComment,
              },
            ]),
      ]
    : [];

  const unsaved = unsavedStoryTexts(draft, selected);
  const captionless =
    !!account &&
    isInstagramStory(account, draft) &&
    selected.some((item) => !isInstagramStory(item, draft));
  const composer = captionless ? (
    unsaved.includes(account) ? null : (
      <InlineMessage tone="neutral" live="off">
        {t("Instagram publishes a Story without text.")}
      </InlineMessage>
    )
  ) : (
    <EditorComposer
      textRef={textRef}
      text={account ? accountText(draft, account.id) : draft.text}
      onText={(text) => changeText(() => text)}
      readOnly={!whole && !own}
      locked={locked}
      media={media}
      extras={extras}
      onExtra={(id) => {
        setOpened((current) => ({ ...current, [id]: true }));
        focusEditorField(root.current, id === "link" ? "link" : "comment");
      }}
      signatures={signatures}
      signaturesError={
        signatureQuery.error
          ? `${t("Could not load the signatures.")} ${kitErrorText(signatureQuery.error)}`
          : undefined
      }
      onSignature={(signature) =>
        changeText((text) => chooseSignature(text, signatures, signature))
      }
      ai={
        whole
          ? [
              { kind: "item", id: "write", label: t("Write a post…") },
              {
                kind: "item",
                id: "adapt",
                label: t("Adapt for each account"),
                disabled: !!adapt.unavailable,
                disabledReason: adapt.unavailable,
              },
            ]
          : []
      }
      onAi={(id) => (id === "write" ? setWriting(true) : adapt.ask())}
      addRef={addRef}
      aiRef={aiRef}
      own={
        !account || (only && !own)
          ? undefined
          : own
            ? {
                label: t("Use shared text"),
                onToggle: () => void shareText(account.id, own.text).catch(() => undefined),
              }
            : {
                label: t("Write its own text"),
                onToggle: () => {
                  onDraft((current) => setOverride(current, account.id, current.text));
                  focusEditorField(root.current, "text");
                },
              }
      }
    />
  );

  const profile = snapshot?.profiles?.find((item) => item.projectId === projectId);
  const facts = profile?.facts ?? [];
  // A one-time post keeps the facts and the name it was saved with; new ones need neither.
  const keepsFacts =
    !repeats(draft) && !!(draft.factIds.length || draft.saved?.fields.factIds.length);
  const body = (
    <>
      {composer}
      {unsaved.length ? (
        <InlineMessage tone="warning">
          {t(
            "The text written for {p0} is not saved, because Instagram publishes a Story without text.",
            { p0: unsaved.map((item) => item.name).join(", ") },
          )}
        </InlineMessage>
      ) : null}
      {showsLink ? (
        <ContentLinkField
          draft={draft}
          onDraft={onDraft}
          locked={locked}
          onRemove={() => {
            setOpened((current) => ({ ...current, link: false }));
            onDraft((current) => ({ ...current, link: "" }));
          }}
        />
      ) : null}
      {showsComment ? (
        <ContentFirstComment
          excluded={comment}
          draft={draft}
          onDraft={onDraft}
          locked={locked}
          onRemove={() => {
            setOpened((current) => ({ ...current, comment: false }));
            onDraft((current) => ({ ...current, firstComment: "" }));
          }}
        />
      ) : null}
      {account && hasPlatformFields(account) ? (
        <section
          className="content-options"
          aria-label={t("{p0} options", { p0: account.name })}
          data-editor-options=""
        >
          <PlatformFields
            // Opens "More options" for this account's own values.
            key={account.id}
            account={account}
            value={draft.platform[account.id] ?? {}}
            media={draft.media}
            text={accountText(draft, account.id)}
            disabled={disabled}
            creator={creators[account.id]}
            boards={boards[account.id]}
            posts={snapshot?.jobs ?? []}
            onChange={(next) => onDraft((current) => setPlatform(current, account.id, next))}
          />
        </section>
      ) : null}
      {whole ? (
        <ContentWhen
          client={client}
          projectId={projectId}
          accounts={selected}
          facts={facts}
          draft={draft}
          onDraft={onDraft}
          locked={disabled}
        />
      ) : null}
      {whole && draft.campaignId && !repeats(draft) ? (
        <TextField
          label={t("Name")}
          disabled={disabled}
          value={draft.name}
          onChange={(event) => onDraft((current) => ({ ...current, name: event.target.value }))}
        />
      ) : null}
      {whole && keepsFacts ? (
        <BrandFacts facts={facts} draft={draft} onDraft={onDraft} disabled={disabled} />
      ) : null}
    </>
  );

  return (
    <div className="content-fields" ref={root}>
      <Tabs
        value={account?.id ?? ALL}
        onValueChange={(value) => onTab(value === ALL ? undefined : value)}
        panels="shared"
      >
        <div className="content-editor-accounts">
          {selected.length ? (
            <TabList label={t("Accounts")} scroll="wrap">
              {only ? null : <Tab value={ALL}>{t("All")}</Tab>}
              {selected.map((item) => (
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
          ) : null}
          <Button
            ref={accountsRef}
            variant={selected.length ? "ghost" : "secondary"}
            size="sm"
            startIcon={<Plus className="icon-sm" aria-hidden />}
            aria-haspopup="dialog"
            aria-expanded={picking}
            data-editor-field="accounts"
            disabled={disabled}
            disabledReason={locked}
            onClick={() => onPicking(!picking)}
          >
            {selected.length ? t("Accounts") : t("Choose accounts")}
          </Button>
          {project ? <div className="content-editor-project">{project}</div> : null}
        </div>
        {selected.length ? (
          <TabPanel className="content-panel">{body}</TabPanel>
        ) : (
          <div className="content-panel">{body}</div>
        )}
      </Tabs>
      {media.layer}
      <ContentEditorAi
        client={client}
        projectId={projectId}
        anchor={aiRef}
        open={writing && !disabled}
        onClose={() => setWriting(false)}
        blocked={adapt.blocked ?? (projectId ? undefined : t("Choose a project first."))}
        onUse={(result) =>
          onDraft((current) => ({
            ...current,
            text: appendSignature(result.text, signatureBlock(current.text, signatures)),
            name: result.name ?? current.name,
            link: result.link ?? current.link,
          }))
        }
      />
      {picking && !disabled ? (
        <AccountPicker
          client={client}
          projectId={projectId}
          snapshot={snapshot}
          signatures={signatures}
          draft={draft}
          onDraft={onDraft}
          anchor={accountsRef}
          onClose={() => onPicking(false)}
          onNavigate={onNavigate}
        />
      ) : null}
      {confirmation.dialog}
    </div>
  );
}
