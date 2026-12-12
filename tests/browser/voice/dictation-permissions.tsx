import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { VoiceWorkList } from "../../../src/features/voice/ui/companion/VoiceWorkList";
import { VoiceSessionPicker } from "../../../src/features/voice/ui/VoicePanelChoices";
import type { VoiceWorkEntry } from "../../../src/features/voice/model/voiceWorkLedger";
import { Text } from "../../../src/shared/ui/Text";
import { surfaceAttributes } from "../../../src/shared/ui/Surface";
import { VoiceCompanionRecovery } from "../../../src/features/voice/ui/companion/VoiceCompanionRecovery";
import { VoiceCompanionView } from "../../../src/features/voice/ui/companion/VoiceCompanionView";
import voiceStyles from "../../../src/features/voice/ui/VoiceCompanion.module.css";
import { VoiceSettings } from "../../../src/features/voice/ui/VoiceSettings";
import { DictationSettings } from "../../../src/features/voice/ui/DictationSettings";
import { DictationIsland } from "../../../src/features/voice/ui/DictationIsland";
import { DictationButton } from "../../../src/features/voice/ui/DictationButton";
import { ComposerDictationPreview } from "../../../src/features/sessions/ui/ComposerDictationPreview";
import { insertDictatedText } from "../../../src/features/sessions/ui/composerTextareaEdit";
import { keepDictation, setDictationNotice } from "../../../src/features/sessions/ui/dictatedText";
import { reportDictationLanguage } from "../../../src/features/voice/model/dictationActivity";
import { VoiceRecoveryAction } from "../../../src/features/voice/ui/MicrophoneRecoveryAction";
import { VoiceCompanion } from "../../../src/features/voice/ui/VoiceCompanion";
import { VoiceSetupSteps } from "../../../src/features/voice/ui/VoiceSetupSteps";
import type { Session } from "../../../src/features/sessions/model/session";
import {
  loadVoiceSettings,
  saveVoiceSettings,
} from "../../../src/features/voice/model/voiceSettings";
import { SettingsFeedback } from "../../../src/shared/ui/settings";
import { TextareaField } from "../../../src/shared/ui/TextareaField";
import { setLanguagePreference } from "../../../src/shared/i18n";
import { Segmented } from "../../../src/shared/ui/settings";
import { dictationDataOptions, dictationSettingsData } from "./dictation-settings-data";
import { fixtureDictation } from "./dictation-permissions-mocks";
import "../../../src/styles/index.css";

const params = new URLSearchParams(location.search);
if (params.has("detected-turkish")) reportDictationLanguage("tr-TR");
document.documentElement.classList.toggle("theme-light", params.get("theme") === "light");
// The app shell fixes these roots; this standalone fixture uses ordinary document scrolling.
for (const element of [document.documentElement, document.body, document.getElementById("root")!]) {
  element.style.position = "static";
  element.style.height = "auto";
  element.style.overflow = "visible";
}
document.documentElement.dataset.canvasBackground = "pure";
await setLanguagePreference(params.get("lang") === "tr" ? "tr" : "en");
saveVoiceSettings({
  ...loadVoiceSettings(),
  enabled: params.get("companion") === "1",
  dictationEnabled: params.get("dictation") !== "0",
  ...(params.has("windows")
    ? {
        dictationGlobal: true,
        dictationMode: "pushToTalk" as const,
        dictationHoldMs: 1000,
      }
    : {}),
  ...(params.has("stress") ? dictationSettingsData(params.get("data") ?? "demo") : {}),
  ...(params.get("engine") === "local" ? { dictationEngine: "local" } : {}),
  // `?engine=openrouter` shows the OpenRouter key row; `?tts=elevenlabs` the ElevenLabs key row.
  ...(params.get("engine") === "openrouter" ? { dictationEngine: "openrouter" as const } : {}),
  ...(params.get("tts") === "elevenlabs"
    ? { mode: "local" as const, natural: true, engine: "elevenlabs" as const }
    : {}),
  ...(params.has("missing-device") ? { microphoneId: "disconnected-fixture-device" } : {}),
});
if (params.has("recording-fixture")) {
  fixtureDictation.microphoneResult = "allowed";
  class FixtureRecorder {
    state = "inactive";
    mimeType = "audio/webm";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({
        data: new Blob(["Synthetic fixture audio"], { type: this.mimeType }),
      });
      this.onstop?.();
    }
  }
  class FixtureAudio {
    play() {
      return Promise.resolve();
    }
    pause() {}
  }
  Object.assign(window, { MediaRecorder: FixtureRecorder, Audio: FixtureAudio });
}
Object.defineProperty(navigator, "mediaDevices", {
  configurable: true,
  value: {
    getUserMedia: async () => {
      fixtureDictation.microphoneRequests++;
      const result = fixtureDictation.microphoneResult;
      if (result !== "allowed")
        throw new DOMException(
          "Synthetic microphone result",
          result === "missing"
            ? "NotFoundError"
            : result === "busy"
              ? "NotReadableError"
              : "NotAllowedError",
        );
      return {
        getTracks: () => [
          {
            stop: () => {
              fixtureDictation.microphoneStops++;
            },
          },
        ],
      } as unknown as MediaStream;
    },
    enumerateDevices: async () =>
      params.has("recording-fixture")
        ? [
            {
              deviceId: "fixture-microphone",
              kind: "audioinput",
              label: "International clinical research conference microphone",
            },
          ]
        : [],
  },
});
const fixturePermissionStatus = Object.assign(new EventTarget(), {
  state: "prompt" as PermissionState,
});
Object.defineProperty(navigator, "permissions", {
  configurable: true,
  value: {
    query: async () => fixturePermissionStatus,
  },
});
Object.assign(window, {
  fixtureDictation,
  fixturePermissionStatus,
  loadVoiceSettings,
  saveVoiceSettings,
});
localStorage.setItem("bycoda.voice.persona", JSON.stringify({ status: "skipped" }));
const session = {
  id: "fixture",
  title: "Synthetic dictation session",
  cwd: "/fixture",
  blocks: [],
  harness: "codex",
  model: "fixture-model",
  busy: false,
} as unknown as Session;

