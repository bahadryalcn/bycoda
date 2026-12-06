import {
  getLanguagePreference,
  getDomainLanguagePreference,
  setDomainLanguagePreference,
  type LanguageDomain,
  isLocale,
  LANGUAGES,
  setLanguagePreference,
  t,
  useLocale,
} from "../../../shared/i18n";
import { Select } from "../../../shared/ui/Select";
import { Group, Row, useConfirmedPreferences } from "../../../shared/ui/settings";

export function LanguageSettings() {
  useLocale();
  const { commit, pending, feedback } = useConfirmedPreferences();
  const change = (value: string) => {
    if (value !== "system" && !isLocale(value)) return;
    commit("interface-language", {
      write: async () => {
        await setLanguagePreference(value);
        return true;
      },
    });
  };
  return (
    <Group title={t("Language")}>
      <Row
        id="interface-language"
        label={t("Application language")}
        modified={!pending("interface-language") && getLanguagePreference() !== "system"}
        onReset={() => change("system")}
        feedback={feedback("interface-language")}
      >
        <Select
          hideLabel
          label={t("Application language")}
          value={getLanguagePreference()}
          options={[{ value: "system", label: t("System language") }, ...LANGUAGES]}
          onValueChange={change}
          disabled={pending("interface-language")}
        />
      </Row>
      <DomainLanguageRow domain="git" commit={commit} pending={pending} feedback={feedback} />
      <DomainLanguageRow domain="technical" commit={commit} pending={pending} feedback={feedback} />
    </Group>
  );
}

function DomainLanguageRow({
  domain,
  commit,
  pending,
  feedback,
}: {
  domain: LanguageDomain;
  commit: ReturnType<typeof useConfirmedPreferences>["commit"];
  pending: ReturnType<typeof useConfirmedPreferences>["pending"];
  feedback: ReturnType<typeof useConfirmedPreferences>["feedback"];
}) {
  useLocale();
  const id = `${domain}-language`;
  const label = domain === "git" ? t("Git interface language") : t("Technical interface language");
  const change = (value: string) => {
    if (value !== "app" && !isLocale(value)) return;
    commit(id, {
      write: async () => {
        await setDomainLanguagePreference(domain, value);
        return true;
      },
    });
  };
  return (
    <Row
      id={id}
      label={label}
      modified={!pending(id) && getDomainLanguagePreference(domain) !== "en"}
      onReset={() => change("en")}
      feedback={feedback(id)}
      description={
        domain === "git"
          ? t("Git panels, branches, commits and diffs. English by default.")
          : t("Terminal, file viewer and developer tools. Code and output stay as written.")
      }
    >
      <Select
        hideLabel
        label={label}
        value={getDomainLanguagePreference(domain)}
        options={[{ value: "app", label: t("Follow application language") }, ...LANGUAGES]}
        onValueChange={change}
        disabled={pending(id)}
      />
    </Row>
  );
}
