import { type ReactNode, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../shared/i18n";

import {
  REMOTE_AUTO_RECONNECT_DEFAULT,
  loadRemoteAutoReconnect,
  saveRemoteAutoReconnect,
  subscribeRemoteAutoReconnect,
} from "../model/settings";

import { Group, Row, Toggle } from "../../../shared/ui/settings";
import { RemoteMediaRow } from "./RemoteMediaSettings";

export function RemoteReconnectGroup({ leading }: { leading?: ReactNode } = {}) {
  useLocale();
  const on = useSyncExternalStore(
    subscribeRemoteAutoReconnect,
    loadRemoteAutoReconnect,
    () => true,
  );
  return (
    <Group title={t("Connection")}>
      {leading}
      <Row
        id="remote-auto-reconnect"
        persistence={{ mode: "automatic" }}
        label={t("Automatically reconnect to machines")}
        info={t("You can still reconnect manually when this is off.")}
        modified={on !== REMOTE_AUTO_RECONNECT_DEFAULT}
        onReset={() => saveRemoteAutoReconnect(REMOTE_AUTO_RECONNECT_DEFAULT)}
      >
        <Toggle
          label={t("Automatically reconnect to machines")}
          on={on}
          onChange={saveRemoteAutoReconnect}
        />
      </Row>
      <RemoteMediaRow />
    </Group>
  );
}