/** `?surface=recovery`: the real recovery block with every notice and retry action present. */
function RecoveryFixture() {
  const notSaved = params.get("recovery") === "history";
  return (
    <section aria-label="Voice companion recovery fixture" className="grid max-w-sm gap-2">
      <VoiceCompanionRecovery
        error={notSaved ? "" : "Conversation was not saved. Retry."}
        shownError=""
        historyNotice={notSaved ? "Conversation history could not be loaded." : ""}
        ruleNotice="Rule was not saved. Retry to keep it."
        returnNotice="You missed a call from the assistant at 14:05."
        briefing={{ retryable: true, canRetry: true, retry: () => {} }}
        rulePending
        savingRule={false}
        onSaveConversation={() => {}}
        onRetryHistory={() => {}}
        onSaveRule={() => {}}
        onTalkNow={() => {}}
      />
    </section>
  );
}

const FIXTURE_PROJECTS = [
  "C:/Projects/clinic-booking",
  "C:/Projects/pacman-game",
  "C:/Projects/bycoda",
];
const pickerSessions = FIXTURE_PROJECTS.map(
  (cwd, index) =>
    ({
      id: `s${index + 1}`,
      title: ["Booking form", "Pac-Man", "Voice panel"][index],
      cwd,
      blocks: [],
      harness: "codex",
      model: "fixture-model",
      busy: index === 1,
    }) as unknown as Session,
);

/** `?work=N`: N voice work entries across three real project paths in mixed states. */
function workEntries(count: number): VoiceWorkEntry[] {
  const progress = ["working", "waiting", "finished", "failed", "stalled"] as const;
  return Array.from({ length: count }, (_, index) => ({
    id: `w${index}`,
    tool: "start_session",
    request: "Start the work",
    startedAt: Date.now() - index * 90_000,
    status: "done",
    projectPath: FIXTURE_PROJECTS[index % 3],
    sessionIds: [`s${(index % 3) + 1}`],
    jobIds: [],
    title: ["Booking form", "Pac-Man game", "Voice panel layout"][index % 3],
    progress: progress[index % progress.length],
  })) as VoiceWorkEntry[];
}

/** `?work-failed`: running work and a failed call about the same session. */
function failedWork(): VoiceWorkEntry[] {
  const [running, failed] = workEntries(2);
  return [
    { ...running!, status: "running" },
    {
      ...failed!,
      sessionIds: running!.sessionIds,
      projectPath: running!.projectPath,
      title: running!.title,
      status: "failed",
      progress: undefined,
      outcome: "The shop session did not stop.",
    },
  ];
}

/**
 * `?surface=view`: the real VoiceCompanionView in its panel; `compact`, `error`, `speaker`, `chat`,
 * `work=N`, `work-failed`, `waiting`, `stop-failed` and `picker` vary it.
 */
