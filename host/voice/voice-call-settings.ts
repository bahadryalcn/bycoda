import { dirname, join } from "node:path";
import {
  type VoiceCallMode,
  VoiceCallSettingsSchema,
  type VoiceCallSettings,
  type VoiceCallSettingsPatch,
  type VoiceCallSettingsResult,
} from "../../src/shared/model/host-contracts/voice";
import { DEFAULT_SPEAKERS, SPEAKER_IDS } from "../../src/shared/model/voice-realtime/voiceSpeakers";
import { voiceLanguageCode } from "../../src/shared/model/voice-realtime/voiceLanguage";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";

export const DEFAULT_VOICE_CALL_SETTINGS: VoiceCallSettings = Object.freeze({
  mode: "local",
  grokVoice: DEFAULT_SPEAKERS.grok,
  openaiVoice: DEFAULT_SPEAKERS.openai,
  languageLock: "auto",
  persona: "",
  turnEndSilence: 1.2,
});

/** A speaker or language the Host does not know is refused before anything is written. */
function validate(settings: VoiceCallSettings): VoiceCallSettings {
  const parsed = VoiceCallSettingsSchema.parse(settings);
  if (!SPEAKER_IDS.grok.includes(parsed.grokVoice)) throw new Error("Unknown Grok Voice speaker.");
  if (!SPEAKER_IDS.openai.includes(parsed.openaiVoice))
    throw new Error("Unknown OpenAI Realtime speaker.");
  if (parsed.languageLock !== "auto" && !voiceLanguageCode(parsed.languageLock))
    throw new Error("Unknown call language.");
  return { ...parsed, persona: parsed.persona.trim() };
}

/**
 * How a phone call talks: on-computer recognition and speech (`local`) or a realtime voice relayed
 * by this computer. The desktop preference is separate so a phone override survives desktop changes.
 */
export class VoiceCallSettingsStore {
  private queue: Promise<unknown> = Promise.resolve();
  private checkingLocal?: Promise<boolean>;
  constructor(
    private readonly path: string,
    private readonly signedIn: () => Promise<VoiceCallSettingsResult["signedIn"]>,
    private readonly localReady: () => Promise<boolean>,
  ) {}

  private get desktopPath() {
    return join(dirname(this.path), "desktop-call-mode.json");
  }

  private async desktopMode() {
    const result = await readStateFile(this.desktopPath, (text) =>
      VoiceCallSettingsSchema.shape.mode.parse(JSON.parse(text)),
    );
    return result.value;
  }

  async syncDesktopMode(mode: VoiceCallMode) {
    if ((await this.desktopMode()) !== mode)
      await writeFileAtomic(this.desktopPath, JSON.stringify(mode));
  }

  /** A legacy file with a mode is an explicit choice, including local-only calls. */
  private async stored() {
    const result = await readStateFile(this.path, (text) => {
      const saved = VoiceCallSettingsSchema.partial({ mode: true }).parse(JSON.parse(text));
      return { settings: validate({ mode: "local", ...saved }), followDesktop: !saved.mode };
    });
    return result.value ?? { settings: { ...DEFAULT_VOICE_CALL_SETTINGS }, followDesktop: true };
  }

  async read(): Promise<VoiceCallSettings> {
    return (await this.stored()).settings;
  }

  /** A call and its settings page can open together. Share the current Python probe only. */
  private checkLocal() {
    return (this.checkingLocal ??= this.localReady().finally(() => {
      this.checkingLocal = undefined;
    }));
  }

  async preferences() {
    const [{ settings, followDesktop }, signedIn] = await Promise.all([
      this.stored(),
      this.signedIn(),
    ]);
    if (followDesktop && (signedIn.openai || signedIn.grok)) {
      const desktop = await this.desktopMode();
      if (desktop === "local" && (await this.checkLocal())) settings.mode = "local";
      else if (desktop && desktop !== "local" && signedIn[desktop]) settings.mode = desktop;
      else settings.mode = signedIn.openai ? "openai" : "grok";
    }
    return { settings, signedIn, followDesktop };
  }

  /** Installed clients validate the exact v1 result, including on the voice socket. */
  async get(): Promise<VoiceCallSettingsResult> {
    const { settings, signedIn } = await this.preferences();
    return { settings, signedIn };
  }

  /** Writes are serialized so two quick changes from the phone cannot lose one another. */
  save(patch: VoiceCallSettingsPatch, resetMode = false) {
    const run = this.queue.then(async () => {
      const { settings, followDesktop } = await this.stored();
      const next = validate({ ...settings, ...patch });
      const automatic = resetMode || (followDesktop && !patch.mode);
      const saved = automatic ? { ...next, mode: undefined } : next;
      await writeFileAtomic(this.path, `${JSON.stringify(saved, null, 2)}\n`);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async set(patch: VoiceCallSettingsPatch): Promise<VoiceCallSettingsResult> {
    await this.save(patch);
    return this.get();
  }
}
