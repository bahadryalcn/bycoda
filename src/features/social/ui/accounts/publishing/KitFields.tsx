import { useId } from "react";
import { t } from "../../../../../shared/i18n";
import { Checkbox } from "../../../../../shared/ui/Checkbox";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { FieldLabel } from "../../../../../shared/ui/Field";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { Select } from "../../../../../shared/ui/Select";
import { Text } from "../../../../../shared/ui/Text";
import type { PostSignature } from "../../../model/publishingKit";
import { SOCIAL_PLATFORM_NAMES, type SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { PlatformIcon } from "../../common/PlatformIcon";
import { kitErrorText, usePostSignatures } from "../../content/useContentKit";

/** Every account as a row with its check on the right. A removed account stays listed so it can be cleared. */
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
  const baseId = useId();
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
        const controlId = `${baseId}-account-${account.id}`;
        const label = t("{p0} ({p1})", {
          p0: account.name,
          p1: SOCIAL_PLATFORM_NAMES[account.platform],
        });
        return (
          <div
            key={account.id}
            className="flex min-w-0 items-center justify-between gap-(--space-3) py-(--space-1)"
          >
            <div className="flex min-w-0 flex-1 items-start gap-(--space-2)">
              <PlatformIcon platform={account.platform} />
              <div className="flex min-w-0 flex-1 flex-col">
                <FieldLabel htmlFor={controlId} size="secondary">
                  {label}
                </FieldLabel>
                {reason ? (
                  <Text as="span" size="caption" tone="muted">
                    {reason}
                  </Text>
                ) : null}
              </div>
            </div>
            <Checkbox
              id={controlId}
              checked={checked}
              disabled={disabled || (!checked && !!reason)}
              disabledReason={disabled ? t("Wait for the current change to finish.") : undefined}
              onChange={(event) => toggle(account.id, event.target.checked)}
            />
          </div>
        );
      })}
      {missing.map((id) => {
        const controlId = `${baseId}-missing-${id}`;
        return (
          <div
            key={id}
            className="flex min-w-0 items-center justify-between gap-(--space-3) py-(--space-1)"
          >
            <FieldLabel htmlFor={controlId} size="secondary">
              {t("Account that is no longer available")}
            </FieldLabel>
            <Checkbox
              id={controlId}
              checked
              disabled={disabled}
              disabledReason={disabled ? t("Wait for the current change to finish.") : undefined}
              onChange={() => toggle(id, false)}
            />
          </div>
        );
      })}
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
