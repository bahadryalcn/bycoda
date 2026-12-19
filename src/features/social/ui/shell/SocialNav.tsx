import { t } from "../../../../shared/i18n";
import { TabStrip } from "../../../../shared/ui/Tabs";
import {
  CircleDot,
  Inbox,
  Link,
  MessageMultiple,
  Share,
  Sparkles,
  UsageIcon,
  Zap,
  type IconComponent,
} from "../../../../shared/ui/icons";
import { SOCIAL_SCREEN_IDS, type SocialScreenId } from "./screens";

export const SCREEN_ICONS: Record<SocialScreenId, IconComponent> = {
  command: Zap,
  content: Share,
  inbox: Inbox,
  analytics: UsageIcon,
  audience: MessageMultiple,
  studio: Sparkles,
  live: CircleDot,
  accounts: Link,
};

export function screenLabel(screen: SocialScreenId): string {
  switch (screen) {
    case "command":
      return t("Command");
    case "content":
      return t("Content");
    case "inbox":
      return t("Inbox");
    case "analytics":
      return t("Analytics");
    case "audience":
      return t("Audience");
    case "studio":
      return t("Google AI");
    case "live":
      return t("Live streaming");
    case "accounts":
      return t("Accounts & Settings");
  }
}

export type SocialNavBadges = Partial<
  Record<SocialScreenId, { count?: number; countLabel?: string }>
>;

/**
 * The section switcher: one horizontal strip of icon and short label. A hairline under the strip
 * marks it as navigation; it scrolls sideways instead of spreading the tabs across the width.
 */
export function SocialNav({
  active,
  onSelect,
  badges,
}: {
  active: SocialScreenId;
  onSelect: (screen: SocialScreenId) => void;
  badges?: SocialNavBadges;
}) {
  return (
    <nav className="social-shell-nav">
      <TabStrip
        label={t("Social sections")}
        scroll="auto"
        className="min-w-0 flex-auto"
        value={active}
        onValueChange={onSelect}
        items={SOCIAL_SCREEN_IDS.map((screen) => {
          const Icon = SCREEN_ICONS[screen];
          const badge = badges?.[screen];
          const count = badge?.count && badge.count > 0 ? badge.count : undefined;
          return {
            value: screen,
            label: screenLabel(screen),
            icon: <Icon className="icon-sm" aria-hidden />,
            count,
            countLabel: count !== undefined ? badge?.countLabel : undefined,
          };
        })}
      />
    </nav>
  );
}
