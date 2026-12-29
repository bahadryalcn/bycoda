import { t } from "../../../../shared/i18n";
import { TabStrip } from "../../../../shared/ui/Tabs";
import {
  CalendarDays,
  Home,
  Inbox,
  Link,
  MessageMultiple,
  Zap,
  type IconComponent,
} from "../../../../shared/ui/icons";
import { SOCIAL_SCREEN_IDS, type SocialScreenId } from "./screens";

export const SCREEN_ICONS: Record<SocialScreenId, IconComponent> = {
  overview: Home,
  posts: CalendarDays,
  inbox: Inbox,
  people: MessageMultiple,
  rules: Zap,
  accounts: Link,
};

export function screenLabel(screen: SocialScreenId): string {
  switch (screen) {
    case "overview":
      return t("Overview");
    case "posts":
      return t("Posts");
    case "inbox":
      return t("Inbox");
    case "people":
      return t("People");
    case "rules":
      return t("Rules");
    case "accounts":
      return t("Accounts");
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
  compact = false,
}: {
  active: SocialScreenId;
  onSelect: (screen: SocialScreenId) => void;
  badges?: SocialNavBadges;
  /** Labels only: they carry the meaning, and the row's other controls need the space. */
  compact?: boolean;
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
            icon: compact ? undefined : <Icon className="icon-sm" aria-hidden />,
            count,
            countLabel: count !== undefined ? badge?.countLabel : undefined,
          };
        })}
      />
    </nav>
  );
}
