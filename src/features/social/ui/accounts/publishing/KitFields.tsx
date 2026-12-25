import { t } from "../../../../../shared/i18n";
import { Checkbox } from "../../../../../shared/ui/Checkbox";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { Select } from "../../../../../shared/ui/Select";
import type { PostSignature } from "../../../model/publishingKit";
import { SOCIAL_PLATFORM_NAMES, type SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { kitErrorText, usePostSignatures } from "../../content/useContentKit";

/** Every account as a check. An account that is gone stays listed, so it can be taken out. */
export function AccountsField({
  accounts,
  value,
  disabled,
  issue,
  onChange,
}: {
  accounts: SocialAccount[];
  value: string[];
  disabled: boolean;
  /** Why an account cannot be added; a chosen one can always be taken out. */
  issue?: (account: SocialAccount) => string | undefined;
  onChange: (accountIds: string[]) => void;
}) {
  const missing = value.filter((id) => !accounts.some((account) => account.id === id));
  const toggle = (id: string, checked: boolean) =>
    onChange(checked ? [...value, id] : value.filter((item) => item !== id));
  return (
    <FieldGroup legend={t("Accounts")} disabled={disabled} gap="sm">
      {accounts.length || missing.length ? null : (
        <EmptyState size="inline" description={t("No accounts yet. Connect one to start.")} />
      )}
      {accounts.map((account) => {
        const checked = value.includes(account.id);
        const reason = issue?.(account);
        return (
          <Checkbox
            key={account.id}
            label={t("{p0} ({p1})", {
              p0: account.name,
              p1: SOCIAL_PLATFORM_NAMES[account.platform],
            })}
            description={reason}
            checked={checked}
            disabled={disabled || (!checked && !!reason)}
            disabledReason={disabled ? t("Wait for the current change to finish.") : undefined}
            onChange={(event) => toggle(account.id, event.target.checked)}
          />
        );
      })}
      {missing.map((id) => (
        <Checkbox
          key={id}
          label={t("Account that is no longer available")}
          checked
          disabled={disabled}
          disabledReason={disabled ? t("Wait for the current change to finish.") : undefined}
          onChange={() => toggle(id, false)}
        />
      ))}
    </FieldGroup>
  );
}

/** Whether a record of this project may use the signature: a shared one, or its own project's. */
const usable = (signature: PostSignature, projectId: string) =>
  !signature.projectId || signature.projectId === projectId;

/**
 * The signatures a record of `projectId` can use, and the id to save: a signature of another
 * project is dropped, but only once the list is known.
 */
export function useSignatureChoice(client: SocialClient, projectId: string, signatureId: string) {
  const query = usePostSignatures(client, projectId || undefined);
  const signatures = query.data?.filter((signature) => usable(signature, projectId));
  const value =
    !signatures || signatures.some((signature) => signature.id === signatureId) ? signatureId : "";
  return { query, signatures: signatures ?? [], value };
}

export function SignatureField({
  choice,
  disabled,
  onChange,
}: {
  choice: ReturnType<typeof useSignatureChoice>;
  disabled: boolean;
  onChange: (signatureId: string) => void;
}) {
  const { query, signatures, value } = choice;
  if (query.isError)
    return (
      <InlineError
        details={kitErrorText(query.error)}
        retry={{ onRetry: () => void query.refetch(), pending: query.isFetching }}
      >
        {t("Could not load the signatures.")}
      </InlineError>
    );
  return (
    <Select
      label={t("Signature")}
      value={value}
      disabled={disabled || query.isPending}
      options={[
        { value: "", label: t("None") },
        ...signatures.map((signature) => ({ value: signature.id, label: signature.name })),
      ]}
      onValueChange={onChange}
    />
  );
}
