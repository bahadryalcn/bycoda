import { useEffect, useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Disclosure } from "../../../../../shared/ui/Disclosure";
import { RevealedSetting, settingDomId } from "../../../../../shared/ui/settings";
import { socialQueryScope } from "../../../model/socialQuery";
import type { SocialPublishingSection } from "../../shell/screens";
import { AccountSets, type KitSettingsProps } from "./AccountSets";
import { Feeds } from "./Feeds";
import { MediaLibrary } from "./MediaLibrary";
import { Signatures } from "./Signatures";

const sectionId = (section: SocialPublishingSection) => `social.publishing.${section}`;

/**
 * What the post editor offers besides the post itself: account sets, signatures, feeds and the
 * media library. `reveal` is a navigation target; each new object scrolls to its section once.
 */
export function PublishingSettings({
  reveal,
  ...props
}: KitSettingsProps & { reveal?: { section: SocialPublishingSection } }) {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [seen, setSeen] = useState<typeof reveal>();
  if (reveal !== seen) {
    setSeen(reveal);
    if (reveal?.section === "library") setLibraryOpen(true);
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Scrolls to the section a navigation target names, once per target.
  useEffect(() => {
    if (reveal)
      document
        .getElementById(settingDomId(sectionId(reveal.section)))
        ?.scrollIntoView?.({ block: "start" });
  }, [reveal]);
  // Open dialogs belong to this Host's records and must not outlive it.
  const host = socialQueryScope(props.client).join(":");
  return (
    <RevealedSetting.Provider value={reveal ? sectionId(reveal.section) : null}>
      <AccountSets key={`sets:${host}`} id={sectionId("sets")} {...props} />
      <Signatures key={`signatures:${host}`} id={sectionId("signatures")} {...props} />
      <Feeds key={`feeds:${host}`} id={sectionId("feeds")} {...props} />
      <Disclosure
        id={settingDomId(sectionId("library"))}
        summary={t("Media library")}
        variant="row"
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
      >
        {/* Reading the pictures starts with the first look at them. */}
        {libraryOpen ? (
          <MediaLibrary
            key={`library:${host}`}
            client={props.client}
            projectId={props.projectId}
            disabledReason={props.disabledReason}
          />
        ) : null}
      </Disclosure>
    </RevealedSetting.Provider>
  );
}
