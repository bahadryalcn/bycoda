import { UpdateImpact } from "../../features/connections/ui/UpdateImpact";
import { AgentMarkdown } from "../../features/sessions/ui/AgentMarkdown";
import { useT } from "../../shared/i18n";
import { Disclosure } from "../../shared/ui/Disclosure";
import { Divider } from "../../shared/ui/Divider";
import { Text } from "../../shared/ui/Text";

/** Formatted Markdown release notes shared by app-update prompts. */
export function UpdateReleaseNotes({ notes }: { notes: string }) {
  const t = useT();
  if (!notes) return null;
  return (
    <>
      <Divider decorative />
      <Disclosure
        summary={t("Release notes")}
        defaultOpen
        chevron="end"
        weight="medium"
        tone="primary"
        interactionTone="accent"
      >
        <Text as="div" size="body" tone="primary">
          <AgentMarkdown className="update-release-notes" text={notes} streaming={false} />
        </Text>
      </Disclosure>
    </>
  );
}

/** Confirmation body for direct app-update flows: active-session impact plus formatted notes. */
export function AppUpdateConfirmBody({ notes }: { notes: string }) {
  return (
    <>
      <UpdateImpact target="app" />
      <UpdateReleaseNotes notes={notes} />
    </>
  );
}
