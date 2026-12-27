import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStableCallback } from "../../../../shared/hooks/useStableCallback";
import { useT } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { ButtonGroup } from "../../../../shared/ui/ButtonGroup";
import { InfoTooltip } from "../../../../shared/ui/InfoPopover";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Popover } from "../../../../shared/ui/Popover";
import { TextField } from "../../../../shared/ui/TextField";
import { Pencil, SlidersHorizontal, WandSparkles, X } from "../../../../shared/ui/icons";
import { ProviderMark } from "../../../sessions/public/ProviderMark";
import { useModelSource } from "../../../sessions/public/modelSource";
import { ModelPicker } from "../../../sessions/public/ModelPicker";
import { mergeModelSettings } from "../../../sessions/public/models";
import { canRunHarnessTextPrompt } from "../../../../integrations/harness/core/registry";
import type { ModelRoutingTarget } from "../../../../shared/model/host-contracts/model-routing";
import { isRemoteProvider, REMOTE_PROVIDERS } from "../../../connections/public/protocol";
import type { OrderDraft } from "../../model/modelRoutingDraft";
import { refreshLocalLiveCatalogFacts } from "../../model/liveCatalogFacts";
import {
  applySmartSetup,
  rulePlan,
  setupCandidates,
  type SetupCandidate,
  type SetupDefaultsPlan,
} from "../../model/smartSetup";
import {
  planSmartSetup,
  resolveSetupPlanner,
  setupPlannerLabel,
  type SmartSetupResult,
} from "../../model/smartSetupAi";
import { localSetupCatalog, setupCatalogQuery } from "../../model/smartSetupCatalog";

type SetupMethod = "rules" | "ai";

export type SmartSetupStatus = Pick<SmartSetupResult, "plannedBy" | "failure"> & {
  method: SetupMethod;
  defaultsUpdated?: boolean;
};

/** Full-width status feedback produced by SmartSetupAction. */
export function SmartSetupStatusMessage({ status }: { status?: SmartSetupStatus }) {
  const t = useT();
  if (!status) return null;
  const fallback = status.method === "ai" && !status.plannedBy;
  return (
    <InlineMessage tone={fallback ? "warning" : "success"}>
      {status.plannedBy
        ? status.defaultsUpdated
          ? t("Draft planned by {p0}. Defaults updated.", { p0: status.plannedBy })
          : t("Draft planned by {p0}", { p0: status.plannedBy })
        : status.failure
          ? status.failure.reason === "timeout"
            ? t("{p0} timed out. Rules prepared the draft.", { p0: status.failure.planner })
            : status.failure.detail
              ? t("{p0} could not complete the plan ({p1}). Rules prepared the draft.", {
                  p0: status.failure.planner,
                  p1: status.failure.detail,
                })
              : t("{p0} could not complete the plan. Rules prepared the draft.", {
                  p0: status.failure.planner,
                })
          : fallback
            ? t("Rules prepared the draft. No planning model was available.")
            : t("Rules prepared the draft.")}
    </InlineMessage>
  );
}

