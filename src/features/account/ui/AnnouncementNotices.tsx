import type { Announcement } from "@bycoda/account-contracts";
import { openExternal } from "../../../platform/tauri/openExternal";
import { t, useLocale } from "../../../shared/i18n";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { Badge } from "../../../shared/ui/Badge";
import { BrandMark } from "../../../shared/ui/BrandMark";
import { Toast, type ToastTone } from "../../../shared/ui/ToastRegion";
import { useAnnouncementFeed, useAnnouncementPolling } from "../hooks/useAnnouncements";
import {
  announcementFeed,
  markAnnouncementRead,
  unseenAnnouncements,
} from "../model/announcementFeed";
import { accountNotificationsPort } from "../model/notificationsPort";

const MAX_SHOWN = 3;

const DURATION_MS: Record<Announcement["severity"], number> = {
  info: 10_000,
  warning: 12_000,
  critical: 15_000,
};

/** One read state: dismissing the notice also reads its server feed copy (the OS banner's). */
function dismissAnnouncement(id: string) {
  announcementFeed.dismiss(id);
  markAnnouncementRead(id, accountNotificationsPort()).catch(() => undefined); // -- best effort; the banner copy stays unread.
}
const TONE: Record<Announcement["severity"], ToastTone> = {
  info: "info",
  warning: "warning",
  critical: "danger",
};

function severityLabel(severity: Announcement["severity"]): string {
  switch (severity) {
    case "warning":
      return t("Warning");
    case "critical":
      return t("Critical");
    default:
      return t("Announcement");
  }
}

function normalizeCopy(text: string): string {
  return text
    .trim()
    .replace(/[\s.…:!]+$/u, "")
    .toLocaleLowerCase();
}

/**
 * Non-blocking notices for announcements the signed-in user has not dismissed. Mounted once
 * with the workspace notices: it also keeps the feed fresh. Guests get nothing.
 */
export function AnnouncementNotices() {
  useLocale();
  useAnnouncementPolling();
  const snapshot = useAnnouncementFeed();
  return unseenAnnouncements(snapshot)
    .slice(0, MAX_SHOWN)
    .map((item) => {
      const tone = TONE[item.severity];
      const title = item.title.trim();
      const rawBody = item.body.trim();
      const body = rawBody && normalizeCopy(rawBody) !== normalizeCopy(title) ? rawBody : undefined;
      return (
        <Toast
          key={item.id}
          tone={tone}
          icon={
            <Badge shape="icon" tone={tone}>
              <BrandMark variant="smallMark" className="icon-sm" />
            </Badge>
          }
          source={
            <>
              <span>{PRODUCT_IDENTITY.displayName}</span>
              <Badge size="xs" tone={tone}>
                {severityLabel(item.severity)}
              </Badge>
            </>
          }
          title={title}
          message={body}
          historyMessage={rawBody || title}
          durationMs={DURATION_MS[item.severity]}
          width="lg"
          actionsPlacement="footer"
          actions={
            item.url
              ? [
                  {
                    label: t("Read more"),
                    onClick: () => {
                      openExternal(item.url!).catch(() => undefined); // -- an unopenable link leaves the notice in place.
                    },
                  },
                ]
              : undefined
          }
          onDismiss={() => dismissAnnouncement(item.id)}
        />
      );
    });
}