function ViewFixture() {
  // `?picker=open` opens the target picker after mount, as a click would.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- fixture only: opens the picker for a screenshot
  useEffect(() => {
    if (params.get("picker") !== "open") return;
    const timer = setTimeout(() => {
      document.querySelector<HTMLElement>('header button[aria-haspopup="dialog"]')?.click();
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('button[aria-label^="Voice session"]')?.click(),
      );
    }, 300);
    return () => clearTimeout(timer);
  }, []);
  const compact = params.has("compact");
  const [chatError] = useState(params.get("error") ?? "");
  const panelRef = useRef<HTMLElement | null>(null);
  const noop = () => {};
  const live = params.get("state") !== "idle";
  const size = params.get("size")?.split("x").map(Number);
  const work = params.has("work-failed") ? 2 : Number(params.get("work") ?? 0);
  return (
    <Text
      as="section"
      size="caption"
      tone="neutral"
      leading="inherit"
      ref={panelRef}
      aria-label="Voice companion"
      {...surfaceAttributes(
        {
          variant: "floating",
          frame: chatError ? "danger" : "pane",
          radius: compact ? "pill" : "panel",
        },
        voiceStyles.panel,
      )}
      data-compact={compact || undefined}
      style={{
        position: "relative",
        right: "auto",
        bottom: "auto",
        marginInline: "auto",
        // `?size=436x707` pins the floating panel's size, as VoicePanelResize does.
        ...(size ? { width: size[0], height: size[1] } : {}),
      }}
    >
      <VoiceCompanionView
        compact={compact}
        status={live ? "live" : "idle"}
        handle={<span className="icon-sm" aria-hidden />}
        visualState={live ? "listening" : "off"}
        working={false}
        audioLevel={{ current: 0.3 }}
        title="Voice companion"
        name="Emir"
        avatar={undefined}
        scopeTitle="Synthetic dictation session"
        targetTitle="Synthetic dictation session"
        summary="Reviewing the release notes with you"
        muted={false}
        speakerMuted={false}
        manual={false}
        statusText={live ? "Listening" : "Ready"}
        sessionStatusText="Idle"
        startDisabled={false}
        engine="This computer"
        privacy="Audio is processed on this computer."
        pushHint=""
        workspace
        globalScope={false}
        canDetach
        toolActivities={[
          ...(params.has("stop-failed")
            ? [
                {
                  id: "stop",
                  name: "workspace.sessions.stop",
                  target: "shop",
                  projectPath: "/shop",
                  startedAt: 0,
                  elapsedMs: 3000,
                  state: "failed" as const,
                  reason: "The shop session did not stop.",
                },
              ]
            : []),
          ...(params.has("waiting")
            ? [
                {
                  id: "waiting",
                  name: "workspace.sessions.update",
                  target: "shop",
                  projectPath: "/shop",
                  startedAt: 0,
                  elapsedMs: 2000,
                  state: "waiting-owner" as const,
                },
              ]
            : []),
        ]}
        speakerNotice={
          params.has("speaker")
            ? "The selected speaker could not be opened. Replies play on the system default."
            : ""
        }
        onDismissSpeakerNotice={noop}
        chatTurns={
          params.has("chat")
            ? [
                { id: 1, role: "owner", text: "Summarize what changed in the last release." },
                {
                  id: 2,
                  role: "assistant",
                  text: "Three fixes shipped: voice setup, the model picker and Git filters.",
                },
                // `?chat&partial`: the owner's words while they can still change.
                ...(params.has("partial")
                  ? [
                      {
                        id: 3,
                        role: "owner" as const,
                        text: "Open the shop and",
                        utterance: "fixture",
                      },
                    ]
                  : []),
              ]
            : []
        }
        hasWork={work > 0}
        voiceWork={
          work ? (
            <VoiceWorkList
              entries={params.has("work-failed") ? failedWork() : workEntries(work)}
              onOpenSession={noop}
            />
          ) : undefined
        }
        error={chatError}
        onDismissError={noop}
        liveText=""
        toggleRef={{ current: null }}
        sessionPicker={
          params.has("picker") ? (
            <VoiceSessionPicker
              sessions={pickerSessions}
              projects={pickerSessions.map((entry) => ({ path: entry.cwd }))}
              activeId="s1"
              pinned={null}
              onPin={noop}
              onNewSession={noop}
            />
          ) : null
        }
        choice={null}
        jobReview={null}
        recovery={null}
        panel={panelRef}
        onScopeChange={noop}
        onFloat={noop}
        onStopWaiting={noop}
        onStopWork={noop}
        onStart={noop}
        onClose={noop}
        onDismiss={noop}
        onToggleCompact={noop}
        onToggleMute={noop}
        onToggleSpeaker={noop}
        onSilence={noop}
        onFinish={noop}
        onManualChange={noop}
      />
    </Text>
  );
}

