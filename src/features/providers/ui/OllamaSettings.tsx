import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { refreshHarnessCatalogsStrict } from "../../../integrations/harness/core/registry";
import { openExternal } from "../../../platform/tauri/openExternal";
import { errorText } from "../../../shared/lib/errors";
import { formatBytes } from "../../../shared/i18n/format";
import { t, useLocale, useT } from "../../../shared/i18n";
import type { OllamaModel, OllamaStatus } from "../../../shared/model/host-contracts/ollama";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { InlineError } from "../../../shared/ui/InlineError";
import { NumberField } from "../../../shared/ui/NumberField";
import { Progress } from "../../../shared/ui/Progress";
import { RefreshCw } from "../../../shared/ui/icons";
import { StatusText } from "../../../shared/ui/StatusText";
import { TextField } from "../../../shared/ui/TextField";
import { Group, Row, SettingsFeedback } from "../../../shared/ui/settings";
import { ollamaClient } from "../model/ollamaClient";

const DOWNLOAD_URL = "https://ollama.com/download";
const PULL_POLL_MS = 1_000;
const STATUS_KEY = ["providers", "ollama", "status"] as const;

type Busy = "" | "start" | "pull" | "cancel" | "save" | "port";
/** The action a failure names; `refresh` is reading the model list again after a saved choice. */
type Failed = Busy | "refresh";
/** Pending user delta against the OpenCode model list so refreshes keep external changes. */
type ModelDraft = {
  base: ReadonlySet<string>;
  add: ReadonlySet<string>;
  remove: ReadonlySet<string>;
};

function applyModelDraft(saved: readonly string[], draft?: ModelDraft): Set<string> {
  const next = new Set(saved);
  if (!draft) return next;
  for (const name of draft.add) next.add(name);
  for (const name of draft.remove) next.delete(name);
  return next;
}

/** The action-specific headline above the technical details of a failed Ollama action. */
function failureTitle(kind: Failed) {
  switch (kind) {
    case "start":
      return t("Could not start Ollama.");
    case "pull":
      return t("Could not download the model.");
    case "cancel":
      return t("Could not cancel the download.");
    case "port":
      return t("Could not change the Ollama port.");
    case "refresh":
      return t("The models were saved, but the model list could not be refreshed.");
    default:
      return t("Could not save the OpenCode models.");
  }
}

const validPort = (value: number) => Number.isInteger(value) && value >= 1 && value <= 65535;

/** The loopback port Ollama listens on. Saving also moves OpenCode's Ollama models to it. */
function OllamaPortRow({
  port,
  custom,
  disabled,
  saving,
  onSave,
}: {
  port: number;
  custom: boolean;
  disabled: boolean;
  saving: boolean;
  onSave: (port: number | null) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(String(port));
  const value = Number(draft);
  const invalid = draft.trim() !== "" && !validPort(value);
  return (
    <Row
      id="ollama-port"
      label={t("Ollama port")}
      description={t(
        "The port Ollama listens on at this computer. By default it is taken from OLLAMA_HOST, otherwise 11434.",
      )}
    >
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (validPort(value) && value !== port) void onSave(value);
        }}
      >
        <NumberField
          label={t("Ollama port")}
          hideLabel
          steppers={false}
          min={1}
          max={65535}
          fieldClassName="w-28"
          value={draft}
          disabled={disabled}
          error={invalid ? t("Enter a port from 1 to 65535.") : undefined}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button
          type="submit"
          disabled={disabled || !validPort(value) || value === port}
          disabledReason={
            disabled
              ? t("Wait for the current action to finish.")
              : !validPort(value)
                ? t("Enter a port from 1 to 65535.")
                : t("The port is unchanged.")
          }
          loading={saving}
        >
          {t("Save")}
        </Button>
        {custom ? (
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            disabledReason={t("Wait for the current action to finish.")}
            onClick={() => void onSave(null)}
          >
            {t("Use default")}
          </Button>
        ) : null}
      </form>
    </Row>
  );
}

