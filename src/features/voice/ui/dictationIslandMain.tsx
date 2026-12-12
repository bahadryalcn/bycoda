import { invoke } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { listenWindow, listenWindowAsync } from "../../../platform/tauri/listenWindow";
import { languageReady } from "../../../shared/i18n";
import { installNativeContextMenuGuard } from "../../../shared/lib/nativeContextMenu";
import { bootSecondaryWindowAppearance } from "../../settings/public/secondaryWindowAppearance";
import {
  ISLAND_LEVEL,
  ISLAND_STATUS,
  type IslandAction,
  type IslandView,
} from "../model/dictationIsland";
import { DictationIsland } from "./DictationIsland";
import "../../../styles/index.css";

installNativeContextMenuGuard();
bootSecondaryWindowAppearance();
const root = createRoot(document.getElementById("root")!);
const subscribeLevel = (listener: (level: number) => void) =>
  listenWindow<number>(ISLAND_LEVEL, ({ payload }) => listener(payload));
const control = (action: IslandAction | "ready", id: string) =>
  invoke("dictation_island_action", { action, id }).catch((error: unknown) => {
    console.warn("Dictation control unavailable", error);
  });
let timer: ReturnType<typeof setTimeout> | undefined;

async function mount() {
  await languageReady.catch(() => {});
  await listenWindowAsync<IslandView | null>(ISLAND_STATUS, ({ payload }) => {
    clearTimeout(timer);
    if (!payload) return root.render(null);
    const action = (name: IslandAction) => {
      void control(name, payload.id);
    };
    root.render(
      <DictationIsland
        key={payload.id}
        view={payload}
        action={action}
        subscribeLevel={subscribeLevel}
      />,
    );
    if (payload.state === "done") timer = setTimeout(() => action("dismiss"), 1100);
  });
  await control("ready", "");
}
void mount().catch((error: unknown) => console.warn("Dictation window unavailable", error));
