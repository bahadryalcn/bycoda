import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { RefreshCw } from "../../../../../shared/ui/icons";
import { Group } from "../../../../../shared/ui/settings";
import { connectionsClient } from "../../../model/connectionsClient";
import { MailCalendarAccounts } from "./MailCalendarAccounts";
import { SmartHomeConnection } from "./SmartHomeConnection";
import { useHostResource } from "./useHostResource";
import { WebSearchState } from "./WebSearchState";

/**
 * What the assistant can reach outside this app: mail and calendars, the smart home and the web.
 * Every action applies at once on the Host the settings opened for, apart from the dialog's Save.
 * Each row depends on its own Host capability, so an older Host still offers the others.
 */
export function AssistantConnectionsSettings({
  environmentId,
  onOpenProviders,
}: {
  environmentId?: string;
  /** Web search answers through the provider sign-ins, which have their own settings. */
  onOpenProviders: () => void;
}) {
  const [client] = useState(() => connectionsClient(environmentId));
  const accounts = useHostResource(client.listAccounts);
  const smartHome = useHostResource(client.smartHomeStatus);
  const webSearch = useHostResource(client.webSearchStatus);
  return (
    <Group
      title={t("Connections")}
      action={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          iconOnly
          label={t("Refresh")}
          startIcon={<RefreshCw className="icon-sm" />}
          loading={accounts.loading || smartHome.loading || webSearch.loading}
          onClick={() => {
            accounts.reload();
            smartHome.reload();
            webSearch.reload();
          }}
        />
      }
    >
      <MailCalendarAccounts client={client} resource={accounts} />
      <SmartHomeConnection client={client} resource={smartHome} />
      <WebSearchState resource={webSearch} onOpenProviders={onOpenProviders} />
    </Group>
  );
}
