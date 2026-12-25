import { useSyncExternalStore } from "react";
import { t, useLocale } from "../../../shared/i18n";

import {
  REMOTE_AUTO_RECONNECT_DEFAULT,
  loadRemoteAutoReconnect,
  saveRemoteAutoReconnect,
  subscribeRemoteAutoReconnect,
} from "../model/settings";

import { Row, Toggle } from "../../../shared/ui/settings";

export function RemoteReconnectRow() {
  useLocale();
  const on = useSyncExternalStore(
    subscribeRemoteAutoReconnect,
    loadRemoteAutoReconnect,
    () => true,
  );
  return (
    <Row
      id="remote-auto-reconnect"
      label={t("Reconnect automatically")}
      info={t(
        "When a computer stops answering, bycoda keeps trying until it is back. When this is off, choose Try now on the computer.",
      )}
      modified={on !== REMOTE_AUTO_RECONNECT_DEFAULT}
      onReset={() => saveRemoteAutoReconnect(REMOTE_AUTO_RECONNECT_DEFAULT)}
    >
      <Toggle label={t("Reconnect automatically")} on={on} onChange={saveRemoteAutoReconnect} />
    </Row>
  );
}
