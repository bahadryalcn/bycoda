import { useEffect, useState } from "react";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Server } from "../../../shared/ui/icons";
import { loadServerMentionInventory } from "../model/serverMentions";

/**
 * A sent `@srv:<id>`. Saved servers have a readable name only in this computer's list, so an id
 * from another computer, or of a removed server, shows a general label instead.
 */
export function ServerMentionChip({ token }: { token: string }) {
  const t = useT();
  const id = token.slice(token.indexOf(":") + 1);
  const [found, setFound] = useState<{ id: string; name: string }>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Read the server's name from the desktop's saved list.
  useEffect(() => {
    let cancelled = false;
    loadServerMentionInventory()
      .then((servers) => {
        const server = servers.find((entry) => entry.id === id && entry.kind === "ssh");
        if (!cancelled && server) setFound({ id, name: server.name });
      })
      .catch((error: unknown) => console.warn("Could not read saved server names", error));
    return () => {
      cancelled = true;
    };
  }, [id]);
  return (
    <Badge
      size="xs"
      appearance="subtle"
      tone="accent"
      icon={<Server />}
      data-scoped-mention="server"
    >
      {found?.id === id ? found.name : t("Saved server")}
    </Badge>
  );
}
