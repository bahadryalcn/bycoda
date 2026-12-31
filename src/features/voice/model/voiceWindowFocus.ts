import type { DesktopControlResponse } from "../../../shared/model/host-contracts/desktop-control";
import { foldSearchText } from "../../../shared/lib/searchFold";
import { IS_LINUX } from "../../../platform/tauri/platform";

const key = (s: string) => s.normalize("NFC").trim().toLowerCase();
export type VoiceDesktopWindow = NonNullable<DesktopControlResponse["windows"]>[number];
export type VoiceForeground = { app: string; windowId: string; pid: string };
export const voiceAppKey = (name: string) => key(name).replace(/\.exe$/, "");

/** Linux has no native foreground query, so the window list of Computer use answers there. */
export async function readVoiceForeground(
  call: (action: string) => Promise<DesktopControlResponse>,
): Promise<VoiceForeground> {
  if (IS_LINUX) {
    const front = (await call("desktop.windows.list")).windows?.find((w) => w.foreground);
    if (!front) throw new Error("No foreground window is available.");
    return { app: front.app, windowId: front.id, pid: String(front.pid) };
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<VoiceForeground>("voice_screen_target");
}

/** Never take a title substring before an exact title. Allow spoken Turkish without diacritics. */
export function matchingVoiceWindows(windows: VoiceDesktopWindow[], title: string) {
  if (!title) return windows;
  const needle = key(title);
  const exact = windows.filter((w) => key(w.title) === needle);
  if (exact.length) return exact;
  const folded = foldSearchText(title.normalize("NFC").trim());
  const same = windows.filter((w) => foldSearchText(w.title.trim()) === folded);
  return same.length ? same : windows.filter((w) => foldSearchText(w.title).includes(folded));
}

export function matchesForeground(w: VoiceDesktopWindow, front: VoiceForeground) {
  return (
    w.id === front.windowId &&
    String(w.pid) === front.pid &&
    voiceAppKey(w.app) === voiceAppKey(front.app)
  );
}
