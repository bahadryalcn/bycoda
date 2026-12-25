import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { truncateGraphemes } from "../../../../../shared/lib/text/truncate";
import { Button } from "../../../../../shared/ui/Button";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { Modal } from "../../../../../shared/ui/Modal";
import { RadioGroup } from "../../../../../shared/ui/RadioGroup";
import { Switch } from "../../../../../shared/ui/Switch";
import { Text } from "../../../../../shared/ui/Text";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { TextField } from "../../../../../shared/ui/TextField";
import { Timestamp } from "../../../../../shared/ui/Timestamp";
import type {
  FeedPreviewResult,
  SocialFeed,
  SocialFeedSaveInput,
} from "../../../model/publishingKit";
import type { SocialAccount } from "../../../model/social";
import { invalidateKit } from "../../common/kitCache";
import { ProjectField, RecordDialogActions } from "../../common/RecordControls";
import { useAccountWrite } from "../useAccountWrite";
import type { KitSettingsProps } from "./AccountSets";
import { AccountsField, SignatureField, useSignatureChoice } from "./KitFields";

type FeedForm = {
  name: string;
  url: string;
  projectId: string;
  accountIds: string[];
  mode: SocialFeed["mode"];
  template: string;
  instructions: string;
  signatureId: string;
  enabled: boolean;
};

const DEFAULT_TEMPLATE = "{title}\n\n{link}";
const PLACEHOLDER = /\{(title|summary|link)\}/;

function blockedReason(form: FeedForm): string | undefined {
  if (!form.name.trim()) return t("Enter a name.");
  if (!form.url.trim()) return t("Enter the feed address.");
  if (!form.projectId) return t("Choose a project first.");
  if (!form.accountIds.length) return t("Choose at least one account.");
  if (form.mode === "template" && !PLACEHOLDER.test(form.template))
    return t("Use at least one placeholder in the template.");
  return undefined;
}

