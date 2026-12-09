import { useState } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Link2 } from "../../../shared/ui/icons";
import { NoticeCard } from "../../../shared/ui/NoticeCard";
import { ToastSlot } from "../../../shared/ui/ToastRegion";
import { useMcpConsentRequests } from "../hooks/useMcpConsentRequests";
import { openSettingsSection } from "../model/settingsLink";

/**
 * An external MCP client waits for the owner's approval on this computer's Host. Review opens
 * Settings > External MCP access, where the owner types the browser's match code; Dismiss hides
 * the notice until another client asks.
 */
export function McpConsentNotice() {
  const t = useT();
  const consents = useMcpConsentRequests();
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const shown = consents.filter((consent) => !hidden.includes(consent.id));
  if (!shown.length) return null;
  const names = [...new Set(shown.map((consent) => consent.clientName).filter(Boolean))];
  return (
    <ToastSlot order={-1}>
      <NoticeCard
        elevated
        kind="info"
        aria-label={t("An app asks to connect to bycoda")}
        className="w-[min(360px,calc(100vw-24px))]"
        icon={<Link2 className="icon-md" aria-hidden />}
        title={t("An app asks to connect to bycoda")}
        detail={names.length ? names.join(", ") : undefined}
        onDismiss={() => setHidden(consents.map((consent) => consent.id))}
        dismissLabel={t("Dismiss")}
        actions={
          <Button
            variant="primary"
            size="sm"
            onClick={() => openSettingsSection("mcp", "external-mcp-access")}
          >
            {t("Review")}
          </Button>
        }
      />
    </ToastSlot>
  );
}
