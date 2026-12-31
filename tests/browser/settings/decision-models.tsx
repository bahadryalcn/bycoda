import { createRoot } from "react-dom/client";
import { DecisionModelsSettings } from "../../../src/features/decision-models/ui/DecisionModelsSettings";
import type { DecisionModelsClient } from "../../../src/features/decision-models/model/decisionModelsClient";
import type {
  DecisionRouting,
  DecisionSource,
  DiscoveryCandidate,
} from "../../../src/features/decision-models/model/decisionTypes";
import { setLanguagePreference } from "../../../src/shared/i18n";
import {
  applyThemePreference,
  saveThemePreference,
} from "../../../src/features/settings/model/appearance";
import "../../../src/styles/index.css";

// Synthetic decision-model data. `?state=` picks one screen state:
// ready (default), loading, empty, error (every read fails, Host offline), routing-error,
// long (long names and paths), custom (saved routes), remote (another Host), incomplete (partial scan).
const search = new URLSearchParams(location.search);
const state = search.get("state") ?? "ready";

const source = (id: string, name: string, patch: Partial<DecisionSource> = {}): DecisionSource => ({
  id,
  name,
  model: name,
  kind: "local",
  adapter: "systemone",
  endpoint: "http://127.0.0.1:8769/v1/systemone",
  status: "ready",
  ...patch,
});
const longName = "shop-classifier-with-a-very-long-model-name-q4-k-m-instruct-v2-final-release";
const sources: DecisionSource[] =
  state === "empty" || state === "loading"
    ? []
    : state === "long"
      ? [source("s1", longName), source("s2", "shop-small")]
      : [source("s1", "shop-small"), source("s2", "shop-large")];
const found: DiscoveryCandidate[] =
  state === "empty"
    ? []
    : [
        {
          id: "f1",
          kind: "model_file",
          label: state === "long" ? `${longName}.gguf` : "shop-medium.gguf",
          detail: `C:\\fixture\\models\\${state === "long" ? "a\\very\\deep\\folder\\tree\\" : ""}shop-medium.gguf`,
          verified: false,
        } as DiscoveryCandidate,
      ];
if (state === "many") {
  for (let index = 1; index <= 15; index++) {
    sources.push(source(`local-${index}`, `local-model-${index}`));
    found.push({
      ...found[0]!,
      id: `file-${index}`,
      label: `model-${index}.gguf`,
      detail: `/models/model-${index}.gguf`,
    });
  }
}
const persistedRoute =
  state === "unassigned" ? sessionStorage.getItem("fixture-unassigned-routing") : null;
let routing: DecisionRouting = persistedRoute
  ? JSON.parse(persistedRoute)
  : state === "unassigned"
    ? {
        screen_state: { sourceIds: [], threshold: 0.85 },
        sentiment: { sourceIds: ["s2"], threshold: 0 },
      }
    : state === "many"
      ? {
          screen_state: { sourceIds: sources.slice(0, 16).map((item) => item.id), threshold: 0.85 },
        }
      : state === "custom"
        ? { sentiment: { sourceIds: ["s1"], threshold: 0.9 } }
        : {};

const never = () => new Promise<never>(() => undefined);
const fail = () => Promise.reject(new Error("Host is offline"));
const read = <T,>(value: T) => (state === "loading" ? never() : Promise.resolve(value));
const readOrFail = <T,>(value: T) => (state === "error" ? fail() : read(value));

const client = {
  sources: {
    list: () => readOrFail({ sources }),
    add: never,
    update: never,
    remove: never,
    test: async (params: { id: string }) => ({ sourceId: params.id, ok: true, durationMs: 12 }),
    evaluate: never,
  },
  discovery: {
    scan: () => readOrFail({ found }),
    cancel: async () => ({ cancelled: true }),
    results: () =>
      readOrFail({ found, scannedAt: 1, ...(state === "incomplete" ? { incomplete: true } : {}) }),
    settings: {
      get: async () => ({ extraPorts: [], extraFolders: [] }),
      set: async () => ({ extraPorts: [], extraFolders: [] }),
    },
  },
  local: {},
  routing: {
    get: () =>
      state === "routing-error"
        ? fail()
        : readOrFail({ routing, localOnlyPersonalData: state === "custom" }),
    set: async (params: { routing?: DecisionRouting; localOnlyPersonalData?: boolean }) => {
      routing = params.routing ?? routing;
      if (state === "unassigned")
        sessionStorage.setItem("fixture-unassigned-routing", JSON.stringify(routing));
      return { routing, localOnlyPersonalData: params.localOnlyPersonalData ?? state === "custom" };
    },
  },
  manual: {},
  catalog: { get: () => readOrFail({ version: 1, entries: [] }) },
  decide: never,
} as unknown as DecisionModelsClient;

const theme = search.get("theme") === "light" ? "light" : "dark";
saveThemePreference(theme);
applyThemePreference(theme);
await setLanguagePreference("en");
createRoot(document.getElementById("root")!).render(
  <main
    className="bycoda-settings-workbench"
    style={{ padding: 16, maxWidth: 1032, marginInline: "auto" }}
  >
    <div className="bycoda-settings-form settings-topics">
      <DecisionModelsSettings
        client={client}
        hostId="fixture"
        hostName={state === "remote" ? "shop-server" : undefined}
        remote={state === "remote"}
      />
    </div>
  </main>,
);
