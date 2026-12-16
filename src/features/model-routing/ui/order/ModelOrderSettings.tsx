import { useState, useSyncExternalStore } from "react";
import { useT } from "../../../../shared/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { HOST_MODEL_ROUTING } from "../../../../shared/model/host-contracts/model-routing";
import { Divider } from "../../../../shared/ui/Divider";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { SettingsFeedback, SettingsSaveBar } from "../../../../shared/ui/settings";
import { Tab, TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { TabDirtyDot } from "../../../../shared/ui/TabLabel";
import {
  providerAccountsStorageRevision,
  subscribeProviderAccounts,
} from "../../../providers/public/providerAccounts";
import { loadUsageLimitFailover } from "../../../settings/public/settings";
import { setupCandidates, type SetupDefaultsPlan } from "../../model/smartSetup";
import { useModelRoutingStatus } from "../../model/modelRoutingClient";
import { hostProvidersFrom } from "../../model/hostProviders";
import {
  groupEntriesByKind,
  unavailableOrderEntryId,
  type OrderDraft,
} from "../../model/modelRoutingDraft";
import { ModelRolesGroups } from "../roles/ModelRolesGroups";
import { ModelOrderLimitsTab } from "./ModelOrderLimitsTab";
import { ModelOrderList, type FocusRequest, type OrderView } from "./ModelOrderList";
import {
  SmartSetupAction,
  SmartSetupStatusMessage,
  type SmartSetupStatus,
} from "./SmartSetupAction";
import { ModelOrderPools } from "./ModelOrderPools";
import { orderChanges } from "./orderChanges";
import { kindOf } from "./orderGrouping";
import { changedTabs, type OrderTab } from "./orderTabs";
import { useOrderDraft, useOrderSettings } from "./useOrderDraft";
import { useRetainedTransaction } from "../../model/retainedTransaction";
import { useModelSource } from "../../../sessions/public/modelSource";
import type {
  ModelRoutingEntry,
  ModelRoutingTarget,
} from "../../../../shared/model/host-contracts/model-routing";

export type ModelOrderSettingsProps = {
  /** The Host whose routing is edited. */
  machineId: string | undefined;
  /** Whether that Host advertises `models.routing.v1`. */
  supported: boolean;
  /** Applies AI-suggested conversation defaults to this computer's Defaults draft. */
  onApplyDefaults?: (defaults: SetupDefaultsPlan) => void;
};

/**
 * Settings > Models > Background work: jobs, the model order, groups and limits in
 * tabs over one draft with one Save, bound to one capable Host.
 */
export function ModelOrderSettings({
  machineId,
  supported,
  onApplyDefaults,
}: ModelOrderSettingsProps) {
  const t = useT();
  if (!supported || !machineId)
    return (
      <SettingsFeedback state="error">
        {t("Automatic models are not available on this Host.")}
      </SettingsFeedback>
    );
  return (
    <OrderSettingsLoader key={machineId} machineId={machineId} onApplyDefaults={onApplyDefaults} />
  );
}

function OrderSettingsLoader({
  machineId,
  onApplyDefaults,
}: {
  machineId: string;
  onApplyDefaults?: (defaults: SetupDefaultsPlan) => void;
}) {
  const t = useT();
  const client = useQueryClient();
  const settings = useOrderSettings(machineId);
  if (settings.routing.loading)
    return <SettingsFeedback state="loading">{t("Loading…")}</SettingsFeedback>;
  if (!settings.routing.state)
    return (
      <SettingsFeedback
        state="error"
        action={{
          label: t("Retry"),
          onClick: async () => {
            await client.refetchQueries({ queryKey: [HOST_MODEL_ROUTING, machineId], exact: true });
          },
        }}
      >
        {t("Models could not be read.")}
      </SettingsFeedback>
    );
  return (
    <OrderSettingsForm
      machineId={machineId}
      settings={settings}
      initial={{ routing: settings.routing.state, limits: settings.limits.data?.state }}
      onApplyDefaults={onApplyDefaults}
    />
  );
}

const accountsSnapshot = providerAccountsStorageRevision;

function OrderSettingsForm({
  machineId,
  settings,
  initial,
  onApplyDefaults,
}: {
  machineId: string;
  settings: ReturnType<typeof useOrderSettings>;
  initial: Parameters<typeof useOrderDraft>[1];
  onApplyDefaults?: (defaults: SetupDefaultsPlan) => void;
}) {
  const t = useT();
  // Account kinds decide which list an entry sits in.
  useSyncExternalStore(subscribeProviderAccounts, accountsSnapshot, accountsSnapshot);
  const editor = useOrderDraft(settings, initial, machineId);
  const source = useModelSource();
  const status = useModelRoutingStatus(machineId, true);
  // The tab and list view survive leaving Settings; a first visit with no models starts at the list.
  const [tab, setTab] = useRetainedTransaction<OrderTab>(
    `order:${machineId}:tab`,
    initial.routing.entries.length ? "jobs" : "models",
  );
  const [view, setView] = useRetainedTransaction<OrderView>(`order:${machineId}:view`, "priority");
  const [focusRequest, setFocusRequest] = useState<FocusRequest>();
  const [setupRevision, setSetupRevision] = useState(0);
  const [setupPlanner, setSetupPlanner] = useState<ModelRoutingTarget>();
  const [setupStatus, setSetupStatus] = useState<SmartSetupStatus>();
  const { draft } = editor;
  const kindFor = (entry: ModelRoutingEntry) => kindOf(entry, source);
  const change = (next: OrderDraft) => editor.change(groupEntriesByKind(next, kindFor));
  const edit = (operation: (current: OrderDraft) => OrderDraft) =>
    editor.edit((current) => groupEntriesByKind(operation(current), kindFor));
  // The edited Host's remote choices feed setup and the list's Add model.
  const addChoices = setupCandidates(source, settings.catalog.data);
  const savedRouting = settings.routing.state ?? initial.routing;
  const listed = editor.dirty ? orderChanges(editor.base, draft, change) : [];
  // Anything the list does not name still counts, so Save never hides behind a clean count.
  const changes =
    editor.dirty && !listed.length ? [{ id: "other", label: t("Other changes") }] : listed;
  const dirtyTabs = changedTabs(changes);
  const message = editor.validation || editor.error;
  const invalidId = editor.invalidEntryId ?? unavailableOrderEntryId(editor.validation);
  const invalid =
    invalidId && draft.routing.entries.some((entry) => entry.id === invalidId)
      ? { id: invalidId, message }
      : undefined;
  const show = invalid
    ? {
        label: t("Show"),
        onClick: () => {
          setTab("models");
          setFocusRequest((current) => ({ id: invalid.id, n: (current?.n ?? 0) + 1 }));
        },
      }
    : undefined;
  const tabs: { id: OrderTab; label: string }[] = [
    { id: "jobs", label: t("Jobs") },
    { id: "models", label: t("Models & order") },
    { id: "groups", label: t("Groups") },
    { id: "limits", label: t("Limits") },
  ];
  return (
    <div className="flex flex-col gap-4">
      <Tabs value={tab} onValueChange={setTab} panels="shared">
        {/* Subtabs lead the view; draft-wide setup sits quietly on the trailing edge and wraps cleanly on narrow widths. */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <TabList label={t("Automatic models")} scroll="wrap">
              {tabs.map((item) => (
                <Tab key={item.id} value={item.id}>
                  {item.label}
                  {dirtyTabs.has(item.id) ? <TabDirtyDot /> : null}
                </Tab>
              ))}
            </TabList>
            <FieldGroup variant="bare" disabled={editor.pending} inert={editor.pending}>
              <SmartSetupAction
                key={setupRevision}
                variant={draft.routing.entries.length ? "outline" : "primary"}
                onEdit={edit}
                onApplyDefaults={onApplyDefaults}
                catalogChoices={addChoices}
                choice={setupPlanner}
                onChoice={setSetupPlanner}
                onStatusChange={setSetupStatus}
              />
            </FieldGroup>
          </div>
          <SmartSetupStatusMessage status={setupStatus} />
          <Divider decorative />
        </div>
        <TabPanel
          className={
            tab === "jobs" ? "max-h-[clamp(18rem,65dvh,46rem)] overflow-y-auto" : undefined
          }
        >
          <FieldGroup variant="bare" disabled={editor.pending} inert={editor.pending}>
            {tab === "jobs" ? (
              <ModelRolesGroups
                machineId={machineId}
                draft={draft}
                savedVersion={savedRouting.version}
                saved={editor.base.routing}
                disabled={editor.pending}
                onChange={change}
              />
            ) : null}
            {tab === "models" ? (
              <ModelOrderList
                draft={draft}
                dirty={editor.dirty}
                change={change}
                edit={edit}
                status={status}
                chatFallback={loadUsageLimitFailover() === "order"}
                view={view}
                onView={setView}
                invalid={invalid}
                focusRequest={focusRequest}
                addChoices={addChoices}
              />
            ) : null}
            {tab === "groups" ? (
              <ModelOrderPools draft={draft} onChange={change} onEdit={edit} />
            ) : null}
            {tab === "limits" && settings.limits.data ? (
              <ModelOrderLimitsTab
                machineId={machineId}
                machine={settings.limits.data.machine}
                draft={draft}
                usage={{ ...settings.limits.data.state, stale: settings.limits.isError }}
                hostProviders={hostProvidersFrom(settings.catalog)}
                onChange={change}
                onFieldInvalid={editor.fieldInvalid}
              />
            ) : null}
            {tab === "limits" && !settings.limits.data ? (
              <SettingsFeedback
                state={settings.limits.isPending ? "loading" : "error"}
                action={
                  settings.limits.isPending
                    ? undefined
                    : {
                        label: t("Retry"),
                        onClick: async () => {
                          await settings.limits.refetch();
                        },
                      }
                }
              >
                {settings.limits.isPending ? t("Loading…") : t("Work limits could not be read.")}
              </SettingsFeedback>
            ) : null}
          </FieldGroup>
        </TabPanel>
      </Tabs>
      <SettingsSaveBar
        id={`background-work:${machineId}`}
        title={t("Automatic models")}
        changes={changes}
        pending={editor.pending}
        saved={editor.saved}
        canSave={!editor.validation && !editor.conflict}
        saveLabel={t("Save changes")}
        discardLabel={editor.conflict ? t("Reload") : undefined}
        discardEnabled={editor.dirty || editor.conflict}
        onDiscard={() => {
          setSetupRevision((current) => current + 1);
          setSetupStatus(undefined);
          if (editor.conflict) void editor.reload();
          else editor.revert();
        }}
        onSave={() => {
          setSetupRevision((current) => current + 1);
          setSetupStatus(undefined);
          return editor.save();
        }}
      >
        {editor.validation ? <InlineError action={show}>{editor.validation}</InlineError> : null}
        {/* oxlint-disable-next-line bycoda/no-raw-error-text -- edit refusals are the draft's own written validation messages, shown like `validation` above (#1488). */}
        {editor.editError ? <InlineError action={show}>{editor.editError}</InlineError> : null}
        {editor.error ? (
          <InlineError action={show} details={editor.error}>
            {editor.error.startsWith("Models saved; work limits were not saved.")
              ? t("Models saved; work limits were not saved.")
              : t("Could not save or reload model settings.")}
          </InlineError>
        ) : null}
        {editor.conflict ? (
          <InlineMessage tone="warning">
            {t(
              "These settings changed elsewhere. Your draft is kept. Use Reload to discard it and load the latest settings.",
            )}
          </InlineMessage>
        ) : null}
      </SettingsSaveBar>
    </div>
  );
}
