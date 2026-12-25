import { useQueryClient } from "@tanstack/react-query";
import { useState, type SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Select } from "../../../../shared/ui/Select";
import { TextField } from "../../../../shared/ui/TextField";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { PostSet, PostSetSaveInput, PostSignature } from "../../model/publishingKit";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { ContentDraft } from "./contentDraft";
import { applySet, setFromDraft } from "./contentSets";
import { currentSignature } from "./contentSignature";
import { kitErrorText, kitKey, usePostSets } from "./useContentKit";

/** Picks a saved choice of accounts and options, or saves the current one under a name. */
export function ContentSetField({
  client,
  projectId,
  accounts,
  signatures,
  draft,
  onDraft,
  locked,
}: {
  client: SocialClient;
  projectId?: string;
  /** Every account of the Host, to leave out the ones a set names but that are gone. */
  accounts: SocialAccount[];
  signatures: PostSignature[];
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  /** Why the post cannot be changed right now. */
  locked?: string;
}) {
  const disabled = !!locked;
  const queryClient = useQueryClient();
  const pending = useSocialPending();
  const { data: sets, error } = usePostSets(client, projectId);
  const [appliedId, setAppliedId] = useState("");
  const [missing, setMissing] = useState(0);
  const [name, setName] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const known = new Set(accounts.map((account) => account.id));
  const available = (set: PostSet) => set.accountIds.filter((id) => known.has(id));
  const applied = sets?.find((set) => set.id === appliedId);
  // Changing the accounts afterwards leaves the set, so it no longer shows as chosen.
  const active =
    applied &&
    JSON.stringify(available(applied).sort()) === JSON.stringify([...draft.accountIds].sort());
  const choose = (id: string) => {
    const set = sets?.find((item) => item.id === id);
    if (!set) return;
    setAppliedId(id);
    setMissing(set.accountIds.length - available(set).length);
    onDraft((current) => applySet(current, set, known, signatures));
  };
  const save = () => {
    const input: PostSetSaveInput = {
      name: name!.trim(),
      ...setFromDraft(draft),
      ...(projectId ? { projectId } : {}),
      signatureId: currentSignature(draft.text, signatures)?.id,
    };
    if (!input.signatureId) delete input.signatureId;
    void pending
      .run("content.set", async () => {
        setSaveError(undefined);
        const saved = await client.request<PostSet>("sets.save", input);
        await queryClient.invalidateQueries({ queryKey: kitKey(client, "sets.list", projectId) });
        setAppliedId(saved.id);
        setMissing(0);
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
    <div className="content-set">
      {sets.length ? (
        <Select
          label={t("Account set")}
          placeholder={t("Choose a set")}
          value={active ? appliedId : ""}
          disabled={disabled}
          options={sets.map((set) => ({
            value: set.id,
            label: set.name,
            ...(available(set).length
              ? {}
              : {
                  disabled: true,
                  disabledReason: t("The accounts of this set are no longer available."),
                }),
          }))}
          onValueChange={choose}
        />
      ) : null}
      {name === undefined ? (
        draft.accountIds.length && !active ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            disabledReason={locked}
            onClick={() => setName("")}
          >
            {t("Save as set")}
          </Button>
        ) : null
      ) : (
        <>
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
          <Button
            variant="secondary"
            size="sm"
            loading={pending.is("content.set")}
            disabled={disabled || !name.trim() || !draft.accountIds.length}
            disabledReason={
              locked ??
              (draft.accountIds.length ? t("Enter a name.") : t("Choose an account first."))
            }
            onClick={save}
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
        </>
      )}
      {active && missing ? (
        <InlineMessage tone="warning">
          {t("Accounts of this set that are no longer available: {p0}", { p0: missing })}
        </InlineMessage>
      ) : null}
    </div>
  );
}
