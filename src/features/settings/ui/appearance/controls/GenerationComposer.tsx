import { useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { canAttachTextPromptImage } from "../../../../../integrations/harness";
import { t } from "../../../../../shared/i18n";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import { Button } from "../../../../../shared/ui/Button";
import { ArrowUp, Dices, SlidersHorizontal, X } from "../../../../../shared/ui/icons";
import { Popover } from "../../../../../shared/ui/Popover";
import { PromptField } from "../../../../../shared/ui/PromptField";
import { Select } from "../../../../../shared/ui/Select";
import { Switch } from "../../../../../shared/ui/Switch";
import { Text } from "../../../../../shared/ui/Text";
import { setStudioKind, type StudioKind } from "../../../model/aiStudio";
import { randomThemePrompt } from "../../../model/themePromptIdeas";
import type { ThemeBackgroundMode } from "../../../model/themeSuggestionFields";
import { DEFAULT_AUTO_REFINE } from "../../../runtime/deliverAppearanceJob";
import { AppearanceModelPicker } from "./AppearanceModelPicker";
import {
  DEFAULT_THEME_BACKGROUND_MODE,
  generatorSession,
  useGeneratorState,
} from "./themeGeneratorSession";
import type { BackgroundImageProvider } from "./themeSuggestionRequest";
import { PROMPT_MAX, shuffleLooks, type Generation } from "./useGeneration";
import { useThemeGeneratorModel } from "./useThemeGeneratorModel";

/** An example description of one kind. */
export function kindExample(kind: StudioKind) {
  switch (kind) {
    case "themes":
      return t("For example “midnight ocean” or “warm kiln”");
    case "image":
      return t("Soft clouds over a blue lake");
    case "scene":
      return t("Pine forest and a mountain lake at dusk");
    case "motion":
      return t("Less motion, a calm crew and no tab animations");
  }
}

function ImageProviderSelect({ hideLabel }: { hideLabel?: boolean }) {
  const [provider, setProvider] = useGeneratorState<BackgroundImageProvider>(
    "imageProvider",
    "codex",
  );
  return (
    <Select
      hideLabel={hideLabel}
      fieldSize="sm"
      label={t("Image provider")}
      value={provider}
      options={[
        { value: "codex", label: "Codex" },
        { value: "gemini", label: "Gemini" },
      ]}
      onValueChange={(value) => setProvider(value as BackgroundImageProvider)}
    />
  );
}

/** The choices few themes need: what goes behind the chat, and the automatic visual check. */
function ThemeOptions({ onPrompt }: { onPrompt: (change: (current: string) => string) => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [choice] = useThemeGeneratorModel();
  const [backgroundMode, setBackgroundMode] = useGeneratorState<ThemeBackgroundMode>(
    "backgroundMode",
    DEFAULT_THEME_BACKGROUND_MODE,
  );
  const [autoRefine, setAutoRefine] = useGeneratorState("autoRefine", DEFAULT_AUTO_REFINE);
  return (
    <>
      <Button
        ref={anchor}
        iconOnly
        size="sm"
        variant="ghost"
        label={t("Options")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal />
      </Button>
      {open ? (
        <Popover
          anchor={anchor}
          kind="dialog"
          flow="scroll"
          variant="panel"
          size="md"
          aria-label={t("Options")}
          onDismiss={() => setOpen(false)}
        >
          <div className="studio-options">
            <Select
              fieldSize="sm"
              label={t("Background")}
              value={backgroundMode}
              options={[
                { value: "auto", label: t("Auto") },
                { value: "image", label: t("Image") },
                { value: "live", label: t("Live") },
                { value: "none", label: t("None") },
              ]}
              onValueChange={(value) => {
                if (value === "live" || value === "none") generatorSession.invalidateImageIntent();
                setBackgroundMode(value as ThemeBackgroundMode);
              }}
            />
            {backgroundMode === "auto" || backgroundMode === "image" ? (
              <ImageProviderSelect />
            ) : null}
            {canAttachTextPromptImage(choice.harness) ? (
              <Switch
                labelPosition="start"
                label={t("Auto-verify visual")}
                checked={autoRefine}
                onCheckedChange={setAutoRefine}
              />
            ) : null}
            <div className="design-studio-actions">
              <Button
                size="sm"
                onClick={() => {
                  onPrompt((current) => randomThemePrompt(current));
                  setOpen(false);
                }}
              >
                {t("Random prompt")}
              </Button>
              <Button
                size="sm"
                startIcon={<Dices />}
                tooltip={t("Roll six random looks without a model")}
                onClick={() => {
                  shuffleLooks();
                  setOpen(false);
                }}
              >
                {t("Shuffle looks")}
              </Button>
            </div>
          </div>
        </Popover>
      ) : null}
    </>
  );
}

/** The message field: it asks for something new, or for a change to the result on the stage. */
export function GenerationComposer({
  kind,
  generation,
  field,
  onSent,
  onError,
}: {
  kind: StudioKind;
  generation: Generation;
  field: RefObject<HTMLTextAreaElement | null>;
  onSent: () => void;
  onError: (error: unknown) => void;
}) {
  const [prompt, setPrompt] = useGeneratorState("prompt", "");
  const [changeCurrent, setChangeCurrent] = useGeneratorState("changeCurrent", true);
  const [sending, setSending] = useState(false);
  const { running, changeable, unsupported, changeBlocked } = generation;
  const changing = changeCurrent && changeable !== undefined;
  const text = prompt.trim();
  const blocked = !text
    ? t("Describe the result first.")
    : text.length > PROMPT_MAX[kind]
      ? t("Shorten the description to {p0} characters.", { p0: PROMPT_MAX[kind] })
      : (unsupported ??
        (changing ? changeBlocked : undefined) ??
        (running ? t("Wait for the current action to finish.") : undefined));

  const send = () => {
    if (blocked || sending) return;
    if (!changing) {
      generation.create(text);
      setPrompt("");
      setChangeCurrent(true);
      onSent();
      return;
    }
    // The current result is read first, so the text stays until that has worked.
    setSending(true);
    generation
      .change(text)
      .then(() => {
        setPrompt((current) => (current.trim() === text ? "" : current));
        onSent();
      })
      .catch(onError)
      .finally(() => setSending(false));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
    if (isImeComposition(event.nativeEvent)) return;
    event.preventDefault();
    send();
  };

  return (
    <PromptField
      ref={field}
      frameClassName="ai-studio-composer"
      surface="raised"
      label={t("Describe the result")}
      value={prompt}
      minRows={2}
      maxRows={8}
      maxLength={PROMPT_MAX[kind]}
      placeholder={changing ? t("What should change?") : kindExample(kind)}
      onChange={(event) => setPrompt(event.target.value)}
      onKeyDown={onKeyDown}
      header={
        changing ? (
          <div className="studio-editing">
            <Text size="caption" tone="secondary" truncate>
              {t("Editing {p0}", { p0: changeable })}
            </Text>
            <Button
              iconOnly
              size="sm"
              variant="ghost"
              label={t("Start fresh")}
              onClick={() => {
                setChangeCurrent(false);
                field.current?.focus();
              }}
            >
              <X />
            </Button>
          </div>
        ) : undefined
      }
      toolbarLeading={
        <div className="studio-tools">
          <Select
            hideLabel
            fieldSize="sm"
            label={t("What to create")}
            value={kind}
            options={[
              { value: "themes", label: t("Theme") },
              { value: "image", label: t("Image") },
              { value: "scene", label: t("Live scene") },
              { value: "motion", label: t("Motion preset") },
            ]}
            onValueChange={(value) => setStudioKind(value as StudioKind)}
          />
          {kind === "image" ? <ImageProviderSelect hideLabel /> : <AppearanceModelPicker />}
          {kind === "themes" ? <ThemeOptions onPrompt={setPrompt} /> : null}
        </div>
      }
      toolbarTrailing={
        <Button
          iconOnly
          size="sm"
          variant="primary"
          tone="accent"
          label={t("Send")}
          loading={sending}
          disabled={!!blocked}
          disabledReason={blocked}
          onClick={send}
        >
          <ArrowUp />
        </Button>
      }
    />
  );
}