/** Prepares one reversible edit and keeps its planning status beside the actions. */
export function SmartSetupAction({
  variant = "secondary",
  onEdit,
  onApplyDefaults,
  catalogChoices,
  choice,
  onChoice,
  onStatusChange,
}: {
  variant?: "primary" | "secondary" | "outline";
  onEdit: (operation: (draft: OrderDraft) => OrderDraft) => boolean;
  onApplyDefaults?: (defaults: SetupDefaultsPlan) => void;
  catalogChoices: SetupCandidate[];
  choice?: ModelRoutingTarget;
  onChoice: (choice: ModelRoutingTarget | undefined) => void;
  /** When supplied, the parent owns the status and displays it below the whole toolbar. */
  onStatusChange?: (status: SmartSetupStatus | undefined) => void;
}) {
  const t = useT();
  const source = useModelSource();
  const client = useQueryClient();
  const [running, setRunning] = useState<SetupMethod>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [planner, setPlanner] = useState<string>();
  const [userPrompt, setUserPrompt] = useState("");
  const [result, setResult] = useState<SmartSetupStatus>();
  const updateResult = onStatusChange ?? setResult;
  const abort = useRef<AbortController | null>(null);
  const aiButton = useRef<HTMLButtonElement>(null);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const instructionsButton = useRef<HTMLButtonElement>(null);
  const rulesButton = useRef<HTMLButtonElement>(null);
  const allowedHarnesses = REMOTE_PROVIDERS.filter(canRunHarnessTextPrompt);
  const automatic = useQuery({
    queryKey: ["routing-setup-planner", source.id, allowedHarnesses, catalogChoices],
    queryFn: async () => (await resolveSetupPlanner(catalogChoices, source)) ?? null,
    enabled: !choice,
    retry: false,
  });
  const selected = choice ?? automatic.data;
  const pickerHarness =
    selected?.harness ?? allowedHarnesses.find((harness) => source.available(harness));
  // Finish against the latest account source and draft after catalog or planner work.
  const edit = useStableCallback((proposal: SmartSetupResult | undefined, failure?: unknown) =>
    onEdit((draft) => {
      if (failure) throw failure;
      if (!proposal)
        throw new Error(
          t(
            "No available provider models found. Check Settings → Accounts and defaults → Providers and try again.",
          ),
        );
      return applySmartSetup(draft, proposal.candidates, proposal.plan, source);
    }),
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Abort setup on unmount so it cannot edit a closed draft.
  useEffect(() => () => abort.current?.abort(), []);

  async function candidatesForSetup() {
    if (source.id) return setupCandidates(source);
    const [, catalog] = await Promise.all([
      refreshLocalLiveCatalogFacts(3000),
      localSetupCatalog((machineId) => client.fetchQuery(setupCatalogQuery(machineId))),
    ]);
    return setupCandidates(source, catalog);
  }

  async function run(method: SetupMethod) {
    if (abort.current) return;
    const plannerTarget = choice ?? automatic.data ?? undefined;
    const trimmedPrompt = userPrompt.trim();
    const controller = new AbortController();
    abort.current = controller;
    setRunning(method);
    setPickerOpen(false);
    setInstructionsOpen(false);
    setPlanner(undefined);
    updateResult(undefined);
    const names = {
      smartest: t("Smartest"),
      balanced: t("Balanced"),
      light: t("Low"),
      work: t("Work"),
      personal: t("Personal"),
    };
    let proposal: SmartSetupResult | undefined;
    let failure: unknown;
    try {
      const candidates = await candidatesForSetup();
      if (controller.signal.aborted) return;
      if (candidates.length)
        proposal =
          method === "ai"
            ? await planSmartSetup(candidates, names, {
                signal: controller.signal,
                planner: plannerTarget,
                ...(choice ? {} : { plannerPinned: false }),
                ...(trimmedPrompt ? { userPrompt: trimmedPrompt } : {}),
                source,
                onPlanner: (label) => {
                  if (!controller.signal.aborted) setPlanner(label);
                },
              })
            : { candidates, plan: rulePlan(candidates, names) };
    } catch (cause) {
      failure = cause;
    }
    if (controller.signal.aborted) return;
    abort.current = null;
    setRunning(undefined);
    if (edit(proposal, failure) && proposal) {
      const defaultsUpdated = Boolean(method === "ai" && proposal.plan.defaults && onApplyDefaults);
      if (method === "ai" && proposal.plan.defaults) {
        onApplyDefaults?.(proposal.plan.defaults);
      }
      const { plannedBy, failure: plannerFailure } = proposal;
      updateResult({ method, plannedBy, failure: plannerFailure, defaultsUpdated });
    }
  }

  function cancel() {
    abort.current?.abort();
    abort.current = null;
    setRunning(undefined);
    queueMicrotask(() => (running === "ai" ? aiButton : rulesButton).current?.focus());
  }

  const instructionsLabel = t("AI setup instructions");
  const controls = (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <Button
        ref={rulesButton}
        variant={variant}
        size="sm"
        disabled={running === "ai"}
        disabledReason={t("Wait for the current operation to finish")}
        loading={running === "rules"}
        loadingLabel={t("Preparing draft…")}
        onClick={() => void run("rules")}
      >
        {t("Set up with rules")}
      </Button>
      <ButtonGroup
        aria-label={t("Set up with AI")}
        surface="navigation"
        className="min-w-0 max-w-full"
      >
        <Button
          ref={aiButton}
          variant="ghost"
          size="sm"
          startIcon={<WandSparkles className="icon-sm" />}
          disabled={running === "rules" || (!choice && automatic.isPending)}
          disabledReason={
            running === "rules"
              ? t("Wait for the current operation to finish")
              : t("Checking available planning models…")
          }
          loading={running === "ai"}
          loadingLabel={t("Planning…")}
          tooltip={
            running === "ai" && planner ? t("Planning with {p0}", { p0: planner }) : undefined
          }
          onClick={() => void run("ai")}
        >
          {t("Set up with AI")}
        </Button>
        {/* The planning model is named on the trigger, never hidden behind its provider icon. */}
        <Button
          ref={pickerButton}
          variant="ghost"
          size="sm"
          startIcon={
            selected ? (
              <ProviderMark harness={selected.harness} />
            ) : (
              <SlidersHorizontal className="icon-sm" />
            )
          }
          disabled={!!running || !pickerHarness}
          disabledReason={
            running
              ? t("Wait for the current operation to finish")
              : t("No planning model is available.")
          }
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
          onClick={() => setPickerOpen(!pickerOpen)}
        >
          {choice ? source.resolve(choice.harness, choice.model).name : t("Automatic")}
        </Button>
        <Button
          ref={instructionsButton}
          variant="ghost"
          size="sm"
          iconOnly
          label={instructionsLabel}
          disabled={Boolean(running)}
          disabledReason={t("Wait for the current operation to finish")}
          aria-haspopup="dialog"
          aria-expanded={instructionsOpen}
          onClick={() => setInstructionsOpen(!instructionsOpen)}
        >
          <Pencil className="icon-sm" aria-hidden />
        </Button>
      </ButtonGroup>
      {instructionsOpen ? (
        <Popover
          anchor={instructionsButton}
          kind="dialog"
          aria-label={instructionsLabel}
          variant="panel"
          align="end"
          flow="scroll"
          width={360}
          onDismiss={() => setInstructionsOpen(false)}
        >
          <TextField
            label={instructionsLabel}
            placeholder={t(
              "Optional instructions for AI (e.g. prefer Opus for coding, keep Haiku for fast jobs)…",
            )}
            value={userPrompt}
            onChange={(event) => setUserPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !running && (choice || !automatic.isPending)) {
                event.preventDefault();
                void run("ai");
              }
            }}
          />
        </Popover>
      ) : null}
      {pickerOpen && pickerHarness ? (
        <ModelPicker
          harness={pickerHarness}
          model={selected?.model ?? source.resolve(pickerHarness).id}
          values={selected?.modelSettings ?? {}}
          accountId={selected?.providerAccountId}
          accountChoices
          allowedHarnesses={allowedHarnesses}
          settingsScope="reasoning-and-speed"
          editInheritedSettings
          presentation="field"
          openRequest={1}
          externalTrigger={{ anchor: pickerButton, onDismiss: () => setPickerOpen(false) }}
          inheritChoice={{
            label:
              !choice && selected
                ? t("Automatic ({p0})", { p0: setupPlannerLabel(selected, catalogChoices) })
                : t("Automatic"),
            selected: !choice,
            onSelect: () => onChoice(undefined),
          }}
          onChange={(harness, model, providerAccountId) => {
            if (!isRemoteProvider(harness)) return;
            const resolved = source.resolve(harness, model);
            onChoice({
              harness,
              model,
              providerAccountId,
              modelSettings: mergeModelSettings(
                resolved,
                selected?.model === model && selected.harness === harness
                  ? selected.modelSettings
                  : undefined,
              ),
            });
          }}
          onSettingsChange={(modelSettings) => {
            if (selected) onChoice({ ...selected, modelSettings });
          }}
        />
      ) : null}
      <InfoTooltip>{t("Fills models, groups and jobs in one draft.")}</InfoTooltip>
      {running ? (
        <Button size="sm" variant="ghost" iconOnly label={t("Cancel")} onClick={cancel}>
          <X className="icon-sm" aria-hidden />
        </Button>
      ) : null}
    </div>
  );

  if (onStatusChange) return controls;

  return (
    <div className="grid min-w-0 gap-2">
      {controls}
      <SmartSetupStatusMessage status={result} />
    </div>
  );
}
