import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ChevronDown } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Text } from "../../../shared/ui/Text";
import {
  AUTOMATION_TEMPLATE_CATEGORIES,
  automationTemplates,
  type AutomationTemplate,
  type AutomationTemplateCategoryId,
} from "../model/automationTemplates";
import { templateOffered } from "../model/hostEvents";
import {
  isInboxProviderEnabled,
  useExperimentalFeatures,
} from "../../settings/public/experimentalFeatures";

/** Searchable list of examples by category. Picking one fills the draft's instructions and trigger. */
export function AutomationTemplateMenu({
  disabled,
  capabilities,
  hasProject,
  onPick,
}: {
  disabled?: boolean;
  /** What the Host that will run the draft advertises; it offers only what that Host can run. */
  capabilities: readonly string[];
  hasProject: boolean;
  onPick: (template: AutomationTemplate) => void;
}) {
  useLocale();
  const experimental = useExperimentalFeatures();
  const templates = automationTemplates().filter((template) => {
    if (
      (template.category === "social" || template.trigger.kind === "social") &&
      !experimental.social
    )
      return false;
    if (
      template.trigger.kind !== "time" &&
      template.trigger.kind !== "tasks" &&
      template.trigger.kind !== "social" &&
      !isInboxProviderEnabled(template.trigger.kind)
    )
      return false;
    return templateOffered(template, capabilities, hasProject);
  });
  const categoryLabels: Record<AutomationTemplateCategoryId, string> = {
    all: t("All"),
    popular: t("Popular"),
    review: t("Code Review"),
    security: t("Security"),
    incidents: t("Incidents & Triage"),
    research: t("Data & Research"),
    environment: t("Environment"),
    tasks: t("Tasks"),
    social: t("Social Media"),
    planning: t("Planning"),
  };
  const options = AUTOMATION_TEMPLATE_CATEGORIES.flatMap((category) =>
    templates
      .filter((template) => template.category === category.id)
      .map((template) => ({
        value: template.id,
        label: template.name,
        description: template.description,
        group: categoryLabels[category.id],
      })),
  );
  return (
    <SearchableSelect
      hideLabel
      label={t("Template")}
      value=""
      disabled={disabled}
      options={options}
      searchPlaceholder={t("Search templates")}
      side="top"
      align="start"
      menuMinWidth={320}
      onChange={(id) => {
        const template = templates.find((entry) => entry.id === id);
        if (template) onPick(template);
      }}
      renderTrigger={({ props }) => (
        <Button
          {...props}
          variant="ghost"
          className="min-w-0 max-w-full"
          endIcon={<ChevronDown className="icon-xs" aria-hidden />}
        >
          <Text truncate size="inherit" tone="inherit">
            {t("Template")}
          </Text>
        </Button>
      )}
    />
  );
}
