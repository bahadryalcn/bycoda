import type { DesktopControlResponse } from "../../../shared/model/host-contracts/desktop-control";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { foldSearchText } from "../../../shared/lib/searchFold";
import { IS_LINUX } from "../../../platform/tauri/platform";

type Run = (args: Record<string, unknown>) => Promise<unknown>;

/** Only standalone focus requests. Opening an app, pronouns and compound commands stay conversational. */
export function directWindowFocus(text: string) {
  const command = text
    .trim()
    .replace(/[.!]+$/, "")
    .trim();
  const named =
    /^(?:please )?bring (?:the )?window (?:named|titled) ([\p{L}\p{N} _-]{1,80}) to (?:the )?front$/iu.exec(
      command,
    ) ??
    /^(?:[İiI]zin verilen uygulamada,? )?([\p{L}\p{N} _-]{1,80}) (?:adlı|isimli) pencereyi öne getir$/iu.exec(
      command,
    );
  if (named) return { title: named[1] };
  const match =
    /^(?:please )?bring ([\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+){0,3}) to (?:the )?front$/iu.exec(
      command,
    ) ??
    /^([\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+){0,3}?)(?:['’][yn]?[ıiuü])? (?:uygulamasını |penceresini )?öne getir$/iu.exec(
      command,
    );
  const app = match?.[1];
  return app &&
    app.length <= 80 &&
    !/(?:^| )(it|this|that|me|them|onu|bunu|şunu|beni|pencereyi|uygulamayı|and|or|then|not|if|window|ve|veya|sonra|değil|eğer)(?: |$)/iu.test(
      app,
    )
    ? { app }
    : undefined;
}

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

/** Run consecutive, separately authorized desktop calls without returning UI trees to the model. */
export async function focusVoiceWindow(
  args: Record<string, unknown>,
  run: Run,
  current: () => boolean,
  advise?: (app: string, allowed: string[]) => Promise<string | undefined>,
) {
  const requested = typeof args.app === "string" ? args.app.trim() : "";
  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (
    (!requested && !title) ||
    requested.length > 200 ||
    title.length > 200 ||
    (args.title !== undefined && !title) ||
    (args.app !== undefined && !requested) ||
    Object.keys(args).some((k) => k !== "app" && k !== "title")
  )
    throw new Error("Specify an app or window title for focus.");
  const call = async (action: string, input: Record<string, unknown> = {}) => {
    if (!current()) throw new Error("The spoken request is no longer active.");
    const requestId = newRequestId();
    const response = (await run({
      family: "conversation",
      action,
      requestId,
      input: action === "desktop.act" ? { ...input, requestId } : input,
    })) as DesktopControlResponse & { allowedApps?: string[]; error?: string };
    if (response?.error) throw new Error(response.error);
    return response;
  };
  const { status, allowedApps = [] } = await call("desktop.status");
  if (!status?.capabilities?.ready || !status.capabilities.physicalInputEnabled)
    throw new Error(status?.message || "Window focus requires Computer use and physical input.");
  const matches = requested
    ? allowedApps.filter((name) => voiceAppKey(name) === voiceAppKey(requested))
    : allowedApps;
  if (matches.length > 1 || (!requested && matches.length !== 1))
    throw new Error("Specify the app name as well as the window title.");
  const alias = !matches.length && current() ? await advise?.(requested, allowedApps) : undefined;
  const app = matches[0] ?? (alias && allowedApps.includes(alias) ? alias : requested);
  const { windows = [] } = await call("desktop.windows.list", { app });
  const candidates = matchingVoiceWindows(windows, title);
  let selected = candidates[0];
  if (!selected || (title && candidates.length !== 1))
    throw new Error("No unique matching window was found. No input was sent.");
  if (!title && candidates.length > 1 && current()) {
    // App-only focus may use any app window, but should keep the owner's current document.
    const front = candidates.find((w) => w.foreground);
    if (front) selected = front;
    else if (candidates.every((w) => w.pid && w.app)) {
      const foreground = await readVoiceForeground(call).catch(() => undefined);
      if (foreground)
        selected = candidates.find((w) => matchesForeground(w, foreground)) ?? selected;
    }
  }
  const { snapshot } = await call("desktop.snapshot", {
    app,
    windowId: selected.id,
    maxChars: 1000,
  });
  if (!snapshot || snapshot.windowId !== selected.id || snapshot.app !== app)
    throw new Error("The selected desktop window changed.");
  // agent-desktop may expose the first usable ref on a child. Focus binds to the window.
  const { snapshotId } = snapshot;
  let ref: string | undefined;
  for (const line of snapshot.treeJson.split("\n")) {
    if (!line.trim()) continue;
    const value: unknown = JSON.parse(line)?.ref_id;
    if (typeof value === "string" && value.startsWith(`@${snapshotId}:`)) {
      ref = value;
      break;
    }
  }
  if (!ref) throw new Error("No current window reference is available.");
  const { operation } = await call("desktop.act", {
    snapshotId,
    ref,
    action: "focus-window",
    headed: true,
  });
  if (operation?.ok && operation.delivery === "delivered_verified")
    return { status: "completed", focused: true };
  return {
    status: operation?.delivery === "not_delivered" ? "failed" : "uncertain",
    error: operation?.errorCode ?? "Window focus was not confirmed. Do not repeat the action.",
  };
}
