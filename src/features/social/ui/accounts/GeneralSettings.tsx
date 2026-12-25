import { t } from "../../../../shared/i18n";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import type { HostProject } from "../../../connections/public/protocol";
import { DEFAULT_SOCIAL_POLICIES } from "../../model/socialPolicy";
import type { SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { SocialPublishingSection } from "../shell/screens";
import { ActivityHistory } from "./ActivityHistory";
import { AiModelSettings } from "./AiModelSettings";
import { CharacterLimits } from "./CharacterLimits";
import { InboxSettings } from "./InboxSettings";
import { PublishingSettings } from "./publishing/PublishingSettings";
import { SendingSettings } from "./SendingSettings";
import "./accounts.css";

export type GeneralSettingsProps = {
  client: SocialClient;
  snapshot: SocialSnapshot;
  hostOnline: boolean;
  projects: HostProject[];
  projectId?: string;
  /** A navigation target inside the publishing lists. */
  reveal?: { section: SocialPublishingSection };
  onChanged(): void;
};

/** Settings that apply to every account, then the activity log of what was sent and what AI did. */
export function GeneralSettings({
  client,
  snapshot,
  hostOnline,
  projects,
  projectId,
  reveal,
  onChanged,
}: GeneralSettingsProps) {
  const policies = snapshot.policies ?? DEFAULT_SOCIAL_POLICIES;
  return (
    <section className="social-settings-grid" aria-label={t("Settings")}>
      <SendingSettings
        client={client}
        snapshot={snapshot}
        hostOnline={hostOnline}
        onChanged={onChanged}
      />
      <InboxSettings client={client} enabled={snapshot.pollingEnabled} onChanged={onChanged} />
      <AiModelSettings client={client} policies={policies} onChanged={onChanged} />
      <PublishingSettings
        client={client}
        accounts={snapshot.accounts}
        projects={projects}
        projectId={projectId}
        disabledReason={
          hostOnline ? undefined : t("Connect to this computer to change these settings.")
        }
        reveal={reveal}
      />
      <Disclosure summary={t("Character limits")} variant="row">
        <CharacterLimits client={client} policies={policies} onChanged={onChanged} />
      </Disclosure>
      <Disclosure summary={t("Activity history")} variant="row">
        <ActivityHistory client={client} accounts={snapshot.accounts} projectId={projectId} />
      </Disclosure>
    </section>
  );
}
