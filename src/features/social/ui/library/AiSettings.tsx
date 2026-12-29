import { useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { InlineError } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Select } from "../../../../shared/ui/Select";
import { Group, Row } from "../../../../shared/ui/settings";
import { Text } from "../../../../shared/ui/Text";
import { isRemoteProvider, REMOTE_PROVIDERS } from "../../../connections/public/protocol";
import { openDecisionModelsSettings } from "../../../decision-models";
import { ModelLabel } from "../../../sessions/public/ModelLabel";
import { ModelPicker } from "../../../sessions/public/ModelPicker";
import { useModelSource } from "../../../sessions/public/modelSource";
import {
  SOCIAL_PLATFORMS,
  SOCIAL_PLATFORM_NAMES,
  type SocialAccount,
  type SocialAgent,
  type SocialPlatform,
  type SocialPolicies,
  type SocialPolicy,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { DEFAULT_SOCIAL_POLICIES } from "../../model/socialPolicy";
import { parseCharacterLimit } from "../accounts/accountsModel";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { PlatformIcon } from "../common/PlatformIcon";
import { SocialFirstRun } from "../shell/SocialFirstRun";
import { SocialModelSource } from "../shell/SocialModelSource";
import { effectiveForScope, readScope, withAgent, type PolicyScope } from "./policyScope";
import { savePolicyScope } from "./savePolicy";

type LimitKey = "maxContentCharacters" | "maxCommentCharacters" | "maxMessageCharacters";
type LimitDrafts = Record<LimitKey, string>;

export type AiSettingsProps = {
  client: SocialClient;
  /** Selected Host machine id; shows the optional decision model setup card until configured or dismissed. */
  machineId?: string;
  policies?: SocialPolicies;
  /** Connected accounts on this Host; narrows platform choices to connected or customized platforms when non-empty. */
  accounts?: readonly SocialAccount[];
  hostOnline?: boolean;
  onChanged(): void;
};

function limitFields(): { key: LimitKey; label: string }[] {
  return [
    { key: "maxContentCharacters", label: t("Post length") },
    { key: "maxCommentCharacters", label: t("Comment length") },
    { key: "maxMessageCharacters", label: t("Message length") },
  ];
}

function draftsOf(stored: SocialPolicy): LimitDrafts {
  return {
    maxContentCharacters: stored.maxContentCharacters?.toString() ?? "",
    maxCommentCharacters: stored.maxCommentCharacters?.toString() ?? "",
    maxMessageCharacters: stored.maxMessageCharacters?.toString() ?? "",
  };
}

function hasLimits(policy: SocialPolicy): boolean {
  return (
    policy.maxContentCharacters !== undefined ||
    policy.maxCommentCharacters !== undefined ||
    policy.maxMessageCharacters !== undefined
  );
}

/** Short summary of non-default platform models and text limits so closed disclosure never hides state. */
export function aiOverridesSummary(policies: SocialPolicies): string {
  const parts: string[] = [];
  const customPlatforms = Object.values(policies.platforms).filter(
    (entry) => entry && (entry.agent || hasLimits(entry)),
  ).length;
  if (customPlatforms === 1) parts.push(t("1 platform customized"));
  else if (customPlatforms > 1)
    parts.push(t("{p0} platforms customized", { p0: formatNumber(customPlatforms) }));
  const globalLimits = [
    policies.global.maxContentCharacters !== undefined
      ? t("Post {p0}", { p0: formatNumber(policies.global.maxContentCharacters) })
      : "",
    policies.global.maxCommentCharacters !== undefined
      ? t("Comment {p0}", { p0: formatNumber(policies.global.maxCommentCharacters) })
      : "",
    policies.global.maxMessageCharacters !== undefined
      ? t("Message {p0} (limit)", { p0: formatNumber(policies.global.maxMessageCharacters) })
      : "",
  ].filter(Boolean);
  if (globalLimits.length) parts.push(globalLimits.join(", "));
  return parts.length ? parts.join(" · ") : t("Default");
}

function platformScopeChoices(
  policies: SocialPolicies,
  accounts?: readonly SocialAccount[],
): SocialPlatform[] {
  if (!accounts?.length) return [...SOCIAL_PLATFORMS];
  const relevant = new Set<SocialPlatform>();
  for (const account of accounts) relevant.add(account.platform);
  for (const platform of SOCIAL_PLATFORMS) {
    const entry = policies.platforms[platform];
    if (entry && (entry.agent || hasLimits(entry))) relevant.add(platform);
  }
  return SOCIAL_PLATFORMS.filter((platform) => relevant.has(platform));
}

/**
 * AI model, per-platform model overrides, text length limits and the optional decision model card.
 * Mounted inside Rules > What AI may do.
 */
export function AiSettings({
  client,
  machineId,
  policies = DEFAULT_SOCIAL_POLICIES,
  accounts,
  hostOnline = true,
  onChanged,
}: AiSettingsProps) {
  const [scope, setScope] = useState<PolicyScope>("global");
  const [unsavedLimits, setUnsavedLimits] = useState<Partial<Record<PolicyScope, LimitDrafts>>>({});
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The AI model could not be saved. Try again."),
  );
  const offlineReason = hostOnline
    ? undefined
    : t("Connect to this computer to change these settings.");
  const globalAgent = readScope(policies, "global").agent;
  const platforms = platformScopeChoices(policies, accounts);
  const activeScope: PolicyScope =
    scope === "global" || platforms.includes(scope) ? scope : "global";
  const scopeOwnAgent = readScope(policies, activeScope).agent;
  const scopeEffectiveAgent = effectiveForScope(policies, activeScope).agent;
  const summary = aiOverridesSummary(policies);

  const saveAgent = (targetScope: PolicyScope, agent: SocialAgent | undefined) =>
    void write(`ai.model:${targetScope}`, () =>
      savePolicyScope(
        client,
        policies,
        targetScope,
        withAgent(readScope(policies, targetScope), agent),
      ),
    )
      .then((result) => result !== undefined && onChanged())
      .catch(() => undefined);

  const savingGlobal = is("ai.model:global");
  const savingScoped = is(`ai.model:${activeScope}`);

  return (
    <div className="flex min-w-0 flex-col gap-(--space-4)">
      {machineId ? <SocialFirstRun machineId={machineId} /> : null}
      <Group
        title={t("AI model")}
        feedback={
          failureTitle ? (
            <InlineError details={details}>{failureTitle}</InlineError>
          ) : savingGlobal || savingScoped ? (
            <LoadingText>{t("Saving…")}</LoadingText>
          ) : null
        }
      >
        <Row label={t("Default model")} disabled={!hostOnline} disabledReason={offlineReason}>
          <SocialModelSource
            model={globalAgent?.model ?? ""}
            values={globalAgent?.modelSettings ?? {}}
          >
            <ModelPicker
              harness={
                globalAgent && isRemoteProvider(globalAgent.provider)
                  ? globalAgent.provider
                  : "claude"
              }
              model={globalAgent?.model ?? ""}
              values={globalAgent?.modelSettings ?? {}}
              accountId={globalAgent?.providerAccountId}
              accountChoices
              settingsScope="reasoning-and-speed"
              extrasDisabled={!hostOnline || savingGlobal}
              allowedHarnesses={REMOTE_PROVIDERS}
              presentation="field"
              inheritChoice={{
                label: t("Choose a model"),
                selected: !globalAgent,
                onSelect: () => saveAgent("global", undefined),
              }}
              onChange={(harness, model, providerAccountId) => {
                if (isRemoteProvider(harness))
                  saveAgent("global", {
                    provider: harness,
                    ...(model ? { model } : {}),
                    ...(providerAccountId ? { providerAccountId } : {}),
                    ...(globalAgent?.provider === harness && globalAgent.modelSettings
                      ? { modelSettings: globalAgent.modelSettings }
                      : {}),
                  });
              }}
              onSettingsChange={(modelSettings) => {
                if (globalAgent) saveAgent("global", { ...globalAgent, modelSettings });
              }}
            />
          </SocialModelSource>
        </Row>
        <Row label={t("Decision model")} description={t("Used for browser and automation checks.")}>
          <Button variant="ghost" size="sm" onClick={() => openDecisionModelsSettings()}>
            {t("Configure")}
          </Button>
        </Row>
        <Disclosure
          variant="row"
          summary={
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-(--space-2)">
              <span>{t("Platform models & text limits")}</span>
              <Text as="span" size="caption" tone="muted">
                {summary}
              </Text>
            </span>
          }
        >
          <div className="flex min-w-0 flex-col gap-(--space-3) px-(--ui-row-inset-inline) py-(--ui-row-inset-block)">
            <div className="flex min-w-0 flex-wrap items-end gap-(--space-3)">
              <Select
                label={t("Apply to")}
                value={activeScope}
                options={[
                  { value: "global", label: t("All accounts") },
                  ...platforms.map((platform) => ({
                    value: platform,
                    label: SOCIAL_PLATFORM_NAMES[platform],
                    icon: <PlatformIcon platform={platform} />,
                  })),
                ]}
                onValueChange={(value) => setScope(value as PolicyScope)}
              />
            </div>
            {activeScope !== "global" ? (
              <Row
                label={t("Model for {p0}", { p0: SOCIAL_PLATFORM_NAMES[activeScope] })}
                disabled={!hostOnline}
                disabledReason={offlineReason}
              >
                <SocialModelSource
                  model={scopeEffectiveAgent?.model ?? ""}
                  values={scopeEffectiveAgent?.modelSettings ?? {}}
                >
                  <ModelPicker
                    harness={
                      scopeEffectiveAgent && isRemoteProvider(scopeEffectiveAgent.provider)
                        ? scopeEffectiveAgent.provider
                        : "claude"
                    }
                    model={scopeEffectiveAgent?.model ?? ""}
                    values={scopeEffectiveAgent?.modelSettings ?? {}}
                    accountId={scopeEffectiveAgent?.providerAccountId}
                    accountChoices
                    settingsScope="reasoning-and-speed"
                    extrasDisabled={!hostOnline || savingScoped}
                    allowedHarnesses={REMOTE_PROVIDERS}
                    presentation="field"
                    inheritChoice={{
                      label: t("Use the all-accounts model"),
                      selected: !scopeOwnAgent,
                      onSelect: () => saveAgent(activeScope, undefined),
                    }}
                    onChange={(harness, model, providerAccountId) => {
                      if (isRemoteProvider(harness))
                        saveAgent(activeScope, {
                          provider: harness,
                          ...(model ? { model } : {}),
                          ...(providerAccountId ? { providerAccountId } : {}),
                          ...(scopeEffectiveAgent?.provider === harness &&
                          scopeEffectiveAgent.modelSettings
                            ? { modelSettings: scopeEffectiveAgent.modelSettings }
                            : {}),
                        });
                    }}
                    onSettingsChange={(modelSettings) => {
                      if (scopeEffectiveAgent)
                        saveAgent(activeScope, { ...scopeEffectiveAgent, modelSettings });
                    }}
                  />
                  {!scopeOwnAgent && scopeEffectiveAgent ? (
                    <InheritedModelLabel agent={scopeEffectiveAgent} />
                  ) : null}
                </SocialModelSource>
              </Row>
            ) : null}
            <LimitFields
              key={`${activeScope}:${JSON.stringify(readScope(policies, activeScope))}`}
              client={client}
              policies={policies}
              scope={activeScope}
              hostOnline={hostOnline}
              offlineReason={offlineReason}
              unsaved={unsavedLimits[activeScope]}
              onUnsavedChange={(drafts) =>
                setUnsavedLimits((current) => ({ ...current, [activeScope]: drafts }))
              }
              onSaved={() => setUnsavedLimits(({ [activeScope]: _saved, ...rest }) => rest)}
              onChanged={onChanged}
            />
          </div>
        </Disclosure>
      </Group>
    </div>
  );
}

