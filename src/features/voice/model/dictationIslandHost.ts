import { invoke } from "@tauri-apps/api/core";
import { copyText } from "../../../platform/tauri/clipboard";
import { listenWindow } from "../../../platform/tauri/listenWindow";
import { t } from "../../../shared/i18n/core";
import { errorText } from "../../../shared/lib/errors";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { activeDictations, subscribeDictations, type ActiveDictation } from "./dictationActivity";
import {
  ISLAND_ACTION,
  islandVisible,
  onIslandError,
  type IslandAction,
  type IslandView,
} from "./dictationIsland";
import { registerExternalDictationTarget } from "./dictationShortcut";
import { externalDictation, type ExternalResult } from "./externalDictation";
import { loadVoiceSettings, subscribeVoiceSettings } from "./voiceSettings";

export function needsIsland(run: ActiveDictation, always: boolean, focused: boolean) {
  return always || !focused || !run.visible;
}

// Lives in the workspace, including while it is parked in the tray. The island is a view only.
export function mountDictationIsland() {
  let active: ActiveDictation | undefined;
  let view: IslandView | undefined;
  let external: ReturnType<typeof externalDictation> | undefined;
  let pending = "";
  let problem = "";
  let started = 0;
  let id = "";
  let disposed = false;
  let prepared = false;
  let ready = false;
  let startup: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  let copying = false;
  const sessionTitle = () =>
    active?.title || (active?.sessionId ? t("Untitled session") : t("Dictation"));
  const interruptHiddenCapture = () => {
    if (!active || !view || (active.visible && document.hasFocus() && !document.hidden)) return;
    if (active.cancel) active.cancel();
    else void Promise.resolve(active.stop()).catch(() => {});
  };
  const publish = (next?: IslandView, prepare = false) => {
    const previous = view;
    if (!next && !previous && !prepare) return;
    view = next;
    islandVisible(!!next);
    // A window may be created successfully even though its page failed to load.
    if (!next || !active || ready) {
      clearTimeout(startup);
      startup = undefined;
    } else if (!startup) {
      startup = setTimeout(() => {
        startup = undefined;
        if (!ready) interruptHiddenCapture();
      }, 5000);
    }
    const bottom = loadVoiceSettings().dictationIslandPosition === "bottom";
    queue = queue
      .then(async () => {
        if (view !== next && !prepare) return;
        await invoke("dictation_island_update", { view: next ?? null, bottom, prepare });
      })
      .catch((error: unknown) => {
        prepared = false;
        if (view === next) interruptHiddenCapture();
        console.warn("Dictation indicator unavailable", error);
      });
  };

  const result = ({ text, error, inserted }: ExternalResult) => {
    if (disposed) return;
    pending = text;
    publish({
      id: crypto.randomUUID(),
      started: Date.now(),
      title: error
        ? t("Dictation stopped")
        : inserted
          ? t("Done")
          : text
            ? t("Dictation is ready")
            : t("Dictation stopped"),
      detail: error || (inserted ? t("Insert") : truncateGraphemes(text, 100)),
      canCopy: !!text && !inserted,
      state: error ? "error" : text && !inserted ? "result" : "done",
    });
    if (inserted) pending = "";
  };

  const sync = () => {
    if (disposed) return;
    const settings = loadVoiceSettings();
    const runs = activeDictations();
    const run = runs[runs.length - 1];
    if (!run) {
      if (active) {
        const title = sessionTitle();
        active = undefined;
        if (pending && !external) result({ text: pending });
        else if (view && !external) {
          publish({
            id,
            title,
            started,
            state: problem ? "error" : "done",
            detail: problem || t("Dictation stopped"),
          });
        }
      }
      if (
        !prepared &&
        settings.dictationEnabled &&
        (settings.dictationGlobal || settings.dictationIsland === "always")
      ) {
        prepared = true;
        publish(view, true);
      }
      if (!settings.dictationEnabled) {
        pending = "";
        publish();
      }
      return;
    }
    if (!active || active.sessionId !== run.sessionId) {
      id = crypto.randomUUID();
      started = Date.now();
      problem = "";
    }
    active = run;
    publish(
      needsIsland(
        run,
        settings.dictationIsland === "always",
        document.hasFocus() && !document.hidden,
      )
        ? { id, started, title: sessionTitle(), state: run.state, canCancel: !!run.cancel }
        : undefined,
    );
  };

  const fail = (message: string) => {
    if (active) problem = message;
    else if (!document.hasFocus() || document.hidden || view)
      result({ text: pending, error: message });
  };
  const unregister = registerExternalDictationTarget({
    ready: () => {
      const settings = loadVoiceSettings();
      return settings.dictationEnabled && settings.dictationGlobal && !external;
    },
    start: () => {
      if (pending) {
        result({ text: pending });
        return;
      }
      if (external || active) return;
      external = externalDictation(loadVoiceSettings(), (outcome) => {
        external = undefined;
        result(outcome);
      });
      void external.start().catch((error: unknown) => {
        external?.cancel();
        fail(errorText(error));
      });
    },
    error: fail,
  });

  const control = async (action: IslandAction | "ready" | "closed", token: string) => {
    if (disposed) return;
    if (action === "ready") {
      ready = true;
      if (view) publish(view);
      return;
    }
    if (action === "closed") {
      prepared = false;
      ready = false;
      interruptHiddenCapture();
      return;
    }
    if (!view || token !== view.id) return;
    if (active) {
      if (action === "stop") await (active.finishFromKey ?? active.stop)();
      if (action === "cancel") active.cancel?.();
    } else if (action === "dismiss") {
      pending = "";
      publish();
    } else if (action === "copy" && pending && !copying) {
      copying = true;
      try {
        await copyText(pending);
        if (view?.id !== token) return;
        pending = "";
        publish({
          id: crypto.randomUUID(),
          started: Date.now(),
          title: t("Copied"),
          state: "done",
        });
      } catch {
        if (view?.id === token) result({ text: pending, error: t("Could not copy. Try again.") });
      } finally {
        copying = false;
      }
    }
  };
  const release = listenWindow<[Parameters<typeof control>[0], string]>(
    ISLAND_ACTION,
    ({ payload }) => {
      void control(...payload).catch((error: unknown) => fail(errorText(error)));
    },
  );
  const unsubscribe = subscribeDictations(sync);
  const preferences = subscribeVoiceSettings(() => {
    if (!loadVoiceSettings().dictationEnabled || !loadVoiceSettings().dictationGlobal)
      external?.cancel();
    sync();
  });
  onIslandError(fail);
  window.addEventListener("blur", sync);
  window.addEventListener("focus", sync);
  document.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    disposed = true;
    clearTimeout(startup);
    release();
    unsubscribe();
    preferences();
    unregister();
    external?.cancel();
    onIslandError(undefined);
    window.removeEventListener("blur", sync);
    window.removeEventListener("focus", sync);
    document.removeEventListener("visibilitychange", sync);
    publish();
  };
}
