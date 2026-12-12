import { useMemo, useState } from "react";
import { useIsFetching } from "@tanstack/react-query";
import { t } from "../../../shared/i18n";
import { useLocalHostState } from "../../connections/public/localHostService";
import type { RemoteMachine } from "../../connections/public/protocol";
import {
  SettingsHostNotice,
  SettingsHostPicker,
  useSettingsHostScope,
} from "../../connections/public/settingsHosts";
import { decisionModelsClient, DecisionModelsSettings } from "../../decision-models";
import { settingDomId } from "../../../shared/ui/settings";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { SettingsGroupsSkeleton } from "./SettingsSkeleton";

/**
 * Settings > Decision models. Opens on this computer's Host and never binds to another machine
 * by itself: a remote Host is used only after the owner picks it, and a Host that is loading,
 * offline or removed is reported instead of replaced. The page renders its own framed groups,
 * so this wrapper is only the titled section, the Host picker and the search anchor.
 */
export function ProviderDecisionModels() {
  const localState = useLocalHostState();
  // The native inventory read can return no machine while the local Host starts.
  // Wait for the lifecycle probe before asking for the inventory.
  const starting =
    localState === undefined || localState === "starting" || localState === "updating";
  const [inventoryEnabled, setInventoryEnabled] = useState(!starting);
  if (!inventoryEnabled && !starting) setInventoryEnabled(true);
  return (
    <section
      id={settingDomId("decision-models")}
      data-setting-id="decision-models"
      tabIndex={-1}
      aria-label={t("Decision models")}
      className="settings-topics"
    >
      {inventoryEnabled ? <DecisionHostScope /> : <DecisionHostSkeleton />}
    </section>
  );
}

function DecisionHostScope() {
  const scope = useSettingsHostScope();
  // A different Settings page may have cached the empty inventory during startup.
  const refreshingInventory = useIsFetching({ queryKey: ["settings", "hosts"], exact: true }) > 0;
  const host = scope.selected;
  return (
    <>
      {scope.options.length > 1 || scope.missing ? <SettingsHostPicker scope={scope} /> : null}
      {host ? (
        <HostDecisionModels key={host.id} host={host} remote={scope.entry?.isLocal !== true} />
      ) : scope.loading ||
        scope.checking ||
        (scope.entry?.isLocal && !scope.entry.machine && refreshingInventory) ? (
        <DecisionHostSkeleton />
      ) : (
        <SettingsHostNotice scope={scope} />
      )}
    </>
  );
}

function DecisionHostSkeleton() {
  // Connected models, Found on this computer and Task routing.
  return <Skeleton placeholder={<SettingsGroupsSkeleton rows={5} groups={3} />} />;
}

/** The Host's identity owns the client and every open dialog, scan and draft below it. */
function HostDecisionModels({ host, remote }: { host: RemoteMachine; remote: boolean }) {
  const client = useMemo(() => decisionModelsClient(host.id), [host.id]);
  return (
    <DecisionModelsSettings client={client} hostId={host.id} hostName={host.name} remote={remote} />
  );
}
