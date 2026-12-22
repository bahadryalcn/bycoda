import "./ProviderDefaults.css";
import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import { EffortScale } from "../../../shared/ui/EffortScale";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Group, Row, SettingsFeedback } from "../../../shared/ui/settings";
import { Text } from "../../../shared/ui/Text";
import { AccountColorDot } from "../../providers/public/accountIdentity";
import { refreshProviderCatalog } from "../../providers/public/catalogReceipts";
import {
  providerAccounts,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import { HarnessIcon } from "../../sessions/public/HarnessIcon";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { ascendingEffortOptions } from "../../sessions/public/modelPickerData";
import { modelEffortSetting, modelsFor, resolveModel } from "../../sessions/public/models";
import {
  effectiveDefaultChoice,
  modelDefaultEffort,
  withDefaultAccount,
  withDefaultEffort,
  withDefaultModel,
  withDefaultProvider,
} from "../model/defaultChoice";
import { modelSettingText } from "../model/modelSettingText";
import type { DefaultsDraft, DefaultsTarget } from "../model/providerDefaultsDraft";

/**
 * The first thing on the Defaults tab: what new chats of the chosen scope start with, as it really
 * resolves (provider, account, model and effort), and editable in place. Every edit goes into the
 * page's draft.
 */
export function DefaultChoiceGroup({
  targets,
  draft,
  onDraftChange,
  providers,
  scope,
  info,
  inheritedFrom,
}: {
  /** The previewed target first; every edit applies to all of them. */
  targets: readonly DefaultsTarget[];
  draft: DefaultsDraft;
  onDraftChange: (next: DefaultsDraft) => void;
  /** Providers that can be the default. */
  providers: readonly HarnessId[];
  /** Chooses where the values apply. */
  scope: ReactNode;
  info: ReactNode;
  /** Name of what a project or group follows; undefined for all projects. */
  inheritedFrom?: string;
}) {
  useLocale();
  const target = targets[0] ?? { kind: "global" as const };
  const choice = effectiveDefaultChoice(target, draft);
  const { harness, accountId, own } = choice;
  const accounts = supportsProviderAccounts(harness) ? providerAccounts(harness) : [];
  const account = accounts.find((entry) => entry.id === accountId);
  const genericAccount =
    account?.label === t("Default account") ||
    account?.label === "Default account" ||
    account?.label.trim() === HARNESS_TITLE[harness];
  const showsAccount = accounts.length > 1 || (Boolean(account) && !genericAccount);
  // Two selects need more than a narrow row leaves beside the label: they take the full line
  // under it instead of wrapping cramped at its start.
  const choiceLayout = (paired: boolean) =>
    `grid w-112 max-w-full min-w-0 items-center gap-2 @min-[35rem]/settings-row:w-106 ${paired ? "grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))]" : "grid-cols-1"}`;
  const models = modelsFor(harness);
  const current = models.length ? resolveModel(harness, choice.model) : undefined;
  const effort = current ? modelEffortSetting(current) : undefined;
  const scoped = target.kind !== "global";
  const inherits = scoped && !own.provider && !own.account && !own.model && !own.effort;
  const options = providers.includes(harness) ? providers : [harness, ...providers];
  const levels = effort
    ? ascendingEffortOptions(effort.options).map((option) => ({
        value: option.value,
        label: modelSettingText(option.label),
      }))
    : [];
  const automatic = current ? modelDefaultEffort(harness, current.id) : undefined;
  const chosenEffort = levels.some((level) => level.value === choice.effort) ? choice.effort! : "";
  const inheritLabel = t("Use the inherited value");
  return (
    <Group
      id="default-provider"
      layout="full"
      title={t("New chats start with")}
      info={info}
      description={
        inherits && inheritedFrom ? t("Inherited from {p0}", { p0: inheritedFrom }) : undefined
      }
      descriptionVisible
      action={scope}
    >
      <Row
        label={showsAccount ? t("Provider and account") : t("Provider")}
        controlWidth="wide"
        modified={own.provider || own.account}
        onReset={() =>
          onDraftChange(
            withDefaultProvider(
              withDefaultAccount(draft, targets, harness, null),
              targets,
              scoped ? null : harness,
            ),
          )
        }
        resetLabel={inheritLabel}
        feedback={
          choice.accountMissing ? (
            <SettingsFeedback state="warning">
              {t("The saved account no longer exists, so {p0} is used. Choose an account.", {
                p0: account?.label ?? t("Default account"),
              })}
            </SettingsFeedback>
          ) : undefined
        }
      >
        <div className={choiceLayout(showsAccount)}>
          <SearchableSelect
            hideLabel
            searchable={false}
            label={t("Default provider")}
            value={harness}
            options={options.map((id) => ({
              value: id,
              label: HARNESS_TITLE[id],
              icon: <HarnessIcon harness={id} className="icon-sm" />,
            }))}
            onChange={(value) =>
              onDraftChange(withDefaultProvider(draft, targets, value as HarnessId))
            }
          />
          {accounts.length > 1 ? (
            <SearchableSelect
              hideLabel
              searchable={accounts.length > 5}
              label={t("Default account")}
              value={accountId ?? ""}
              options={accounts.map((entry) => ({
                value: entry.id,
                label: entry.label,
                icon: <AccountColorDot account={entry} />,
              }))}
              onChange={(value) =>
                onDraftChange(withDefaultAccount(draft, targets, harness, value))
              }
            />
          ) : account && !genericAccount ? (
            <Text size="secondary" tone="secondary" truncate className="min-w-0">
              {account.label}
            </Text>
          ) : null}
        </div>
      </Row>
      <Row
        label={t("Model")}
        controlWidth="wide"
        modified={own.model}
        onReset={() => onDraftChange(withDefaultModel(draft, targets, choice, null))}
        resetLabel={inheritLabel}
      >
        <div className={choiceLayout(false)}>
          {current ? (
            <SearchableSelect
              hideLabel
              label={t("Default model")}
              triggerProps={{
                onClick: (event) => {
                  if (event.currentTarget.getAttribute("aria-expanded") !== "true")
                    refreshProviderCatalog(harness, { force: true }).catch(() => undefined);
                },
              }}
              value={current.id}
              options={models.map((item) => ({
                value: item.id,
                label: item.name,
                keywords: item.id,
                icon: <ModelLabel model={item.id} harness={harness} iconOnly />,
              }))}
              onChange={(model) => onDraftChange(withDefaultModel(draft, targets, choice, model))}
            />
          ) : (
            <Text size="caption" tone="muted">
              {isHarnessAvailable(harness) ? t("Loading models…") : t("Available after CLI setup")}
            </Text>
          )}
        </div>
      </Row>
      {effort ? (
        <Row
          label={t("Effort")}
          controlWidth="wide"
          modified={own.effort}
          onReset={() => onDraftChange(withDefaultEffort(draft, targets, choice, null))}
          resetLabel={inheritLabel}
        >
          <div className="provider-effort">
            <EffortScale
              label={t("Default effort")}
              showLabel={false}
              value={chosenEffort}
              inheritedValue={automatic}
              // Over an inherited level there is no Automatic to return to; the reset is.
              automatic={
                scoped && choice.effort
                  ? undefined
                  : {
                      on: !chosenEffort,
                      onChange: (on) => {
                        if (on) onDraftChange(withDefaultEffort(draft, targets, choice, null));
                      },
                    }
              }
              options={levels}
              onValueChange={(value) =>
                onDraftChange(withDefaultEffort(draft, targets, choice, value || null))
              }
            />
          </div>
        </Row>
      ) : null}
    </Group>
  );
}