function InheritedModelLabel({ agent }: { agent: SocialAgent }) {
  const source = useModelSource();
  return (
    <ModelLabel
      harness={agent.provider}
      model={agent.model ?? ""}
      name={
        isRemoteProvider(agent.provider)
          ? source.resolve(agent.provider, agent.model).name
          : undefined
      }
    />
  );
}

function LimitFields({
  client,
  policies,
  scope,
  hostOnline,
  offlineReason,
  unsaved,
  onUnsavedChange,
  onSaved,
  onChanged,
}: {
  client: SocialClient;
  policies: SocialPolicies;
  scope: PolicyScope;
  hostOnline: boolean;
  offlineReason?: string;
  unsaved: LimitDrafts | undefined;
  onUnsavedChange(drafts: LimitDrafts): void;
  onSaved(): void;
  onChanged(): void;
}) {
  const stored = readScope(policies, scope);
  const storedDrafts = draftsOf(stored);
  const effective = effectiveForScope(policies, scope);
  const fields = limitFields();
  const [drafts, setDrafts] = useState<LimitDrafts>(() => unsaved ?? storedDrafts);
  const [localMessage, setLocalMessage] = useState("");
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The limits could not be saved. Try again."),
  );
  const dirty = fields.some(({ key }) => drafts[key].trim() !== storedDrafts[key].trim());

  const edit = (key: LimitKey, value: string) => {
    const next = { ...drafts, [key]: value };
    setDrafts(next);
    setLocalMessage("");
    onUnsavedChange(next);
  };

  const save = () => {
    const next: SocialPolicy = { ...stored };
    for (const field of fields) {
      const result = parseCharacterLimit(drafts[field.key]);
      if (!result.ok) {
        setLocalMessage(result.message);
        return;
      }
      if (result.value === undefined) delete next[field.key];
      else next[field.key] = result.value;
    }
    setLocalMessage("");
    void write("policy.limits", () => savePolicyScope(client, policies, scope, next))
      .then((result) => {
        if (result === undefined) return;
        onSaved();
        onChanged();
      })
      .catch(() => undefined);
  };

  return (
    <form
      className="flex min-w-0 flex-col gap-(--space-3)"
      onSubmit={(event) => {
        event.preventDefault();
        if (hostOnline) save();
      }}
    >
      <div className="grid grid-cols-1 gap-(--space-3) sm:grid-cols-3">
        {fields.map((field) => (
          <NumberField
            key={field.key}
            label={field.label}
            min={1}
            max={20000}
            step={1}
            value={drafts[field.key]}
            placeholder={effective[field.key]?.toString() ?? ""}
            disabled={!hostOnline || is("policy.limits")}
            onChange={(event) => edit(field.key, event.currentTarget.value)}
          />
        ))}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-(--space-2)">
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          loading={is("policy.limits")}
          disabled={!hostOnline || !dirty}
          disabledReason={offlineReason}
        >
          {t("Save limits")}
        </Button>
        {dirty ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={is("policy.limits")}
            disabledReason={is("policy.limits") ? t("Saving…") : undefined}
            onClick={() => {
              setDrafts(storedDrafts);
              setLocalMessage("");
              onSaved();
            }}
          >
            {t("Discard")}
          </Button>
        ) : null}
        <Text as="span" size="caption" tone="muted">
          {t("Leave a field blank to inherit its value.")}
        </Text>
      </div>
      {localMessage ? (
        <InlineError>{localMessage}</InlineError>
      ) : failureTitle ? (
        <InlineError details={details}>{failureTitle}</InlineError>
      ) : null}
    </form>
  );
}
