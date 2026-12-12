import { useDecisionTarget } from "./DecisionTarget";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { Text } from "../../../shared/ui/Text";
import { useState } from "react";
import { openExternal } from "../../../platform/tauri/openExternal";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { PasswordField } from "../../../shared/ui/PasswordField";
import { Select } from "../../../shared/ui/Select";
import { TextField } from "../../../shared/ui/TextField";
import { useAddAndTest } from "../hooks/useAddAndTest";
import { useDecisionDialogClose } from "../hooks/useDecisionDialogClose";
import type {
  DecisionCatalogEntry,
  DecisionSource,
  DecisionSourceInput,
  SourceTestResult,
} from "../model/decisionTypes";
import { catalogLabel, contractLabel } from "../model/decisionView";
import { ErrorNotice } from "./ErrorNotice";

/**
 * "API provider": the catalog supplies the address and contract; the user adds only a key. Gateway model
 * lists are not in the contract yet, so the model is typed by hand.
 */
export function ApiProviderDialog({
  catalog,
  catalogError,
  preselectId,
  onRetryCatalog,
  catalogRetrying = false,
  onAdd,
  onTest,
  onClose,
}: {
  catalog: DecisionCatalogEntry[] | null;
  catalogError: unknown;
  preselectId?: string;
  onRetryCatalog?: () => void;
  catalogRetrying?: boolean;
  onAdd: (input: DecisionSourceInput, apiKey?: string) => Promise<DecisionSource>;
  onTest: (id: string) => Promise<SourceTestResult>;
  onClose: () => void;
}) {
  const target = useDecisionTarget();
  const entries = catalog ?? [];
  const [selectedId, setSelectedId] = useState(
    () => entries.find((entry) => entry.id === preselectId)?.id ?? entries[0]?.id ?? "",
  );
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [errors, setErrors] = useState<{ key?: string; provider?: string }>({});
  const [linkFailure, setLinkFailure] = useState<unknown>(null);
  const flow = useAddAndTest({ onAdd, onTest });
  const locked = flow.busy || flow.done;
  const effectiveId =
    selectedId || entries.find((item) => item.id === preselectId)?.id || entries[0]?.id || "";
  const entry = entries.find((item) => item.id === effectiveId);
  const [initialProvider] = useState(selectedId);
  const close = useDecisionDialogClose(
    !flow.done && (selectedId !== initialProvider || model !== "" || apiKey !== ""),
    flow.busy,
    onClose,
  );

  const submit = () => {
    if (!entry) {
      setErrors({ provider: t("Choose a provider.") });
      return;
    }
    const key = apiKey.trim();
    if (!key) {
      setErrors({ key: t("Enter the API key.") });
      return;
    }
    setErrors({});
    const input: DecisionSourceInput = {
      name: entry.name,
      kind: entry.kind,
      adapter: entry.adapter,
      ...(entry.endpoint ? { endpoint: entry.endpoint } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
    };
    // The key stays in state while the add is in flight or after it fails, so a retry needs no retyping.
    void flow
      .submit(input, contractLabel(entry.adapter), key)
      .then((added) => {
        if (added) setApiKey("");
      })
      .catch(() => undefined);
  };

  const openDocs = (url: string) => {
    setLinkFailure(null);
    openExternal(url).catch((error: unknown) => setLinkFailure(error));
  };

  return (
    <Modal
      title={t("API provider")}
      size="md"
      onClose={close.requestClose}
      footer={
        <ModalActions>
          <Button variant="ghost" disabled={flow.busy} onClick={close.requestClose}>
            {flow.done ? t("Close") : t("Cancel")}
          </Button>
          {flow.done || catalog === null ? null : (
            <Button
              variant="primary"
              loading={flow.busy}
              loadingLabel={flow.phase === "testing" ? t("Testing…") : t("Saving…")}
              disabled={flow.busy || !entry}
              disabledReason={entry ? undefined : t("Choose a provider first.")}
              onClick={submit}
            >
              {t("Add and test")}
            </Button>
          )}
        </ModalActions>
      }
    >
      <div className="flex min-w-0 flex-col gap-3">
        {catalogError !== null ? (
          <ErrorNotice error={catalogError} onRetry={onRetryCatalog} retrying={catalogRetrying} />
        ) : null}
        {catalog === null && catalogError === null ? (
          <Skeleton
            label={t("Loading providers…")}
            placeholder={
              // The provider select: its label, then the control.
              <div className="grid gap-2">
                <SkeletonBar width="4rem" height="0.75rem" />
                <SkeletonBar height="var(--ui-control-height)" />
              </div>
            }
          />
        ) : null}
        {catalog !== null && entries.length === 0 ? (
          <InlineMessage tone="neutral">{t("No providers are listed yet.")}</InlineMessage>
        ) : null}
        {entries.length > 0 ? (
          <Select
            label={t("Provider")}
            value={effectiveId}
            disabled={locked}
            error={errors.provider}
            options={entries.map((item) => ({ value: item.id, label: catalogLabel(item) }))}
            onValueChange={setSelectedId}
          />
        ) : null}
        {entry ? (
          <Text as="div" size="caption" tone="secondary" className="flex min-w-0 flex-col gap-1">
            <Text size="inherit" tone="inherit" truncate>
              {contractLabel(entry.adapter)}
            </Text>
            {entry.endpoint ? (
              <Text as="span" size="inherit" tone="inherit" truncate className="font-mono">
                {entry.endpoint}
              </Text>
            ) : null}
            {entry.docsUrl ? (
              <div>
                <Button variant="ghost" size="sm" onClick={() => openDocs(entry.docsUrl ?? "")}>
                  {t("Provider documentation")}
                </Button>
              </div>
            ) : null}
            {entry.verified ? null : (
              <InlineMessage tone="warning">
                {t("Details for this provider are not verified. Measure accuracy after adding.")}
              </InlineMessage>
            )}
          </Text>
        ) : null}
        <TextField
          label={t("Model (optional)")}
          description={
            entry?.kind === "gateway"
              ? t("The model list for this gateway is not available yet. Type the model name.")
              : undefined
          }
          value={model}
          monospace
          disabled={locked}
          onChange={(event) => setModel(event.target.value)}
        />
        <PasswordField
          label={t("API key")}
          description={
            target
              ? t("Saved on Host {p1}. It is never shown again.", { p1: target })
              : t("Saved on this computer. It is never shown again.")
          }
          value={apiKey}
          autoComplete="off"
          disabled={locked}
          error={errors.key}
          onChange={(event) => setApiKey(event.target.value)}
        />
        {flow.failure !== null ? <ErrorNotice error={flow.failure} /> : null}
        {linkFailure !== null ? <ErrorNotice error={linkFailure} /> : null}
        {flow.outcome ? (
          <InlineMessage tone={flow.outcome.tone}>{flow.outcome.text}</InlineMessage>
        ) : null}
      </div>
      {close.dialog}
    </Modal>
  );
}
