import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import {
  dictationModel,
  dictationRuntimeSettings,
  type VoiceSettings,
} from "../../../voice/public/dictation";
import {
  CLIP_SOURCE_LIMITS,
  type ClipCreateInput,
  type ClipJob,
  type ClipOptions,
  type ClipSpeech,
} from "../../model/publishingKit";

export const CLIP_COUNT = { min: 1, max: 10 } as const;
export const CLIP_LENGTH = { min: 10, max: 180 } as const;

/** The form as typed. Numbers stay text until the job is created. */
export type ClipDraft = {
  count: string;
  maxSeconds: string;
  aspectRatio: ClipOptions["aspectRatio"];
  captions: boolean;
  /** Empty detects the spoken language. */
  language: string;
  instructions: string;
};

export const NEW_CLIP_DRAFT: ClipDraft = {
  count: "3",
  maxSeconds: "60",
  aspectRatio: "9:16",
  captions: true,
  language: "",
  instructions: "",
};

export const clipJobActive = ({ status }: ClipJob) =>
  status !== "done" && status !== "failed" && status !== "cancelled";

/** The whole number a field holds, or undefined when it is not one the Host accepts. */
export function clipNumber(raw: string, { min, max }: { min: number; max: number }) {
  const value = Number(raw);
  return raw.trim() && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** `undefined` is a length the app could not read; the Host measures the file again. */
export const clipLengthFits = (seconds: number | undefined) =>
  seconds === undefined ||
  (seconds >= CLIP_SOURCE_LIMITS.minSeconds && seconds <= CLIP_SOURCE_LIMITS.maxSeconds);

/**
 * The owner's dictation engine. A cloud provider is named only when dictation already uses it, so a
 * video's sound never reaches a service the owner did not choose for speech. Paths of the local
 * recognizer are true on this computer only, so another Host uses its own defaults.
 */
export function clipSpeech(settings: VoiceSettings, thisComputer: boolean): ClipSpeech {
  const engine = settings.dictationEngine;
  if (engine !== "local")
    return { engine, model: dictationModel(engine, settings.dictationModels[engine]) };
  if (!thisComputer) return { engine };
  // The video may be in another language than the one the owner dictates in.
  const config = dictationRuntimeSettings({ ...settings, dictationLanguage: "auto" });
  return { engine, config: { ...config } };
}

export function clipInput(
  draft: ClipDraft,
  source: { name: string; uploadId: string },
  speech: ClipSpeech,
  projectId?: string,
): ClipCreateInput | undefined {
  const count = clipNumber(draft.count, CLIP_COUNT);
  const maxSeconds = clipNumber(draft.maxSeconds, CLIP_LENGTH);
  if (count === undefined || maxSeconds === undefined) return undefined;
  const instructions = draft.instructions.trim();
  return {
    name: truncateGraphemes(source.name.replace(/\.(?:mp4|webm|mov)$/i, "").trim() || "Video", 100),
    source: { kind: "video", uploadId: source.uploadId },
    options: {
      count,
      maxSeconds,
      aspectRatio: draft.aspectRatio,
      captions: draft.captions,
      ...(draft.language ? { language: draft.language } : {}),
      ...(instructions ? { instructions } : {}),
    },
    speech,
    ...(projectId ? { projectId } : {}),
  };
}
