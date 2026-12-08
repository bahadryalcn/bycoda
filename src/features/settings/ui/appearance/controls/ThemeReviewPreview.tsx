import { useEffect } from "react";
import { t } from "../../../../../shared/i18n";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import type { ThemeSuggestion } from "../../../model/themeSuggestions";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import {
  COMPOSITE_HEIGHT,
  COMPOSITE_WIDTH,
  drawLookComposite,
  loadCompositeImage,
  resolvePreviewFonts,
} from "./lookCompositeRenderer";

export function ThemeReviewPreview({
  appearance,
  look,
  canvas,
  imageSrc,
}: {
  appearance: AppearanceSettings;
  look: ThemeSuggestion;
  canvas: React.RefObject<HTMLCanvasElement | null>;
  imageSrc?: string | null;
}) {
  // Render the sample again when the selected design, its background image, or requested fonts load.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- draws into the canvas DOM node and redraws once its image or fonts finish loading
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    let current = true;
    let loadedImage: HTMLImageElement | ImageBitmap | null = null;

    const repaint = () => {
      if (!current) return;
      drawLookComposite(ctx, look, appearance, loadedImage);
    };

    repaint();

    if (imageSrc) {
      void loadCompositeImage(imageSrc)
        .then((img) => {
          if (!current) {
            if (img && "close" in img) img.close();
            return;
          }
          loadedImage = img;
          repaint();
        })
        .catch(console.error);
    }

    const { regular, code, terminal, terminalWeight } = resolvePreviewFonts(
      look,
      appearance.preferences ?? APPEARANCE_DEFAULTS,
    );
    const faces = [
      { family: regular, weight: 400 },
      { family: regular, weight: 600 },
      { family: code, weight: 400 },
      { family: terminal, weight: terminalWeight },
    ];
    const pending = faces.flatMap(({ family, weight }) => {
      if (!family || !document.fonts) return [];
      return [document.fonts.load(`${weight} 14px ${JSON.stringify(family)}`)];
    });
    void Promise.allSettled(pending)
      .then(() => repaint())
      .catch(console.error);

    return () => {
      current = false;
      if (loadedImage && "close" in loadedImage) loadedImage.close();
    };
  }, [appearance, canvas, look, imageSrc]);

  return (
    <canvas
      ref={canvas}
      width={COMPOSITE_WIDTH}
      height={COMPOSITE_HEIGHT}
      className="theme-review-canvas"
      role="img"
      aria-label={t("Conversation preview for {p0}", { p0: look.name })}
    />
  );
}
