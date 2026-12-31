import "./decisionModels.css";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { DecisionTarget } from "./DecisionTarget";
import { matchingTest, testedSources, type SourceTestSnapshot } from "../model/routingEditor";
import { Text } from "../../../shared/ui/Text";
import { useId, useRef, useState } from "react";
import { formatNumber, t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { forEachConcurrent } from "../../../shared/lib/concurrent";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { RefreshCw } from "../../../shared/ui/icons";
import { Spinner } from "../../../shared/ui/Spinner";
import { Switch } from "../../../shared/ui/Switch";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { Tab, TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import { Group, Row } from "../../../shared/ui/settings";
import { useDecisionModels } from "../hooks/useDecisionModels";
import type { DecisionModelsClient } from "../model/decisionModelsClient";
import type { DecisionSource, DiscoveryCandidate } from "../model/decisionTypes";
import { candidateSourceInput, errorDetail, sourceTestFailureText } from "../model/decisionView";
import { AddMenu, type AddPath } from "./AddMenu";
import { ApiProviderDialog } from "./ApiProviderDialog";
import { CustomEndpointDialog, type CustomPrefill } from "./CustomEndpointDialog";
import { EditSourceDialog } from "./EditSourceDialog";
import { ErrorNotice } from "./ErrorNotice";
import { FoundList } from "./FoundList";
import { FolderModelDialog } from "./FolderModelDialog";
import { LocalInstallWizard } from "./LocalInstallWizard";
import { ManualPathDialog, type ManualPrefill } from "./ManualPathDialog";
import { RoutingTable } from "./RoutingTable";
import { ScanSettings } from "./ScanSettings";
import { SourcesList } from "./SourcesList";
const TEST_ALL_CONCURRENCY = 2;

type BatchTestFailure = { name: string; detail?: string };

type Dialog =
  | { kind: "folder"; modelPath?: string }
  | { kind: "manual"; prefill?: ManualPrefill }
  | { kind: "custom"; prefill?: CustomPrefill }
  | { kind: "api"; preselectId?: string }
  | { kind: "local" }
  | { kind: "edit"; source: DecisionSource }
  | null;
/**
 * The "Decision models" settings page: connected sources, what the scan found, and task routing
 * with its personal-data switch. Each add path opens its own dialog; nothing is connected without an explicit action.
 */
export function DecisionModelsSettings({
  client,
  hostId,
  hostName,
  remote = false,
}: {
  client: DecisionModelsClient;
  hostId?: string;
  hostName?: string;
  remote?: boolean;
}) {
  const model = useDecisionModels(client);
  const privacyControlId = useId();
  const [tab, setTab] = useState("models");
  const [testResults, setTestResults] = useState<Record<string, SourceTestSnapshot>>({});
  const [testingAll, setTestingAll] = useState(false);
  const [batchTest, setBatchTest] = useState<{
    total: number;
    failed: BatchTestFailure[];
  } | null>(null);
  const [removing, setRemoving] = useState<Record<string, "source" | "local">>({});
  const testGeneration = useRef<Record<string, number>>({});
  const clearTest = (id: string) => {
    testGeneration.current[id] = (testGeneration.current[id] ?? 0) + 1;
    setTestResults((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  };
  const actions = {
    ...model.actions,
    localAction: async (...args: Parameters<typeof model.actions.localAction>) => {
      clearTest(args[1]);
      return model.actions.localAction(...args);
    },
    updateSource: async (...args: Parameters<typeof model.actions.updateSource>) => {
      clearTest(args[0]);
      return model.actions.updateSource(...args);
    },
    testSource: async (id: string) => {
      const source = model.sources?.find((item) => item.id === id);
      clearTest(id);
      const generation = testGeneration.current[id];
      const result = await model.actions.testSource(id);
      if (source && testGeneration.current[id] === generation)
        setTestResults((current) => ({ ...current, [id]: { source, result } }));
      return result;
    },
  };
  const sources = testedSources(model.sources, testResults);
  const visibleTests = Object.fromEntries(
    (model.sources ?? []).flatMap((source) => {
      const result = matchingTest(source, testResults[source.id]);
      return result ? [[source.id, result]] : [];
    }),
  );
  const [dialog, setDialog] = useState<Dialog>(null);
  const [topError, setTopError] = useState<unknown>(null);
  const [privacyError, setPrivacyError] = useState<unknown>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const busy = model.isPending("add") || model.isPending("routing");
  const savingPrivacy = model.isPending("routing-local-only");
  const pick = (path: AddPath) => {
    setTopError(null);
    if (path === "folder") setDialog({ kind: "folder" });
    else if (path === "manual") setDialog({ kind: "manual" });
    else if (path === "local") setDialog({ kind: "local" });
    else if (path === "api") setDialog({ kind: "api" });
    else setDialog({ kind: "custom" });
  };
  const addCandidate = (candidate: DiscoveryCandidate) => {
    const input = candidateSourceInput(candidate);
    if (input) {
      setTopError(null);
      setDialog({ kind: "folder", modelPath: input.local?.modelPath });
      return;
    }
    if (candidate.kind === "api_key") setDialog({ kind: "api", preselectId: candidate.id });
    else if (candidate.kind === "local_service") {
      setDialog({ kind: "custom", prefill: { name: candidate.label, endpoint: candidate.detail } });
    } else {
      setDialog({
        kind: "manual",
        prefill: { name: candidate.label, runtimePath: candidate.detail },
      });
    }
  };
  const remove = async (source: DecisionSource, mode: "source" | "local") => {
    const confirmed = await confirm({
      title: mode === "local" ? t("Uninstall this local model?") : t("Remove this source?"),
      message:
        mode === "local"
          ? remote
            ? t(
                "The local model files are removed from Host {p1}. You can install it again later.",
                { p1: hostName ?? "" },
              )
            : t(
                "The local model files are removed from this computer. You can install it again later.",
              )
          : t("{p1} is removed from the app, with its saved key.", { p1: source.name }),
      confirmLabel: mode === "local" ? t("Uninstall") : t("Remove"),
      danger: true,
    });
    if (!confirmed) return;
    setTopError(null);
    setRemoving((current) => ({ ...current, [source.id]: mode }));
    try {
      if (mode === "local") await actions.localAction("uninstall", source.id);
      else await actions.removeSource(source.id);
    } catch (error: unknown) {
      setTopError(error);
    } finally {
      setRemoving((current) => {
        const next = { ...current };
        delete next[source.id];
        return next;
      });
    }
  };
  const runTestAll = async () => {
    const list = sources ?? [];
    const failed: BatchTestFailure[] = [];
    setTestingAll(true);
    setBatchTest(null);
    try {
      await forEachConcurrent(list, TEST_ALL_CONCURRENCY, async (source) => {
        try {
          const result = await actions.testSource(source.id);
          if (!result.ok)
            failed.push({
              name: source.name,
              detail: sourceTestFailureText(source.kind, result.error),
            });
        } catch (error: unknown) {
          failed.push({ name: source.name, detail: errorDetail(error) });
        }
      });
      if (failed.length > 0) setBatchTest({ total: list.length, failed });
    } finally {
      setTestingAll(false);
    }
  };
  const changePersonalData = (value: boolean) => {
    setPrivacyError(null);
    actions.changeLocalOnly(value).catch((error: unknown) => setPrivacyError(error));
  };
  const closeDialog = () => setDialog(null);
  const privacyLabel = remote
    ? t("Send personal data only to models on Host {p1}", { p1: hostName ?? "" })
    : t("Send personal data only to models on this computer");
  const scanAction = model.scanning ? (
    <Button
      variant="ghost"
      size="sm"
      loading={model.isPending("scan-cancel")}
      onClick={() => void actions.cancelScan().catch(() => undefined)}
    >
      {t("Stop scan")}
    </Button>
  ) : (
    <Button
      variant="ghost"
      size="sm"
      startIcon={<RefreshCw aria-hidden="true" />}
      onClick={() => void actions.scan().catch(() => undefined)}
    >
      {t("Scan again")}
    </Button>
  );
  return (
    <DecisionTarget.Provider value={remote ? hostName : undefined}>
      <div className="decision-models-page">
        {topError !== null ? <ErrorNotice error={topError} /> : null}
        {batchTest !== null ? (
          <InlineError
            details={batchTest.failed
              .map((item) => (item.detail ? `${item.name}: ${item.detail}` : item.name))
              .join("\n")}
          >
            {t("{p0} of {p1} connection tests failed", {
              p0: formatNumber(batchTest.failed.length),
              p1: formatNumber(batchTest.total),
            })}
          </InlineError>
        ) : null}
        <Tabs value={tab} onValueChange={setTab}>
          <TabList label={t("Decision support")} scroll="wrap">
            <Tab value="models">{t("Models")}</Tab>
            <Tab
              value="routing"
              accessory={
                model.routingError !== null ? (
                  <StatusDot tone="warning" label={t("Could not load the routing.")} />
                ) : undefined
              }
            >
              {t("Task routing")}
            </Tab>
          </TabList>
          <TabPanel value="models" keepMounted className="pt-3">
            <div className="settings-topics">
              <Group
                title={t("Connected models")}
                action={
                  <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                    {(sources?.length ?? 0) > 1 ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={testingAll}
                        disabled={
                          testingAll ||
                          sources?.some((source) => model.isPending(`test:${source.id}`))
                        }
                        disabledReason={t("Wait for the current test to finish.")}
                        onClick={() =>
                          void runTestAll().catch((error: unknown) => setTopError(error))
                        }
                      >
                        {t("Test all")}
                      </Button>
                    ) : null}
                    <AddMenu onPick={pick} />
                  </div>
                }
              >
                <SourcesList
                  sources={model.sources}
                  testResults={visibleTests}
                  removing={removing}
                  sourcesError={model.sourcesError}
                  onRetry={() => void actions.reloadSources().catch(() => undefined)}
                  actions={actions}
                  isPending={model.isPending}
                  onEdit={(source) => setDialog({ kind: "edit", source })}
                  onRemove={(source, mode) =>
                    void remove(source, mode).catch((error: unknown) => setTopError(error))
                  }
                />
              </Group>
              <Group
                title={remote ? t("Found on the Host") : t("Found on this computer")}
                description={t(
                  "Local services and model folders. Nothing connects until you add it.",
                )}
                action={
                  <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                    <ScanSettings
                      hostId={hostId}
                      client={client}
                      onScan={actions.scan}
                      scanning={model.scanning}
                    />
                    {scanAction}
                  </div>
                }
              >
                <FoundList
                  found={model.found}
                  sources={sources ?? []}
                  scanning={model.scanning}
                  scanError={model.scanError}
                  incomplete={model.scanIncomplete}
                  busy={busy}
                  onAdd={addCandidate}
                />
              </Group>
            </div>
          </TabPanel>
          <TabPanel value="routing" keepMounted className="pt-3">
            <Group title={null}>
              <Row
                label={privacyLabel}
                controlId={model.routingLoaded ? privacyControlId : undefined}
                description={t(
                  "When on, these decisions are skipped if no local model is connected.",
                )}
                descriptionVisible
                info={t(
                  "Applies to contact interest scores, message sentiment and choosing who runs a board task.",
                )}
                feedback={privacyError !== null ? <ErrorNotice error={privacyError} /> : undefined}
              >
                {model.routingLoaded ? (
                  <div className="flex items-center gap-2">
                    <span className="grid size-4 place-items-center">
                      {savingPrivacy ? <Spinner size="xs" tone="muted" /> : null}
                    </span>
                    <Switch
                      id={privacyControlId}
                      aria-label={privacyLabel}
                      checked={model.localOnly}
                      disabled={model.isPending("routing-read")}
                      busy={savingPrivacy}
                      onCheckedChange={changePersonalData}
                    />
                  </div>
                ) : model.routingError !== null ? (
                  <Text>{t("Unavailable")}</Text>
                ) : (
                  <Skeleton inline width="var(--ui-control-height-compact)" />
                )}
              </Row>
              {model.routingLoaded &&
              sources &&
              (sources.length || Object.values(model.routing).some(Boolean)) ? (
                <RoutingTable
                  hostId={hostId}
                  routing={model.routing}
                  sources={sources}
                  busy={
                    !model.routingLoaded ||
                    model.isPending("routing-read") ||
                    model.isPending("routing")
                  }
                  onSave={(next) => actions.saveRouting(next)}
                />
              ) : model.routingLoaded && sources !== null && sources.length === 0 ? (
                <EmptyState
                  size="inline"
                  kind="empty"
                  description={t("Connect a model before customizing task routing.")}
                />
              ) : null}
              {model.routingError !== null ? (
                <div className="px-4 py-2.5">
                  <ErrorNotice
                    error={model.routingError}
                    title={t("Could not load the routing.")}
                    onRetry={() => void actions.reloadRouting()}
                    retrying={model.isPending("routing-read")}
                  />
                </div>
              ) : null}
            </Group>
          </TabPanel>
        </Tabs>
        {dialog?.kind === "folder" ? (
          <FolderModelDialog
            client={client}
            modelPath={dialog.modelPath}
            onAdd={(input) => actions.addSource(input)}
            onTest={(id) => actions.testSource(id)}
            onClose={closeDialog}
          />
        ) : null}
        {dialog?.kind === "manual" ? (
          <ManualPathDialog
            prefill={dialog.prefill}
            onAdd={(input) => actions.addSource(input)}
            onTest={(id) => actions.testSource(id)}
            onClose={closeDialog}
          />
        ) : null}
        {dialog?.kind === "custom" ? (
          <CustomEndpointDialog
            prefill={dialog.prefill}
            onAdd={(input, apiKey) => actions.addSource(input, apiKey)}
            onTest={(id) => actions.testSource(id)}
            onClose={closeDialog}
          />
        ) : null}
        {dialog?.kind === "api" ? (
          <ApiProviderDialog
            catalog={model.catalog}
            catalogError={model.catalogError}
            onRetryCatalog={() => void actions.reloadCatalog()}
            catalogRetrying={model.isPending("catalog-read")}
            preselectId={dialog.preselectId}
            onAdd={(input, apiKey) => actions.addSource(input, apiKey)}
            onTest={(id) => actions.testSource(id)}
            onClose={closeDialog}
          />
        ) : null}
        {dialog?.kind === "local" ? (
          <LocalInstallWizard
            client={client}
            catalog={model.catalog}
            onChooseApi={() => setDialog({ kind: "api" })}
            onInstalled={() => void actions.reloadSources().catch(() => undefined)}
            onClose={closeDialog}
          />
        ) : null}
        {dialog?.kind === "edit" ? (
          <EditSourceDialog
            source={dialog.source}
            onSave={(patch, apiKey) => actions.updateSource(dialog.source.id, patch, apiKey)}
            onClose={closeDialog}
          />
        ) : null}
        {confirmDialog}
      </div>
    </DecisionTarget.Provider>
  );
}