/** One line under a model: size, parameters and whether OpenCode can use its tools. */
function modelDetails(model: OllamaModel): string {
  return [
    model.parameterSize,
    formatBytes(model.size),
    model.tools ? "" : t("No tool support: it can chat but cannot edit files or run commands"),
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Settings > Models > OpenCode: run local Ollama models through OpenCode. It finds or starts
 * Ollama, downloads a model and lists the chosen models in OpenCode's user config, after which
 * they appear in OpenCode's model list. Installing Ollama or OpenCode stays with the owner.
 */
export function OllamaSettings({ opencodeAvailable }: { opencodeAvailable: boolean }) {
  const translate = useT();
  useLocale();
  const queryClient = useQueryClient();
  // The Host downloads in the background, so the status is polled only while a download runs.
  const query = useQuery({
    queryKey: STATUS_KEY,
    queryFn: ollamaClient.status,
    retry: false,
    staleTime: 0,
    refetchInterval: (state) =>
      state.state.data?.pull?.state === "running" ? PULL_POLL_MS : false,
  });
  const status = query.data;
  const loadError = query.error ? errorText(query.error) : "";
  const load = () => void query.refetch();
  const [failure, setFailure] = useState<{ kind: Exclude<Failed, "save">; detail: string } | null>(
    null,
  );
  const [draftError, setDraftError] = useState<string | null>(null);
  const error = failure?.detail ?? "";
  const [busy, setBusy] = useState<Busy>("");
  const busyRef = useRef(false);
  /** The owner's unsaved delta; undefined follows the models saved in the OpenCode config. */
  const [draft, setDraft] = useState<ModelDraft>();
  const [modelName, setModelName] = useState("");
  const selected = applyModelDraft(status?.opencode.models ?? [], draft);
  const pulling = status?.pull?.state === "running";

  const run = async (kind: Busy, action: () => Promise<OllamaStatus>) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(kind);
    if (kind === "save") setDraftError(null);
    else setFailure(null);
    try {
      queryClient.setQueryData(STATUS_KEY, await action());
      return true;
    } catch (reason) {
      if (kind === "save") setDraftError(errorText(reason));
      else setFailure({ kind, detail: errorText(reason) });
      return false;
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  };

  // Each tick saves at once; a failed save keeps the unsaved delta visible beside retry/discard.
  const toggle = (name: string, on: boolean) => {
    if (busyRef.current) return;
    const savedList =
      queryClient.getQueryData<OllamaStatus>(STATUS_KEY)?.opencode.models ??
      status?.opencode.models ??
      [];
    const base = draft?.base ?? new Set(savedList);
    const add = new Set(draft?.add);
    const remove = new Set(draft?.remove);
    if (on) {
      remove.delete(name);
      if (!base.has(name) && !savedList.includes(name)) add.add(name);
    } else {
      add.delete(name);
      if (base.has(name) || savedList.includes(name)) remove.add(name);
    }
    if (add.size === 0 && remove.size === 0) {
      setDraft(undefined);
      setDraftError(null);
      return;
    }
    const nextDraft: ModelDraft = { base, add, remove };
    setDraft(nextDraft);
    void save(nextDraft);
  };

  const save = async (nextDraft: ModelDraft) => {
    const latest =
      queryClient.getQueryData<OllamaStatus>(STATUS_KEY)?.opencode.models ??
      status?.opencode.models ??
      [];
    const models = applyModelDraft(latest, nextDraft);
    if (!(await run("save", () => ollamaClient.saveOpencode([...models])))) return;
    setDraft(undefined);
    setDraftError(null);
    // OpenCode reloads its config by itself; the app's cached model list is read again.
    void refreshHarnessCatalogsStrict(["opencode"], { force: true }).catch((reason: unknown) =>
      setFailure({ kind: "refresh", detail: errorText(reason) }),
    );
  };

  const discardDraft = () => {
    if (busyRef.current) return;
    setDraft(undefined);
    setDraftError(null);
  };

  const download = () => {
    const name = modelName.trim();
    if (!name) return;
    void run("pull", () => ollamaClient.pull(name)).then((ok) => {
      if (ok) setModelName("");
    });
  };

  const feedback = (() => {
    if (loadError)
      return (
        <InlineError
          details={loadError}
          retry={status?.runtime === "missing" ? undefined : { onRetry: load }}
        >
          {t("Could not load Ollama.")}
        </InlineError>
      );
    if (failure) return <InlineError details={error}>{failureTitle(failure.kind)}</InlineError>;
    return undefined;
  })();

  const body = (() => {
    if (!status)
      return loadError ? null : (
        <SettingsFeedback state="loading">{t("Checking Ollama…")}</SettingsFeedback>
      );
    const configBlocked = status.opencode.config !== "ready";
    const draftRecovery =
      draft && busy !== "save" ? (
        <InlineError
          details={draftError ?? undefined}
          retry={{
            label: translate("Retry"),
            onRetry: () => void save(draft),
            disabled: !!busy || configBlocked || !opencodeAvailable,
          }}
          secondaryAction={{
            label: translate("Discard"),
            onClick: discardDraft,
            disabled: !!busy,
          }}
        >
          {translate("Could not save the OpenCode models.")}
        </InlineError>
      ) : undefined;
    if (status.runtime === "missing")
      return (
        <>
          <SettingsFeedback
            state="warning"
            action={{ label: t("Download Ollama"), onClick: () => void openExternal(DOWNLOAD_URL) }}
            secondaryAction={{ label: t("Check again"), onClick: () => void load() }}
          >
            {t("Ollama is not installed on this computer. Install it, then check again.")}
          </SettingsFeedback>
          {draftRecovery}
        </>
      );
    if (status.runtime === "stopped")
      return (
        <>
          <SettingsFeedback
            state="warning"
            action={{
              label: t("Start Ollama"),
              pending: busy === "start",
              onClick: () => void run("start", ollamaClient.start),
            }}
          >
            {t("Ollama is installed but not running.")}
          </SettingsFeedback>
          {draftRecovery}
        </>
      );
    const chatModels = status.models.filter((model) => model.chat);
    // Models already in the config but no longer in Ollama stay listed, so they can be removed.
    const missing = status.opencode.models.filter(
      (name) => !chatModels.some((model) => model.name === name),
    );
    const pull = status.pull;
    const modelsBlockedReason = !opencodeAvailable
      ? t("Install OpenCode first.")
      : configBlocked
        ? t("Fix the OpenCode config first.")
        : t("Wait for the current action to finish.");
    const notice = !opencodeAvailable ? (
      <SettingsFeedback state="warning">
        {translate("Install OpenCode above to use these models.")}
      </SettingsFeedback>
    ) : configBlocked ? (
      <SettingsFeedback state="warning">
        {status.opencode.config === "comments"
          ? translate(
              "The OpenCode config file has comments. Add the models to it by hand to keep them.",
            )
          : translate("The OpenCode config file could not be read. Fix it, then check again.")}
      </SettingsFeedback>
    ) : (
      draftRecovery
    );
    return (
      <>
        <Row
          label={translate("Ollama models")}
          stacked
          feedback={
            draftRecovery && notice !== draftRecovery ? (
              <div className="flex flex-col gap-2">
                {notice}
                {draftRecovery}
              </div>
            ) : (
              notice
            )
          }
        >
          <div className="flex min-w-0 flex-col gap-2">
            {chatModels.length || missing.length ? (
              <div
                className="flex min-w-0 flex-col gap-1"
                role="group"
                aria-label={t("Ollama models")}
              >
                {chatModels.map((model) => (
                  <Checkbox
                    key={model.name}
                    appearance="row"
                    checked={selected.has(model.name)}
                    disabled={!!busy || configBlocked || !opencodeAvailable}
                    disabledReason={modelsBlockedReason}
                    label={model.name}
                    description={modelDetails(model)}
                    onChange={(event) => toggle(model.name, event.target.checked)}
                  />
                ))}
                {missing.map((name) => (
                  <Checkbox
                    key={name}
                    appearance="row"
                    checked={selected.has(name)}
                    disabled={!!busy || configBlocked || !opencodeAvailable}
                    disabledReason={modelsBlockedReason}
                    label={name}
                    description={t("Not downloaded in Ollama")}
                    onChange={(event) => toggle(name, event.target.checked)}
                  />
                ))}
              </div>
            ) : (
              <SettingsFeedback state="empty">
                {t("No chat models in Ollama yet. Download one below.")}
              </SettingsFeedback>
            )}
          </div>
        </Row>
        <Row
          label={t("Download a model")}
          description={t(
            "Model names are listed in the Ollama library. Models with tool support work best with OpenCode.",
          )}
          stacked
          feedback={pull ? <PullState pull={pull} /> : undefined}
        >
          <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              download();
            }}
          >
            <TextField
              label={t("Download a model")}
              hideLabel
              fieldClassName="min-w-0 flex-1"
              placeholder="qwen3:8b"
              value={modelName}
              spellCheck={false}
              autoComplete="off"
              maxLength={200}
              disabled={pulling || !!busy}
              onChange={(event) => setModelName(event.target.value)}
            />
            {pulling ? (
              <Button
                type="button"
                reserveLabels={[t("Download"), t("Cancel")]}
                loading={busy === "cancel"}
                onClick={(event) => {
                  // Cancel takes Download's place: the second click of a double click is not one.
                  if (event.detail > 1) return;
                  void run("cancel", ollamaClient.cancelPull);
                }}
              >
                {t("Cancel")}
              </Button>
            ) : (
              <Button
                type="submit"
                reserveLabels={[t("Download"), t("Cancel")]}
                disabled={!modelName.trim() || !!busy}
                loading={busy === "pull"}
              >
                {t("Download")}
              </Button>
            )}
            <Button
              type="button"
              variant="link"
              onClick={() => void openExternal("https://ollama.com/search?c=tools")}
            >
              {t("Browse models with tools")}
            </Button>
          </form>
        </Row>
      </>
    );
  })();

  return (
    <Group
      id="ollama-models"
      title={t("Local models (Ollama)")}
      description={t("Run Ollama models on this computer through OpenCode.")}
      action={
        // Missing and stopped states carry their own Check again / Start action.
        status?.runtime === "running" && !loadError ? (
          <>
            {status.version ? (
              <StatusText tone="done">{t("Ollama {p0}", { p0: status.version })}</StatusText>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              label={t("Check again")}
              disabled={!!busy}
              onClick={() => void load()}
            >
              <RefreshCw className="icon-sm" aria-hidden="true" />
            </Button>
          </>
        ) : undefined
      }
      feedback={feedback}
    >
      {body}
      {status ? (
        // Keyed by the saved port, so a saved or reset value restarts the draft.
        <OllamaPortRow
          key={status.port}
          port={status.port}
          custom={status.portCustom}
          disabled={!!busy || pulling}
          saving={busy === "port"}
          onSave={(port) => run("port", () => ollamaClient.setPort(port))}
        />
      ) : null}
    </Group>
  );
}

function PullState({ pull }: { pull: NonNullable<OllamaStatus["pull"]> }) {
  const translate = useT();
  if (pull.state === "running")
    return pull.total > 0 ? (
      <Progress
        value={Math.min(pull.completed, pull.total)}
        max={pull.total}
        label={translate("Downloading {p0}: {p1} of {p2}", {
          p0: pull.model,
          p1: formatBytes(pull.completed),
          p2: formatBytes(pull.total),
        })}
      />
    ) : (
      <Progress label={translate("Downloading {p0}…", { p0: pull.model })} />
    );
  if (pull.state === "done")
    return (
      <SettingsFeedback state="success">
        {translate("{p0} is downloaded. Select it above.", { p0: pull.model })}
      </SettingsFeedback>
    );
  if (pull.state === "cancelled")
    return (
      <SettingsFeedback state="warning">
        {translate("Download of {p0} was cancelled.", { p0: pull.model })}
      </SettingsFeedback>
    );
  const redacted = pull.error ? redactDiagnosticText(pull.error).trim() : "";
  return (
    <InlineError details={redacted || undefined}>
      {translate("Could not download {p0}.", { p0: pull.model })}
    </InlineError>
  );
}