/** Adds or edits one feed. Preview reads the address once and creates nothing. */
export function FeedDialog({
  client,
  accounts,
  projects,
  projectId,
  disabledReason,
  feed,
  onClose,
}: KitSettingsProps & { feed?: SocialFeed; onClose: () => void }) {
  const cache = useQueryClient();
  const [form, setForm] = useState<FeedForm>(() => ({
    name: feed?.name ?? "",
    url: feed?.url ?? "",
    projectId: feed?.projectId ?? projectId ?? projects[0]?.id ?? "",
    accountIds: feed?.accountIds ?? [],
    mode: feed?.mode ?? "template",
    template: feed?.template || DEFAULT_TEMPLATE,
    instructions: feed?.instructions ?? "",
    signatureId: feed?.signatureId ?? "",
    enabled: feed?.enabled ?? true,
  }));
  const change = (patch: Partial<FeedForm>) => setForm((current) => ({ ...current, ...patch }));
  const signature = useSignatureChoice(client, form.projectId, form.signatureId);
  const [preview, setPreview] = useState<{ url: string; result: FeedPreviewResult }>();
  const previewWrite = useAccountWrite(t("The feed could not be read."));
  const { failureTitle, details, is, write } = useAccountWrite(t("The feed could not be saved."));
  const saving = is("feed");
  const url = form.url.trim();
  // A result for an address that was edited since says nothing about the new one.
  const shown = preview?.url === url ? preview.result : undefined;

  const accountIssue = (account: SocialAccount) =>
    !account.connected
      ? t("This account is disconnected.")
      : account.grants[form.projectId]?.includes("draft")
        ? undefined
        : t("This project may not prepare drafts for this account.");

  const readFeed = () =>
    void previewWrite
      .write("preview", () => client.request<FeedPreviewResult>("feeds.preview", { url }))
      .then((result) => {
        if (!result) return;
        setPreview({ url, result });
        setForm((current) =>
          current.name.trim()
            ? current
            : { ...current, name: truncateGraphemes(result.title, 100) },
        );
      })
      .catch(() => undefined);

  const save = () => {
    const input: SocialFeedSaveInput = {
      ...(feed ? { id: feed.id } : {}),
      name: form.name.trim(),
      url,
      projectId: form.projectId,
      accountIds: form.accountIds,
      mode: form.mode,
      template: form.template,
      // Both texts are kept, so changing the choice back later loses nothing.
      ...(form.instructions.trim() ? { instructions: form.instructions.trim() } : {}),
      ...(signature.value ? { signatureId: signature.value } : {}),
      enabled: form.enabled,
    };
    void write("feed", () => client.request<SocialFeed>("feeds.save", input))
      .then((saved) => {
        if (!saved) return;
        invalidateKit(cache, client);
        onClose();
      })
      .catch(() => undefined);
  };

  return (
    <Modal
      title={feed ? t("Edit feed") : t("Add feed")}
      description={t("New items become drafts. They are never published automatically.")}
      size="lg"
      closeDisabled={saving}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <RecordDialogActions
          failureTitle={failureTitle}
          details={details}
          blocked={disabledReason ?? blockedReason(form)}
          saving={saving}
          onCancel={onClose}
          onSave={save}
        />
      }
    >
      <div className="flex min-w-0 flex-col gap-(--space-3)">
        <div className="flex min-w-0 items-end gap-(--space-2)">
          <div className="min-w-0 flex-1">
            <TextField
              label={t("Feed address")}
              type="url"
              placeholder="https://example.com/feed.xml"
              value={form.url}
              maxLength={2000}
              disabled={saving}
              onChange={(event) => change({ url: event.target.value })}
            />
          </div>
          <Button
            variant="secondary"
            loading={previewWrite.is("preview")}
            disabled={!url || saving || !!disabledReason}
            disabledReason={disabledReason ?? (url ? undefined : t("Enter the feed address."))}
            onClick={readFeed}
          >
            {t("Preview")}
          </Button>
        </div>
        {previewWrite.failureTitle && !shown ? (
          <InlineError details={previewWrite.details}>{previewWrite.failureTitle}</InlineError>
        ) : null}
        {shown ? <FeedItems result={shown} /> : null}
        <TextField
          label={t("Name")}
          value={form.name}
          maxLength={100}
          disabled={saving}
          onChange={(event) => change({ name: event.target.value })}
        />
        <ProjectField
          projects={projects}
          value={form.projectId}
          disabled={saving}
          onChange={(next) => change({ projectId: next })}
        />
        <AccountsField
          accounts={accounts}
          value={form.accountIds}
          disabled={saving}
          issue={accountIssue}
          onChange={(accountIds) => change({ accountIds })}
        />
        <FieldGroup legend={t("Draft text")} disabled={saving}>
          <RadioGroup
            label={t("Draft text")}
            variant="inline"
            disabled={saving}
            value={form.mode}
            onValueChange={(mode) => change({ mode: mode as SocialFeed["mode"] })}
            options={[
              { value: "template", label: t("Template") },
              { value: "ai", label: t("Written by AI") },
            ]}
          />
          {form.mode === "template" ? (
            <TextareaField
              label={t("Template")}
              description={t("Placeholders: {p0}", { p0: "{title}, {summary}, {link}" })}
              value={form.template}
              maxLength={2000}
              minRows={3}
              disabled={saving}
              onChange={(event) => change({ template: event.target.value })}
            />
          ) : (
            <TextareaField
              label={t("Instructions (optional)")}
              value={form.instructions}
              maxLength={2000}
              minRows={3}
              disabled={saving}
              onChange={(event) => change({ instructions: event.target.value })}
            />
          )}
        </FieldGroup>
        <SignatureField
          choice={signature}
          disabled={saving}
          onChange={(signatureId) => change({ signatureId })}
        />
        <Switch
          label={t("Check this feed automatically")}
          labelPosition="start"
          checked={form.enabled}
          disabled={saving}
          onCheckedChange={(enabled) => change({ enabled })}
        />
      </div>
    </Modal>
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
