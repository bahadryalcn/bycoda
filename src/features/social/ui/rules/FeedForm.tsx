import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import { Button } from "../../../../shared/ui/Button";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../shared/ui/InlineError";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { Text } from "../../../../shared/ui/Text";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { TextField } from "../../../../shared/ui/TextField";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import type { FeedPreviewResult, SocialFeed, SocialFeedSaveInput } from "../../model/publishingKit";
import { missingAccess, turnOnShown, writeRule, type LeftBehind } from "../../model/ruleForms";
import type { SocialAccount } from "../../model/social";
import {
  AccountsField,
  SignatureField,
  useSignatureChoice,
} from "../accounts/publishing/KitFields";
import { useAccountWrite } from "../accounts/useAccountWrite";
import {
  AccessNote,
  defaultProject,
  MoreOptions,
  RuleDialog,
  ruleDraftKey,
  RuleNameField,
  RuleProjectField,
  type RuleFormProps,
} from "./RuleDialog";
import { FEED_NEEDS } from "./ruleRows";
import { useRuleDraft } from "./useRuleDraft";

const DEFAULT_TEMPLATE = "{title}\n\n{link}";
const PLACEHOLDER = /\{(title|summary|link)\}/;

type Fields = {
  url: string;
  accountIds: string[];
  picked?: string;
  mode: SocialFeed["mode"];
  template: string;
  instructions: string;
  signatureId: string;
  typedName?: string;
};

const accountIssue = (account: SocialAccount) =>
  account.connected ? undefined : t("This account is disconnected.");

