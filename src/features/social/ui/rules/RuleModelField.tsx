import { t } from "../../../../shared/i18n";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import { isRemoteProvider, REMOTE_PROVIDERS } from "../../../connections/public/protocol";
import { ModelPicker } from "../../../sessions/public/ModelPicker";
import type { SocialPolicies } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { readScope, withAgent } from "../library/policyScope";
import { savePolicyScope } from "../library/savePolicy";
import { SocialModelSource } from "../shell/SocialModelSource";

/**
 * Shown in a rule form only while no AI model is chosen, so the rule can be finished in place. The
 * choice is the default model of "What AI may do" and is saved at once.
 */
export function RuleModelField({
  client,
  policies,
  onSaved,
}: {
  client: SocialClient;
  policies: SocialPolicies;
  onSaved: () => void;
}) {
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The AI model could not be saved. Try again."),
  );
  return (
    <FieldGroup legend={t("AI model")}>
      <SocialModelSource model="" values={{}}>
        <ModelPicker
          harness="claude"
          model=""
          values={{}}
          accountChoices
          extrasDisabled={is("model")}
          allowedHarnesses={REMOTE_PROVIDERS}
          presentation="field"
          inheritChoice={{ label: t("Choose a model"), selected: true, onSelect: () => undefined }}
          onChange={(harness, model, providerAccountId) => {
            if (!isRemoteProvider(harness)) return;
            void write("model", () =>
              savePolicyScope(
                client,
                policies,
                "global",
                withAgent(readScope(policies, "global"), {
                  provider: harness,
                  ...(model ? { model } : {}),
                  ...(providerAccountId ? { providerAccountId } : {}),
                }),
              ),
            )
              .then((saved) => saved && onSaved())
              .catch(() => undefined);
          }}
          onSettingsChange={() => undefined}
        />
      </SocialModelSource>
      {failureTitle ? (
        <InlineError details={details}>{failureTitle}</InlineError>
      ) : (
        <Text as="p" size="caption" tone="muted">
          {t("Used for everything AI writes in Social. You can change it in What AI may do.")}
        </Text>
      )}
    </FieldGroup>
  );
}
