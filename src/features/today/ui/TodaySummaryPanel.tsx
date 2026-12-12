import { useMemo, useRef, useState } from "react";
import { formatDate, t } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Text } from "../../../shared/ui/Text";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { formatUsageCost } from "../../providers/public/providerUsage";
import type { useTodayData } from "../hooks/useTodayData";
import { dailyNoteApi, summaryProvider } from "../model/todayProvider";
import {
  buildSummaryPrompt,
  estimateSummaryCost,
  generateSummary,
  saveDailyNote,
} from "../model/todaySummary";

type SummaryState = { status: "idle" } | { status: "running" } | { status: "failed" };

/** Opt-in summary: preview the exact request, see the estimate, then Send and Save. */
export function SummaryPanel({
  data,
  pricing,
  activeMinutes,
  language,
}: {
  data: NonNullable<ReturnType<typeof useTodayData>["data"]>;
  pricing: ReturnType<typeof useTodayData>["pricing"];
  activeMinutes: number | null;
  language: string;
}) {
  const [open, setOpen] = useState(false);
  const [includeTitles, setIncludeTitles] = useState(false);
  const [state, setState] = useState<SummaryState>({ status: "idle" });
  const [result, setResult] = useState<{
    text: string;
    saved: boolean;
    period: string;
    language: string;
  } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const cwd = data.projects.find((project) => project.path)?.path ?? "";
  const provider = useMemo(() => summaryProvider(cwd), [cwd]);
  const prompt = useMemo(
    () => buildSummaryPrompt(data, { includeTitles, activeMinutes, language }),
    [data, includeTitles, activeMinutes, language],
  );
  const estimate = useMemo(
    () => estimateSummaryCost(prompt, provider && pricing ? pricing(provider.model) : null),
    [prompt, provider, pricing],
  );
  const send = async () => {
    if (!provider) return;
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    const periodLabel = data.period === "today" ? t("Today") : t("This week");
    const context = {
      period: data.window
        ? `${periodLabel} (${formatDate(data.window.start)} – ${formatDate(data.window.end)})`
        : periodLabel,
      language,
    };
    setState({ status: "running" });
    try {
      const text = await generateSummary(prompt, provider.run, next.signal);
      if (!next.signal.aborted) {
        setResult({ text, saved: false, ...context });
        setState({ status: "idle" });
      }
    } catch {
      if (!next.signal.aborted) setState({ status: "failed" });
    }
  };
  const save = async (text: string) => {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    setSaving(true);
    setSaveFailed(false);
    try {
      await saveDailyNote(dailyNoteApi, text, new Date());
      setResult((current) =>
        current && current.text === text ? { ...current, saved: true } : current,
      );
    } catch {
      setSaveFailed(true);
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };
  if (!open)
    return (
      <Button
        size="sm"
        onClick={() => setOpen(true)}
        disabled={!provider}
        disabledReason={t("Connect a provider to summarize")}
      >
        {t("Summarize")}
      </Button>
    );
  return (
    <div className="grid gap-2">
      <SectionLabel>{t("Summary")}</SectionLabel>
      <Checkbox
        label={t("Include session titles")}
        checked={includeTitles}
        onChange={(event) => setIncludeTitles(event.target.checked)}
      />
      <Disclosure
        size="sm"
        summary={t("Request preview")}
        summaryActions={
          <InfoPopover>
            <Text>
              {t(
                "Only the text below is sent to your own provider when you press Send. Nothing else leaves this computer.",
              )}
            </Text>
          </InfoPopover>
        }
      >
        <TextareaField
          label={t("Request preview")}
          hideLabel
          readOnly
          value={prompt}
          minRows={6}
          maxRows={14}
          monospace
          fieldSize="sm"
        />
      </Disclosure>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          onClick={() => send().catch(() => undefined)}
          loading={state.status === "running"}
          disabled={!provider || saving}
          disabledReason={provider ? undefined : t("Connect a provider to summarize")}
        >
          {t("Send")}
        </Button>
        <Text size="caption" tone="muted">
          {estimate.cost == null
            ? t("Estimated cost: unknown for this model (about {p0} tokens in)", {
                p0: estimate.inputTokens,
              })
            : t("Estimated cost: about {p0} (about {p1} tokens in, {p2} out)", {
                p0: formatUsageCost(estimate.cost),
                p1: estimate.inputTokens,
                p2: estimate.outputTokens,
              })}
        </Text>
        <Button
          size="sm"
          variant="ghost"
          disabled={saving}
          onClick={() => {
            controller.current?.abort();
            setState({ status: "idle" });
            setOpen(false);
          }}
        >
          {t("Cancel")}
        </Button>
      </div>
      {state.status === "failed" && (
        <Alert tone="danger">{t("The summary could not be written. Nothing was saved.")}</Alert>
      )}
      {result && (
        <>
          <Text size="caption" tone="muted">
            {t("Summary context: {p0} · {p1}", {
              p0: result.period,
              p1: result.language,
            })}
          </Text>
          <TextareaField
            label={t("Summary")}
            hideLabel
            readOnly
            value={result.text}
            minRows={3}
            maxRows={12}
            fieldSize="sm"
          />
          <Button
            size="sm"
            onClick={() => save(result.text).catch(() => undefined)}
            disabled={result.saved || state.status === "running"}
            disabledReason={
              state.status === "running" ? t("Wait for the summary to finish.") : undefined
            }
            loading={saving}
            loadingLabel={t("Saving…")}
          >
            {result.saved ? t("Saved to today's note") : t("Save to daily note")}
          </Button>
          {saveFailed && <Alert tone="danger">{t("The note could not be saved.")}</Alert>}
        </>
      )}
    </div>
  );
}
