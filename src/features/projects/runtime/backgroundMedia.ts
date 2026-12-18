import { convertFileSrc } from "@tauri-apps/api/core";
import { chatBackgroundKind } from "../../../shared/lib/chatBackgroundKind";
import { t } from "../../../shared/i18n";

/** Probe the actual WebView codec before committing a selection. No playback or retained decoder. */
export async function validateChatBackgroundMedia(path: string): Promise<void> {
  const kind = chatBackgroundKind(path);
  if (kind === "html") return; // Native import bounds UTF-8; code runs only in the offline sandbox.
  const video = kind === "video" ? document.createElement("video") : null;
  const image = video ? null : new Image();
  const media = video ?? image!;
  await new Promise<void>((resolve, reject) => {
    const readyEvent = video ? "loadeddata" : "load";
    let settled = false;
    const detach = () => {
      clearTimeout(timeout);
      media.removeEventListener(readyEvent, ready);
      media.removeEventListener("error", failed);
      video?.pause();
      media.removeAttribute("src");
    };
    const ready = () => {
      if (settled) return;
      settled = true;
      detach();
      // Yield out of the DOM media event listener before tearing down the decoder or
      // resuming callers so media teardown and subsequent React/DOM commits never stack
      // synchronously inside one long animation frame.
      window.setTimeout(() => {
        if (video) {
          video.load();
          window.setTimeout(resolve, 0);
        } else {
          resolve();
        }
      }, 0);
    };
    const failed = () => {
      if (settled) return;
      settled = true;
      detach();
      video?.load();
      reject(new Error(t("Background could not be loaded. Choose another file.")));
    };
    const timeout = window.setTimeout(failed, 10_000);
    media.addEventListener(readyEvent, ready, { once: true });
    media.addEventListener("error", failed, { once: true });
    if (video) {
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
    } else if (image) {
      image.decoding = "async";
    }
    media.src = convertFileSrc(path);
  });
}