/**
 * `?surface=live-text`: a message box that shows dictated text as the composer does. `long`
 * makes the draft scroll. `window.dictate(text, final, raw)` sends the next text of one
 * utterance. `kept` shows final text that was not placed, and why a message was not sent.
 */
function LiveTextFixture() {
  const field = useRef<HTMLTextAreaElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- fixture only: lets the spec send dictated text
  useEffect(() => {
    const el = field.current!;
    el.setSelectionRange(el.value.length, el.value.length);
    Object.assign(window, {
      dictate: (text: string, final: boolean, raw?: string) =>
        insertDictatedText(el, text, final, "fixture", raw),
    });
    insertDictatedText(el, "open the shop and check the orders", false, "fixture");
    if (params.has("kept")) {
      keepDictation(el, "kept", "Then check the new orders in the shop.");
      setDictationNotice(
        el,
        "Some dictated text is not in the draft, so the message was not sent. Insert or dismiss it, then send again.",
      );
    }
  }, []);
  return (
    <section
      aria-label="Live text fixture"
      {...surfaceAttributes({ variant: "card" }, "relative")}
      style={
        {
          "--composer-draft-max-height": "160px",
          background: "var(--ui-composer-surface)",
        } as CSSProperties
      }
    >
      <textarea
        ref={field}
        aria-label="Message"
        rows={6}
        data-composer-plain="true"
        defaultValue={`${params.has("long") ? "One more line of the draft.\n".repeat(12) : ""}Please`}
        className="composer-field relative max-h-(--composer-draft-max-height) w-full resize-none overflow-x-hidden whitespace-pre-wrap wrap-break-word bg-transparent px-3 py-3 text-ui-body leading-5.5 font-sans"
      />
      <ComposerDictationPreview field={field} />
    </section>
  );
}

function Fixture() {
  const [data, setData] = useState(params.get("data") ?? "demo");
  const [draft, setDraft] = useState("Unsent draft remains here.");
  const [error, setError] = useState("");
  if (params.get("surface") === "island") {
    return (
      <main style={{ width: 328, margin: "20px auto" }}>
        <DictationIsland
          view={{
            id: "session",
            title: "Desktop voice and keyboard shortcuts",
            state: "listening",
            started: Date.now() - 23000,
            canCancel: true,
          }}
          action={setError}
          subscribeLevel={(report) => {
            report(0.7);
            return () => {};
          }}
        />
        <DictationIsland
          view={{
            id: "ready",
            title: "Dictation is ready",
            state: "result",
            started: 0,
            canCopy: true,
          }}
          action={setError}
        />
        <output>{error}</output>
      </main>
    );
  }
  return (
    <main style={{ padding: 24, maxInlineSize: 960, marginInline: "auto" }}>
      <p>Fixture evidence · synthetic microphone and Host transport</p>
      {params.has("stress") ? (
        <div className="flex flex-wrap gap-2">
          {[dictationDataOptions.slice(0, 3), dictationDataOptions.slice(3)].map(
            (options, index) => (
              <Segmented
                key={index}
                label="Fixture data"
                value={data}
                options={options}
                onChange={(next) => {
                  setData(next);
                  params.set("data", next);
                  history.replaceState(null, "", `${location.pathname}?${params}`);
                  saveVoiceSettings({ ...loadVoiceSettings(), ...dictationSettingsData(next) });
                }}
              />
            ),
          )}
        </div>
      ) : null}
      {params.get("surface") === "recovery" ? (
        <RecoveryFixture />
      ) : params.get("surface") === "live-text" ? (
        <LiveTextFixture />
      ) : params.get("surface") === "view" ? (
        <ViewFixture />
      ) : params.get("surface") === "setup" ? (
        <VoiceSetupSteps step="microphone" onValidChange={() => {}} />
      ) : params.get("surface") === "companion" ? (
        <VoiceCompanion
          activeId={session.id}
          sessions={[session]}
          onSubmit={() => false}
          onStop={() => {}}
        />
      ) : (
        <>
          <DictationSettings />
          {params.has("both") ? <VoiceSettings /> : null}
        </>
      )}
      {!params.has("surface") ? (
        <section aria-label="Message box fixture" style={{ marginBlockStart: 24 }}>
          <TextareaField
            label="Message draft"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", marginBlockStart: 8 }}>
            <DictationButton
              onText={(text) => setDraft((value) => `${value} ${text}`)}
              onError={setError}
            />
          </div>
          {error ? (
            <>
              <SettingsFeedback state="error">{error}</SettingsFeedback>
              <VoiceRecoveryAction message={error} />
            </>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
