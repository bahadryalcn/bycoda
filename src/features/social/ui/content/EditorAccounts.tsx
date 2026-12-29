import { useQueryClient } from "@tanstack/react-query";
import { useState, type SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { Divider } from "../../../../shared/ui/Divider";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Popover, type PopoverAnchor } from "../../../../shared/ui/Popover";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { PostSet, PostSetSaveInput, PostSignature } from "../../model/publishingKit";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PlatformIcon } from "../common/PlatformIcon";
import type { SocialScreenProps } from "../shell/screens";
import { toggleAccount, type ContentDraft } from "./contentDraft";
import { accountAvailability } from "./contentRules";
import { applySet, setFromDraft } from "./contentSets";
import { currentSignature } from "./contentSignature";
import { kitErrorText, kitKey, usePostSets } from "./useContentKit";

/** Without any account there is nothing to fill in yet, so the form waits for the first one. */
export function NoEditorAccounts({ onNavigate }: Pick<SocialScreenProps, "onNavigate">) {
  return (
    <EmptyState
      context="panel"
      title={t("Connect an account to write your first post.")}
      action={{
        label: t("Connect an account"),
        onClick: () => onNavigate("accounts", { connect: true }),
      }}
    />
  );
}

export type AccountPickerProps = {
  client: SocialClient;
  projectId?: string;
  snapshot?: SocialSnapshot;
  signatures: PostSignature[];
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  anchor: PopoverAnchor;
  onClose: () => void;
  onNavigate: SocialScreenProps["onNavigate"];
};

/** Which accounts get the post, one by one or as a saved set. */
export function AccountPicker({
  client,
  projectId,
  snapshot,
  signatures,
  draft,
  onDraft,
  anchor,
  onClose,
  onNavigate,
}: AccountPickerProps) {
  const accounts = snapshot?.accounts ?? [];
  const removed = draft.accountIds.filter((id) => !accounts.some((account) => account.id === id));
  const toggle = (id: string) =>
    onDraft((current) => ({ ...current, accountIds: toggleAccount(current.accountIds, id) }));
  return (
    <Popover
      anchor={anchor}
      kind="dialog"
      variant="panel"
      size="lg"
      align="start"
      flow="scroll"
      initialFocus="input"
      aria-label={t("Accounts")}
      onDismiss={onClose}
    >
      <div className="content-popover-form">
        <FieldGroup legend={t("Accounts")} hideLegend gap="sm">
          {accounts.map((account) => {
            const availability = accountAvailability(account, { projectId, snapshot, draft });
            const checked = draft.accountIds.includes(account.id);
            return (
              <div key={account.id} className="content-account-choice">
                <Checkbox
                  size="body"
                  checked={checked}
                  // ui-drift-ignore: disabled-without-reason -- The reason is the visible description of the row.
                  disabled={availability.disabled && !checked}
                  onChange={() => toggle(account.id)}
                  label={
                    <span className="content-platform-heading">
                      <PlatformIcon platform={account.platform} className="icon-sm" />
                      <span>{account.name}</span>
                    </span>
                  }
                  description={availability.disabled ? availability.reason : undefined}
                  className="content-check content-account"
                />
                {availability.disabled ? (
                  <Button
                    variant="link"
                    size="sm"
                    aria-label={t("Open {p0}", { p0: account.name })}
                    onClick={() => onNavigate("accounts", { accountId: account.id })}
                  >
                    {t("Fix")}
                  </Button>
                ) : null}
              </div>
            );
          })}
          {/* Chosen accounts that are gone: shown checked, so the owner can remove them. */}
          {removed.map((id) => (
            <Checkbox
              key={id}
              size="body"
              checked
              onChange={() => toggle(id)}
              label={<Text tone="secondary">{t("Account no longer available")}</Text>}
              className="content-check content-account"
            />
          ))}
        </FieldGroup>
        <AccountSets
          client={client}
          projectId={projectId}
          accounts={accounts}
          signatures={signatures}
          draft={draft}
          onDraft={onDraft}
        />
      </div>
    </Popover>
  );
}

/** Saved choices of accounts with their options, and saving the present one under a name. */
function AccountSets({
  client,
  projectId,
  accounts,
  signatures,
  draft,
  onDraft,
}: Pick<AccountPickerProps, "client" | "projectId" | "signatures" | "draft" | "onDraft"> & {
  accounts: SocialAccount[];
}) {
  const queryClient = useQueryClient();
  const pending = useSocialPending();
  const { data: sets, error } = usePostSets(client, projectId);
  const [appliedId, setAppliedId] = useState("");
  const [name, setName] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const known = new Set(accounts.map((account) => account.id));
  const available = (set: PostSet) => set.accountIds.filter((id) => known.has(id));
  const chosen = JSON.stringify([...draft.accountIds].sort());
  // Changing the accounts afterwards leaves the set, so it no longer shows as chosen.
  const active = sets?.find(
    (set) => set.id === appliedId && JSON.stringify(available(set).sort()) === chosen,
  );
  const missing = active ? active.accountIds.length - available(active).length : 0;
  const save = () => {
    const signatureId = currentSignature(draft.text, signatures)?.id;
    const input: PostSetSaveInput = {
      name: name!.trim(),
      ...setFromDraft(draft),
      ...(projectId ? { projectId } : {}),
      ...(signatureId ? { signatureId } : {}),
    };
    void pending
      .run("content.set", async () => {
        setSaveError(undefined);
        const saved = await client.request<PostSet>("sets.save", input);
        await queryClient.invalidateQueries({ queryKey: kitKey(client, "sets.list", projectId) });
        setAppliedId(saved.id);
        setName(undefined);
      })
      .catch((caught: unknown) => setSaveError(kitErrorText(caught)));
  };
  if (error)
    return (
      <InlineError details={kitErrorText(error)}>
        {t("Could not load the account sets.")}
      </InlineError>
    );
  if (!sets || (!sets.length && !draft.accountIds.length)) return null;
  return (
    <>
      <Divider decorative />
      {sets.length ? (
        <div className="content-sets" role="group" aria-label={t("Account sets")}>
          <Text size="caption" tone="secondary">
            {t("Sets")}
          </Text>
          {sets.map((set) => (
            <Button
              key={set.id}
              variant="outline"
              size="xs"
              aria-pressed={active?.id === set.id}
              disabled={!available(set).length}
              disabledReason={t("The accounts of this set are no longer available.")}
              onClick={() => {
                setAppliedId(set.id);
                onDraft((current) => applySet(current, set, known, signatures));
              }}
            >
              {set.name}
            </Button>
          ))}
        </div>
      ) : null}
      {missing ? (
        <InlineMessage tone="warning">
          {t("Accounts of this set that are no longer available: {p0}", { p0: missing })}
        </InlineMessage>
      ) : null}
      {name === undefined ? (
        draft.accountIds.length && !active ? (
          <Button variant="ghost" size="sm" className="content-action" onClick={() => setName("")}>
            {t("Save this choice as a set…")}
          </Button>
        ) : null
      ) : (
        <form
          className="content-popover-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && draft.accountIds.length) save();
          }}
        >
          <TextField
            label={t("Set name")}
            autoFocus
            maxLength={80}
            value={name}
            error={saveError}
            onChange={(event) => {
              setName(event.target.value);
              setSaveError(undefined);
            }}
          />
          <span className="content-suggestion-actions">
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              loading={pending.is("content.set")}
              disabled={!name.trim() || !draft.accountIds.length}
            >
              {t("Save")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setName(undefined);
                setSaveError(undefined);
              }}
            >
              {t("Cancel")}
            </Button>
          </span>
        </form>
      )}
    </>
  );
}
