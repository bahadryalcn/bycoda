import { invoke } from "@tauri-apps/api/core";
import type { z } from "zod";
import { t } from "../../../shared/i18n";
import type { DesignDraft, DesignKind } from "../model/designs";
import { captureAppearanceSnapshot } from "../model/appearanceSnapshot";
import { CHAT_BACKGROUND_OPACITY_MAX } from "../model/appearance";
import { authoredSceneSource, packOfflineScene } from "../model/designSource";
import {
  saveChatBackgroundFrom,
  validateChatBackgroundMedia,
} from "../../projects/public/chatBackground";
import { parseThemeSuggestions, suggestedWorkingIndicator } from "../model/themeSuggestions";
import type { AppearanceCreateDesignResultSchema } from "../../../shared/model/host-contracts/appearance";

/** Turns a finished job's result into a draft. Its media is stored; no preference changes. */
export async function designDraftFromResult(
  params: { kind: DesignKind; prompt: string },
  result: z.infer<typeof AppearanceCreateDesignResultSchema>,
): Promise<DesignDraft> {
  const current = captureAppearanceSnapshot();
  if (result.kind !== params.kind) throw new Error(t("The model returned a different design type"));
  if (params.kind === "motion") {
    const suggestion = parseThemeSuggestions([result.motion], true)[0];
    if (!suggestion) throw new Error(t("The model returned no motion preset"));
    const { decorative, ...motion } = suggestion.motion ?? {};
    const scene = suggestion.background?.liveScene;
    const intensity = suggestion.background?.liveIntensity;
    const working = suggestedWorkingIndicator(suggestion.interface);
    return {
      kind: "motion",
      name: result.name,
      prompt: params.prompt,
      look: {
        ...(suggestion.motion
          ? {
              motion: {
                ...motion,
                // Only a switch the preset asks for. Otherwise the owner's setting decides.
                ...(decorative === undefined ? {} : { motionChoice: decorative }),
              },
            }
          : {}),
        ...(Object.keys(working).length > 0 && current.working
          ? { working: { ...current.working, ...working } }
          : {}),
        ...(scene || intensity !== undefined
          ? {
              live: {
                scene: scene ?? current.live?.scene ?? "none",
                intensity:
                  intensity === undefined ? (current.live?.intensity ?? 0.3) : intensity / 100,
              },
            }
          : {}),
      },
    };
  }
  const path = result.html
    ? await invoke<string>("save_chat_background_html", { content: result.html })
    : result.path
      ? await saveChatBackgroundFrom(result.path)
      : null;
  if (!path) throw new Error(t("The model returned no usable background"));
  await validateChatBackgroundMedia(path);
  return {
    kind: params.kind,
    name: result.name,
    prompt: params.prompt,
    path,
    look: {
      image: { ...current.image!, blur: 0, effect: "none" },
    },
    origin: "generated",
    ...(result.html ? { source: authoredSceneSource(result.html) } : {}),
  };
}

export async function previewEditedSource(
  draft: DesignDraft,
  source: string,
): Promise<DesignDraft> {
  const { THREE_RUNTIME } = await import("../data/backgrounds/three-runtime.generated");
  const content = source.length <= 120_000 ? packOfflineScene(source, THREE_RUNTIME) : source;
  if (!source.trim() || new TextEncoder().encode(content).byteLength > 2_097_152)
    throw new Error(t("Scene source is too large or empty"));
  const path = await invoke<string>("save_chat_background_html", { content });
  return { ...draft, path, source, kind: "scene" };
}

export async function loadLanternRelayExample(): Promise<DesignDraft> {
  const { default: html } = await import("../data/backgrounds/lantern-relay.html?raw");
  const path = await invoke<string>("save_chat_background_html", { content: html });
  const current = captureAppearanceSnapshot();
  return {
    kind: "scene",
    name: "Lantern Relay",
    prompt: t("A lantern courier races across rooftops and through ruined arches."),
    path,
    source: authoredSceneSource(html),
    look: {
      image: {
        ...current.image!,
        scope: "all",
        emptyOpacity: CHAT_BACKGROUND_OPACITY_MAX,
        sessionOpacity: 0.4,
        blur: 0,
        effect: "none",
      },
    },
  };
}
