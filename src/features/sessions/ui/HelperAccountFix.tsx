import { useT } from "../../../shared/i18n";
import { HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
import { Button } from "../../../shared/ui/Button";
import { TriangleAlert, X } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import {
  helperAccountProblems,
  withHelperAccount,
  withoutHelperAccounts,
} from "../model/helperAccountFix";
import type { ModelSetting } from "../model/models";
import { HarnessIcon } from "./HarnessIcon";
import { ModelAccountLabel } from "./ModelAccountIdentity";

/**
 * Saved helpers whose account is missing or unclear: one row per provider with its models and a
 * button per connected account, so one click puts all of them on the chosen account. Renders
 * nothing while every account is clear.
 */
export function HelperAccountFix({
  setting,
  value,
  disabled = false,
  disabledReason,
  onChange,
}: {
  setting: ModelSetting;
  /** The stored value of the setting. */
  value: string | undefined;
  disabled?: boolean;
  /** Translated reason the control is locked. */
  disabledReason?: string;
  onChange: (value: string) => void;
}) {
  const t = useT();
  const values = { [setting.id]: value ?? "" };
  const problems = helperAccountProblems(setting, values);
  if (!problems.length) return null;
  return (
    <ul aria-label={t("Choose an account")} className="flex w-full min-w-0 flex-col gap-1">
      {problems.map(({ harness, models, accounts }) => {
        const names = models.join(", ");
        return (
          <li
            key={harness}
            data-helper-account-fix={harness}
            className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
          >
            <HarnessIcon harness={harness} className="icon-sm shrink-0" />
            <span className="flex min-w-40 flex-1 flex-col">
              <Text size="secondary" wrap="anywhere">
                {names}
              </Text>
              <Text size="caption" tone="secondary" className="inline-flex items-center gap-1">
                <TriangleAlert className="icon-sm shrink-0" tone="warning" aria-hidden />
                {accounts.length ? t("Choose an account") : t("No connected account")}
              </Text>
            </span>
            <span
              role="group"
              aria-label={t("{p0} account", { p0: HARNESS_TITLE[harness] })}
              className="flex min-w-0 flex-wrap items-center justify-end gap-1"
            >
              {accounts.map((account) => (
                <Button
                  key={account.id}
                  size="sm"
                  type="button"
                  aria-label={t("Use {p0} for {p1}", { p0: account.label, p1: names })}
                  disabled={disabled}
                  disabledReason={disabledReason}
                  onClick={() => onChange(withHelperAccount(setting, values, harness, account.id))}
                >
                  <ModelAccountLabel
                    account={{
                      accountLabel: account.label,
                      accountNumber: account.number,
                      accountColor: account.color,
                    }}
                  />
                </Button>
              ))}
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                type="button"
                label={t("Remove {p0}", { p0: names })}
                disabled={disabled}
                disabledReason={disabledReason}
                onClick={() => onChange(withoutHelperAccounts(setting, values, harness))}
              >
                <X className="icon-sm" aria-hidden />
              </Button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
