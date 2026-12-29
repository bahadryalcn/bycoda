import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { SOCIAL_PLATFORM_NAMES, SOCIAL_PLATFORMS, type SocialPlatform } from "../../model/social";
import { PlatformIcon } from "../common/PlatformIcon";

/** "Which account?": every platform and the email sender, one press each. */
export function ProviderGrid({ onChoose }: { onChoose(choice: SocialPlatform | "email"): void }) {
  return (
    <div className="social-provider-grid" role="group" aria-label={t("Which account?")}>
      {SOCIAL_PLATFORMS.map((platform) => (
        <Button
          key={platform}
          variant="outline"
          align="start"
          startIcon={<PlatformIcon platform={platform} />}
          onClick={() => onChoose(platform)}
        >
          {SOCIAL_PLATFORM_NAMES[platform]}
        </Button>
      ))}
      <Button
        variant="outline"
        align="start"
        startIcon={<PlatformIcon platform="email" />}
        onClick={() => onChoose("email")}
      >
        {t("Email sender")}
      </Button>
    </div>
  );
}
