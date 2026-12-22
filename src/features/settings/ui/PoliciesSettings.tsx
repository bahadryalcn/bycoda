import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Modal } from "../../../shared/ui/Modal";
import { BookOpen } from "../../../shared/ui/icons";
import { Group, Row, Select, SettingsFeedback } from "../../../shared/ui/settings";
import { useEffect, useRef, useState } from "react";
import { openExternal } from "../../../platform/tauri/openExternal";
import { copyText } from "../../../platform/tauri/clipboard";
import { t, useLocale } from "../../../shared/i18n";
import { AgentMarkdown } from "../../sessions/public/AgentMarkdown";
import { POLICIES } from "../model/policies";
import "./policies.css";

/** The policy reader: document switcher, language, section jump and the bundled text. */
export function PoliciesSettings({ initialPolicyId }: { initialPolicyId?: string } = {}) {
  const locale = useLocale();
  const [languageOverride, setLanguageOverride] = useState<string | null>(null);
  // The mail failure belongs to the document and language it was raised for.
  const [contactErrorContext, setContactErrorContext] = useState<string | null>(null);
  const [activePolicy, setActivePolicy] = useState(
    () => POLICIES.find((policy) => policy.id === initialPolicyId) ?? POLICIES[0],
  );
  const language = languageOverride ?? (locale === "tr" ? "tr" : "en");
  const turkish = language === "tr";
  const body = turkish ? activePolicy.tr : activePolicy.en;
  const context = `${activePolicy.id}:${language}`;
  const currentContext = useRef(context);
  currentContext.current = context;
  const reader = useRef<HTMLDivElement>(null);
  const mailAttempt = useRef(0);
  const contactError = contactErrorContext === context;
  const [addressCopy, setAddressCopy] = useState<"copied" | "failed" | null>(null);
  const headings = [...body.matchAll(/^##\s+(.+)$/gm)].map((match) => match[1]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Invalidates in-flight external mailto opens when policy document context changes or unmounts.
  useEffect(() => {
    mailAttempt.current += 1;
    return () => {
      mailAttempt.current += 1;
    };
  }, [context]);

  return (
    <div
      className="policies-settings"
      ref={reader}
      onClickCapture={(event) => {
        // The shared conversation renderer only opens HTTP links. Handle our
        // published contact address here without changing conversation behavior.
        const target = event.target instanceof Element ? event.target.closest("a") : null;
        if (target?.getAttribute("href") !== "mailto:info@bycoda.codes") return;
        event.preventDefault();
        event.stopPropagation();
        const origin = currentContext.current;
        const attempt = ++mailAttempt.current;
        setContactErrorContext(null);
        setAddressCopy(null);
        void openExternal("mailto:info@bycoda.codes").catch(() => {
          if (origin === currentContext.current && attempt === mailAttempt.current)
            setContactErrorContext(origin);
        });
      }}
    >
      <div className="policy-toolbar">
        <Select
          value={activePolicy.id}
          label={t("Policy documents")}
          options={POLICIES.map((policy) => ({
            value: policy.id,
            label: turkish ? policy.trTitle : policy.title,
          }))}
          onChange={(id) => {
            setContactErrorContext(null);
            setActivePolicy(POLICIES.find((policy) => policy.id === id) ?? activePolicy);
          }}
        />
        <Select
          value={language}
          label={t("Policy language")}
          options={[
            { value: "tr", label: "Türkçe" },
            { value: "en", label: "English" },
          ]}
          onChange={setLanguageOverride}
        />
        {headings.length > 1 ? (
          <Select
            hideLabel
            label={t("Document sections")}
            value=""
            options={[
              { value: "", label: t("Jump to section") },
              ...headings.map((label, index) => ({ value: String(index), label })),
            ]}
            onChange={(value) => {
              if (value === "") return;
              const heading =
                reader.current?.querySelectorAll<HTMLElement>(".policy-document h2")[Number(value)];
              if (!heading) return;
              heading.tabIndex = -1;
              heading.scrollIntoView({ block: "start" });
              heading.focus({ preventScroll: true });
            }}
          />
        ) : null}
        <InfoPopover>
          <p>
            {t(
              "Documents are bundled for offline reading. Other interface languages use the English text.",
            )}
          </p>
          {turkish && activePolicy.id === "software-license" ? (
            <p>{t("This license is shown in its original English text.")}</p>
          ) : null}
        </InfoPopover>
      </div>
      {contactError ? (
        <SettingsFeedback
          state="error"
          action={{
            label: addressCopy === "copied" ? t("Copied") : t("Copy"),
            onClick: () => {
              void copyText("info@bycoda.codes").then(
                () => setAddressCopy("copied"),
                () => setAddressCopy("failed"),
              );
            },
          }}
        >
          {t("Could not open your email app. Copy info@bycoda.codes into your email app.")}
          {addressCopy === "failed" ? (
            <p>{t("Could not copy. Select the details and copy them manually.")}</p>
          ) : null}
        </SettingsFeedback>
      ) : null}
      <Text
        as="article"
        size="body"
        tone="inherit"
        leading="relaxed"
        className="policy-document"
        lang={turkish && activePolicy.id !== "software-license" ? "tr" : "en"}
        aria-label={turkish ? activePolicy.trTitle : activePolicy.title}
      >
        <AgentMarkdown text={body} />
      </Text>
    </div>
  );
}

/**
 * Legal documents as compact rows; each opens the reader in its own dialog. A Settings search hit
 * on a document lands on its row; the group answers for the policy language, which lives in the dialog.
 */
export function LegalDocuments() {
  const locale = useLocale();
  const [openId, setOpenId] = useState<string | null>(null);
  const turkish = locale === "tr";
  return (
    <>
      <Group id="policy-language" title={t("Legal")}>
        {POLICIES.map((policy) => {
          const title = turkish ? policy.trTitle : policy.title;
          return (
            <Row key={policy.id} id={policy.id} label={title}>
              <Button
                variant="ghost"
                startIcon={<BookOpen aria-hidden />}
                aria-label={`${t("Open")}: ${title}`}
                onClick={() => setOpenId(policy.id)}
              >
                {t("Open")}
              </Button>
            </Row>
          );
        })}
      </Group>
      {openId ? (
        <Modal title={t("Legal")} size="lg" height="tall" onClose={() => setOpenId(null)}>
          <PoliciesSettings key={openId} initialPolicyId={openId} />
        </Modal>
      ) : null}
    </>
  );
}