/** Turns the new items of a site or blog into drafts. It never publishes. */
export function FeedForm({
  client,
  data,
  projects,
  projectId: fixedProject,
  accountId: filteredAccount,
  rule: feed,
  onBack,
  onSaved,
  onClose,
}: RuleFormProps<SocialFeed>) {
  const { accounts } = data;
  const form = useRuleDraft(
    client,
    ruleDraftKey("feed", fixedProject, feed),
    feed && { version: feed.updatedAt },
    (): Fields => ({
      url: feed?.url ?? "",
      accountIds: feed?.accountIds ?? (filteredAccount ? [filteredAccount] : []),
      picked: feed?.projectId,
      mode: feed?.mode ?? "template",
      template: feed?.template || DEFAULT_TEMPLATE,
      instructions: feed?.instructions ?? "",
      signatureId: feed?.signatureId ?? "",
      typedName: feed?.name,
    }),
  );
  const { change } = form;
  const { url, accountIds, picked, mode, template, instructions, typedName } = form.fields;
  const projectId =
    picked ??
    defaultProject(
      accounts.find((account) => account.id === accountIds[0]),
      fixedProject,
      projects,
    );
  const signature = useSignatureChoice(client, projectId, form.fields.signatureId);
  const [preview, setPreview] = useState<{ url: string; result: FeedPreviewResult }>();
  const previewWrite = useAccountWrite(t("The feed could not be read."));
  const address = url.trim();
  // A result for an address that was edited since says nothing about the new one.
  const shown = preview?.url === address ? preview.result : undefined;
  const name =
    typedName ?? truncateGraphemes(shown?.title || address.replace(/^https?:\/\//i, ""), 100);
  const blocked = !address
    ? t("Enter the feed address.")
    : !accountIds.length
      ? t("Choose at least one account.")
      : !projectId
        ? t("Choose a project first.")
        : mode === "template" && !PLACEHOLDER.test(template)
          ? t("Use at least one placeholder in the template.")
          : name.trim()
            ? undefined
            : t("Enter a name.");

  const readFeed = () =>
    void previewWrite
      .write("preview", () => client.request<FeedPreviewResult>("feeds.preview", { url: address }))
      .then((result) => result && setPreview({ url: address, result }))
      .catch(() => undefined);

  const access = missingAccess(
    accounts,
    projectId,
    new Map(accountIds.map((id) => [id, FEED_NEEDS])),
  );
  const save = async (enabled: boolean, left: LeftBehind) => {
    const input: SocialFeedSaveInput = {
      ...(feed ? { id: feed.id, expectedUpdatedAt: form.version } : {}),
      name: name.trim(),
      url: address,
      projectId,
      accountIds,
      mode,
      template,
      // Both texts are kept, so changing the choice back later loses nothing.
      ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      ...(signature.value ? { signatureId: signature.value } : {}),
      enabled,
    };
    // The Host refuses a feed that is on without its access, and takes one that is off.
    const saved = enabled
      ? await turnOnShown<SocialFeed>(
          form.request,
          { action: "feeds.save", input },
          { access, left },
        )
      : await writeRule<SocialFeed>(form.request, "feeds.save", input, { left });
    return { name: saved.name };
  };

  return (
    <RuleDialog
      title={feed ? t("Edit feed") : t("Follow a feed")}
      on={feed?.enabled}
      blocked={blocked}
      draft={form.draft}
      save={save}
      data={data}
      onBack={onBack}
      onSaved={onSaved}
      onClose={onClose}
    >
      {(saving) => (
        <>
          <div className="flex min-w-0 items-end gap-(--space-2)">
            <div className="min-w-0 flex-1">
              <TextField
                label={t("Feed address")}
                type="url"
                placeholder="https://example.com/feed.xml"
                value={url}
                maxLength={2000}
                disabled={saving}
                onChange={(event) => change({ url: event.target.value })}
              />
            </div>
            <Button
              variant="secondary"
              loading={previewWrite.is("preview")}
              disabled={!address || saving}
              disabledReason={address ? undefined : t("Enter the feed address.")}
              onClick={readFeed}
            >
              {t("Preview")}
            </Button>
          </div>
          {previewWrite.failureTitle && !shown ? (
            <InlineError details={previewWrite.details}>{previewWrite.failureTitle}</InlineError>
          ) : null}
          {shown ? <FeedItems result={shown} /> : null}
          <AccountsField
            accounts={accounts}
            value={accountIds}
            disabled={saving}
            issue={accountIssue}
            onChange={(next) => change({ accountIds: next })}
          />
          <RuleProjectField
            projects={projects}
            value={projectId}
            fixed={!!fixedProject && !feed}
            disabled={saving}
            onChange={(next) => change({ picked: next })}
          />
          <AccessNote access={access} accounts={accounts} projects={projects} />
          <RadioGroup
            label={t("Draft text")}
            variant="inline"
            disabled={saving}
            value={mode}
            onValueChange={(next) => change({ mode: next as SocialFeed["mode"] })}
            options={[
              { value: "template", label: t("From a template") },
              { value: "ai", label: t("Written by AI") },
            ]}
          />
          {mode === "template" ? (
            <TextareaField
              label={t("Template")}
              description={t("Placeholders: {p0}", { p0: "{title}, {summary}, {link}" })}
              value={template}
              maxLength={2000}
              minRows={3}
              disabled={saving}
              onChange={(event) => change({ template: event.target.value })}
            />
          ) : (
            <TextareaField
              label={t("Instructions for AI (optional)")}
              value={instructions}
              maxLength={2000}
              minRows={2}
              disabled={saving}
              onChange={(event) => change({ instructions: event.target.value })}
            />
          )}
          <MoreOptions
            value={[
              name || t("No name yet"),
              signature.signatures.find((item) => item.id === signature.value)?.name ??
                t("No signature"),
            ].join(" · ")}
          >
            <RuleNameField
              value={name}
              disabled={saving}
              onChange={(next) => change({ typedName: next })}
            />
            <SignatureField
              choice={signature}
              disabled={saving}
              onChange={(next) => change({ signatureId: next })}
            />
          </MoreOptions>
          <Text as="p" size="secondary" tone="muted">
            {t("New items become drafts in Posts. Nothing is published by itself.")}
          </Text>
        </>
      )}
    </RuleDialog>
  );
}

function FeedItems({ result }: { result: FeedPreviewResult }) {
  if (!result.items.length)
    return <EmptyState size="inline" description={t("This feed has no items yet.")} />;
  return (
    <FieldGroup legend={t("Items in {p0}", { p0: result.title || t("Feed") })} gap="sm">
      <ul className="flex max-h-60 min-w-0 flex-col gap-(--space-1) overflow-y-auto">
        {result.items.map((item) => (
          <li key={item.id} className="flex min-w-0 items-baseline gap-(--space-2)">
            <Text as="span" size="secondary" truncate className="min-w-0 flex-1">
              {item.title || item.summary || item.link}
            </Text>
            {item.at ? <Timestamp value={item.at} size="caption" tone="muted" /> : null}
          </li>
        ))}
      </ul>
    </FieldGroup>
  );
}
