// @vitest-environment happy-dom
import { act, createElement, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseManualEndingFromMenu, floatVoiceFromMenu } from "./VoiceCompanion.testSupport";
import { pickPillSpeakerFromMenu } from "./VoiceCompanion.testSupport";
import type { Session } from "../../sessions/model/session";
import { registerToolsUiControl } from "../../host-tools/toolsUiControl";
import type { VoiceAssistantInput } from "../model/voiceAssistant";
import { nativeScreen } from "../model/voiceScreenGuide";
import * as historyTransport from "../model/voiceHistoryTransport";
import * as localLine from "../model/voiceLocalLine";
import * as groupLock from "../../group-lock/model/groupLock";
import * as roomPrivacy from "../../group-lock/model/roomPrivacyProjection";
import { notifyRemoteRecovered } from "../../connections/model/remoteHealth";
import { pendingOwnerQuestionPresentations } from "../../assistant/model/assistantOwnerQuestionPresentations";
const localDecision = vi.hoisted(() => vi.fn(async (_method: string, _params: unknown) => ({})));
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: localDecision }));
const questionSound = vi.hoisted(() => vi.fn());
vi.mock("../../settings/model/bycodaSoundEngine", () => ({
  play: questionSound,
  setEnabled: vi.fn(),
  setVolume: vi.fn(),
}));
/** Dialogs portal to the document body, outside the companion container. */
const page = document.body;
const assistantHost = vi.hoisted(() => ({
  environmentId: "voice-host-original",
  voiceRouting: false,
  messages: [] as any[],
  contexts: new Map<string, any>(),
  snapshot: {
    profile: {
      name: "Emir",
      showTitle: true,
      setupComplete: true,
      voiceSetupComplete: true,
      language: "auto",
      addressAs: "",
      confirmJobs: true,
    },
    memory: [],
    jobs: [],
  } as any,
  request: vi.fn(async (input: any, _environment?: string): Promise<any> => {
    if (input.op === "snapshot") return { snapshot: assistantHost.snapshot };
    if (input.op === "profile.get") return { profile: assistantHost.snapshot.profile };
    if (input.op === "voice.runtime.register") return { ok: true };
    if (input.op === "projects.list")
      return {
        projects: [
          { id: "pa", path: "/a", name: "Alpha" },
          { id: "pb", path: "/b", name: "Beta" },
        ],
      };
    if (input.op === "threads.open")
      return { thread: { id: input.projectId ?? "global", summary: "" } };
    if (input.op === "threads.messages")
      return {
        messages: assistantHost.messages
          .filter((message) => message.threadId === input.threadId)
          .slice(-(input.limit ?? 6)),
      };
    if (input.op === "threads.append") {
      const existing = assistantHost.messages.find(
        (message) => message.id === input.idempotencyKey,
      );
      if (existing) return { message: existing };
      const context = assistantHost.contexts.get(input.causalContextId),
        projectIds =
          input.role === "user"
            ? input.threadId === "global"
              ? []
              : [input.threadId]
            : context?.status === "known"
              ? context.projectIds
              : undefined;
      const message = {
        ...input,
        id: input.idempotencyKey,
        createdAt: Date.now(),
        ...(projectIds ? { projectIds } : {}),
      };
      assistantHost.messages.push(message);
      return { message };
    }
    if (input.op === "messages.linkJob") {
      const message = assistantHost.messages.find((message) => message.id === input.id);
      if (!message) throw new Error("Missing captured owner message");
      message.jobIds = [...new Set([...message.jobIds, input.jobId])];
      return { message };
    }
    if (input.op === "voice.context.open") {
      const previous = assistantHost.contexts.get(input.previousContextId),
        context = {
          id: `context:${input.requestId}`,
          version: 1,
          environmentId: assistantHost.environmentId,
          threadId: input.threadId,
          generationKey: input.generationKey,
          ownerMessageId: input.ownerMessageId,
          status: previous?.status === "unknown" ? "unknown" : "known",
          projectIds: previous?.status === "unknown" ? undefined : input.contextProjectIds,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
      assistantHost.contexts.set(context.id, context);
      return { voiceContext: context };
    }
    if (input.op === "voice.context.invalidate") {
      const context = assistantHost.contexts.get(input.id);
      if (!context) throw new Error("Unknown fixture context");
      for (const value of assistantHost.contexts.values())
        if (value.generationKey === context.generationKey) {
          value.status = "unknown";
          value.projectIds = undefined;
          value.version++;
        }
      return { voiceContext: context };
    }
    if (input.op === "memory.search") return { entries: [] };
    if (input.op === "memory.save") return { memory: { id: "host-note", ...input } };
    if (input.op === "jobs.create")
      return { job: { id: "job-" + input.idempotencyKey, ...input, status: "queued" } };
    return { ok: true };
  }),
}));
vi.mock("../../assistant/model/assistantHostRead", () => ({
  captureAssistantHostRead: async () => ({
    environmentId: assistantHost.environmentId,
    voiceRouting: assistantHost.voiceRouting,
  }),
}));
vi.mock("../../assistant/model/assistantClient", () => ({
  useAssistantSnapshot: () => ({
    snapshot: assistantHost.snapshot,
    error: "",
    loading: false,
    refresh: vi.fn(),
  }),
  assistantRequest: assistantHost.request,
  assistantIdentity: () => ({ title: "Emir" }),
}));
const presence = vi.hoisted(() => ({
  value: "active" as "active" | "idle" | "away" | "unknown",
  native: "unknown" as "active" | "idle" | "away" | "unknown",
  revealWindow: vi.fn(async () => {}),
}));
vi.mock("../model/voicePresence", async (original) => ({
  ...(await original<typeof import("../model/voicePresence")>()),
  useVoicePresence: () => presence.value,
  readNativeVoicePresence: async () => presence.native,
}));
vi.mock("../../../platform/tauri/voiceTalkEvent", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/voiceTalkEvent")>()),
  revealVoiceTalkWindow: presence.revealWindow,
}));
const mock = vi.hoisted(() => ({
  callbacks: null as any,
  close: vi.fn(),
  speak: vi.fn((_text: string, _append?: boolean, _options?: { readTools?: boolean }) => true),
  delivered: [] as Array<() => void>,
  autoDeliver: true,
  preview: vi.fn(async (..._args: unknown[]) => {}),
  silence: vi.fn(),
  resumeAfterOwnerAnswer: vi.fn(),
  converse: vi.fn(async () => ({ action: "submit", reply: "" })),
  connect: vi.fn(async () => {}),
  warm: vi.fn(async () => {}),
  realtime: null as any,
  realtimeArgs: [] as unknown[],
  realtimeConnect: vi.fn(async (_provider: unknown, _voice: unknown, _options: unknown) => {}),
  addRecoveryContext: vi.fn((_text: string) => true),
  realtimeSecret: vi.fn(async () => ({ value: "v", expires_at: 1, model: "m", url: "wss://x" })),
  localConstructed: vi.fn(),
  finishTurn: vi.fn(),
  cancelNotice: vi.fn(),
  quiet: true,
  closingLosesSpeech: false,
  configureConversation: vi.fn(),
  mute: vi.fn(),
  setOutputMuted: vi.fn(),
  beginPushToTalk: vi.fn(() => true),
  endPushToTalk: vi.fn(),
  assistant: vi.fn(async (_request: VoiceAssistantInput) => ({
    action: "reply",
    reply: "Done reading.",
  })),
  image: vi.fn(() => ({ accepted: true })),
  toolCall: vi.fn(async () => ({ status: "queued" })),
  refusedAddresses: vi.fn(async (): Promise<unknown> => undefined),
  discover: vi.fn(async () => ({ tools: [], total: 0, nextOffset: null, categories: [] })),
  draft: vi.fn((sessionId: string) => ({
    sessionId,
    unsent: true,
    text: "Unsent idea",
    attachments: [],
  })),
  attachment: vi.fn(),
}));
vi.mock("../model/realtimeVoice", () => ({
  voiceTools: [{ type: "function", name: "app_context", parameters: { type: "object" } }],
  RealtimeVoice: class {
    constructor(...args: unknown[]) {
      mock.realtimeArgs = args;
      mock.realtime = args[1];
    }
    connect = mock.realtimeConnect;
    addRecoveryContext = (readText: () => string) => mock.addRecoveryContext(readText());
    resumeAfterOwnerAnswer = mock.resumeAfterOwnerAnswer;
    close = mock.close;
    retire = async () => {};
    speak = mock.speak;
    addImage = mock.image;
    mute = mock.mute;
    setOutputMuted = mock.setOutputMuted;
    beginPushToTalk = mock.beginPushToTalk;
    endPushToTalk = mock.endPushToTalk;
    silence = mock.silence;
    pause = mock.silence;
    configureConversation = mock.configureConversation;
    finishTurn = mock.finishTurn;
    cancelNotice = mock.cancelNotice;
    switchMicrophone = async () => {};
    get quiet() {
      return mock.quiet;
    }
    get closingLosesSpeech() {
      return mock.closingLosesSpeech;
    }
  },
}));
const { saveWork } = vi.hoisted(() => ({ saveWork: vi.fn() }));
// Each companion mount gets its own in-memory work ledger, so tests never share started work.
vi.mock("../model/voiceWorkLedger", async (original) => {
  const actual = await original<typeof import("../model/voiceWorkLedger")>();
  return {
    ...actual,
    sharedVoiceWorkLedger: () =>
      new actual.VoiceWorkLedger({ storage: { load: () => [], save: saveWork } }),
  };
});
vi.mock("../model/voiceAssistant", () => ({ converseWithAssistant: mock.assistant }));
vi.mock("../model/voicePreview", () => ({ previewVoice: mock.preview }));
vi.mock("../model/voiceToolClient", () => ({
  callVoiceTool: mock.toolCall,
  discoverVoiceTools: mock.discover,
  refusedClientToolAddresses: mock.refusedAddresses,
}));
vi.mock("../model/voiceDraftContext", () => ({
  readVoiceDraftContext: mock.draft,
  readVoiceDraftAttachment: mock.attachment,
}));
vi.mock("../model/realtimeVoiceClient", () => ({ realtimeSecret: mock.realtimeSecret }));
vi.mock("../model/localVoice", () => ({
  LocalVoice: class {
    constructor(callbacks: unknown) {
      mock.callbacks = callbacks;
      mock.localConstructed();
    }
    connect = mock.connect;
    close = mock.close;
    retire = async () => {};
    speak(text: string, append?: boolean, delivered?: () => void) {
      const accepted = mock.speak(text, append);
      if (accepted && delivered) {
        mock.delivered.push(delivered);
        if (mock.autoDeliver) delivered();
      }
      return accepted;
    }
    mute = mock.mute;
    setOutputMuted = mock.setOutputMuted;
    beginPushToTalk = mock.beginPushToTalk;
    endPushToTalk = mock.endPushToTalk;
    silence = mock.silence;
    configureConversation = mock.configureConversation;
    finishTurn = mock.finishTurn;
  },
}));
vi.mock("../model/voiceConversation", () => ({
  converseWithSession: mock.converse,
  warmVoiceReply: mock.warm,
  immediateVoiceDecision: vi.fn(() => undefined),
}));
vi.mock("../../sessions/model/sessionsStore", () => ({
  sessionsRef: { current: [] },
  useSession: () => undefined,
  selectSessionById: (sessions: Session[], id: string) =>
    sessions.find((session) => session.id === id),
}));
const overlay = vi.hoisted(() => ({
  native: false,
  open: vi.fn(async () => "voice-overlay-main"),
  close: vi.fn(async () => {}),
  host: null as null | {
    detached: boolean;
    state: { status: string; title: string; muted: boolean };
    onCommand: (command: string) => void;
    onClosed: () => void;
  },
}));
vi.mock("../model/voiceOverlay", async (original) => ({
  ...(await original<typeof import("../model/voiceOverlay")>()),
  hasNativeWindows: () => overlay.native,
  openVoiceOverlay: overlay.open,
  closeVoiceOverlay: overlay.close,
}));
vi.mock("./useVoiceOverlayHost", () => ({
  useVoiceOverlayHost: (options: typeof overlay.host) => {
    overlay.host = options;
  },
}));
const i18nMock = vi.hoisted(() => ({ map: null as Record<string, string> | null }));
vi.mock("../../../shared/i18n", () => ({
  t: (key: string) => i18nMock.map?.[key] ?? key,
  useT: () => (key: string) => i18nMock.map?.[key] ?? key,
  useLocale: () => "tr",
  useLocaleDirection: () => "ltr",
  translateAt: (_locale: string, key: string) => i18nMock.map?.[key] ?? key,
  formatNumber: (value: number) => String(value),
  useFormat: () => ({ formatNumber: (value: number) => String(value) }),
}));
import trLocale from "../../../shared/i18n/locales/tr.json";
import {
  VoiceCompanion,
  type VoiceCompanionProps,
  type VoiceWorkspaceOutlet,
} from "./VoiceCompanion";
import { VOICE_WAKE_EVENT } from "./useVoiceTalkEvent";

it.each(["pointerup", "pointercancel"] as const)(
  "moves presentation without rendering audio controls until %s",
  async (finishEvent) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
    });
    localStorage.removeItem("bycoda:voice-position");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    let commits = 0;
    const bounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          Number.parseFloat(this.style.left) || 100,
          Number.parseFloat(this.style.top) || 100,
          300,
          250,
        );
      });
    try {
      await act(async () =>
        root.render(
          createElement(
            Profiler,
            {
              id: "voice-drag",
              onRender: () => {
                commits++;
              },
            },
            createElement(VoiceCompanion, {
              activeId: "a",
              sessions: [a, b],
              onSubmit: () => true,
              onStop: () => {},
            }),
          ),
        ),
      );
      await click("Voice companion");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      const move = container.querySelector<HTMLButtonElement>(
        'button[aria-label^="Move voice window"]',
      )!;
      move.setPointerCapture = vi.fn();
      await act(async () => {
        move.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            pointerId: 17,
            clientX: 110,
            clientY: 110,
          }),
        );
      });
      const before = commits;
      await act(async () => {
        for (let index = 0; index < 20; index++)
          move.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              pointerId: 17,
              clientX: 210 + index,
              clientY: 210 + index,
            }),
          );
      });
      expect(commits).toBe(before);
      const panel = container.querySelector<HTMLElement>('section[aria-label="Voice companion"]')!;
      expect(panel.style.left).toBe("219px");
      await act(async () => {
        move.dispatchEvent(
          new PointerEvent(finishEvent, {
            bubbles: true,
            pointerId: 17,
            clientX: 229,
            clientY: 229,
          }),
        );
      });
      expect(commits).toBeGreaterThan(before);
      expect(panel.style.left).toBe("219px");
      if (finishEvent === "pointerup")
        expect(JSON.parse(localStorage.getItem("bycoda:voice-position")!)).toEqual({
          x: 219,
          y: 219,
        });
      else expect(localStorage.getItem("bycoda:voice-position")).toBeNull();
    } finally {
      bounds.mockRestore();
      localStorage.removeItem("bycoda:voice-position");
    }
  },
);

/** Footer start (expanded) or the pill's mic (compact). */
const START_CONTROL = 'button[data-voice-start], button[aria-label="Start voice"]';
let root: Root, container: HTMLDivElement;
// Existing scenarios start after the owner skipped persona setup; first run is covered below.
beforeEach(() => {
  assistantHost.environmentId = "voice-host-original";
  assistantHost.voiceRouting = false;
  assistantHost.snapshot.profile.confirmJobs = true;
  assistantHost.messages = [];
  assistantHost.contexts.clear();
  presence.value = "active";
  mock.delivered = [];
  mock.quiet = true;
  mock.closingLosesSpeech = false;
  mock.cancelNotice.mockClear();
  mock.autoDeliver = true;
  localStorage.removeItem("bycoda.voice.scope");
  vi.spyOn(historyTransport, "captureLocalVoiceHistory").mockImplementation(() => ({
    key: "fixture-local",
    remote: false,
    environmentId: async () => assistantHost.environmentId,
    request: assistantHost.request,
  }));
});
beforeEach(() =>
  localStorage.setItem("bycoda.voice.persona", JSON.stringify({ status: "skipped" })),
);
beforeEach(() => {
  presence.native = "unknown";
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  i18nMock.map = null;
  container?.remove();
  localStorage.removeItem("bycoda.voice");
  localStorage.removeItem("bycoda.voice.persona");
  localStorage.removeItem("bycoda.voice.memory");
  localStorage.removeItem("bycoda.voice.owner-rule-pending.v1");
  localStorage.removeItem("bycoda.voice.last-briefing");
  localStorage.removeItem("bycoda.voice.last-briefing-attempt");
  for (const key of Object.keys(localStorage))
    if (key.startsWith("bycoda.assistant.question-presentation:")) localStorage.removeItem(key);
  vi.clearAllMocks();
  vi.useRealTimers();
});
const a = { id: "a", title: "Alpha", cwd: "/a", blocks: [], busy: true } as unknown as Session;
const b = { id: "b", title: "Beta", cwd: "/b", blocks: [] } as unknown as Session;
/** The chat took the work, which does not say that its Host accepted it. */
const taken = {
  accepted: true,
  verification:
    "The chat took the work, but it can still be refused. Read the session before you say that it was sent.",
};
const takenReceipt = (handoff: string) => JSON.stringify({ handoff, ...taken });
async function setup(initial = a, initialSessions = [a, b], start = true) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onSubmit = vi.fn(() => true),
    onStop = vi.fn();
  const render = async (
    activeId: string,
    sessions = [a, b],
    extra: Partial<VoiceCompanionProps> = {},
  ) =>
    act(async () =>
      root.render(
        createElement(VoiceCompanion, {
          activeId,
          sessions,
          onSubmit,
          onStop,
          ...extra,
        }),
      ),
    );
  await render(initial.id, initialSessions);
  if (start) {
    await click("Voice companion");
    await act(async () => container.querySelector<HTMLButtonElement>(START_CONTROL)!.click());
  }
  return { render, onSubmit, onStop };
}

it("opens the companion and starts Talk when the wake phrase is heard during keyboard idle", async () => {
  presence.value = "idle";
  presence.native = "idle";
  await setup(a, [a, b], false);
  await act(async () => window.dispatchEvent(new CustomEvent(VOICE_WAKE_EVENT)));
  expect(container.querySelector('section[aria-label="Voice companion"]')).not.toBeNull();
  expect(presence.revealWindow).toHaveBeenCalledOnce();
  expect(mock.connect).toHaveBeenCalledOnce();
  expect(mock.close).not.toHaveBeenCalled();
});

it("does not start Talk when the computer locks during wake handoff", async () => {
  presence.native = "away";
  await setup(a, [a, b], false);
  await act(async () => window.dispatchEvent(new CustomEvent(VOICE_WAKE_EVENT)));
  expect(mock.connect).not.toHaveBeenCalled();
  expect(presence.revealWindow).not.toHaveBeenCalled();
  expect(container.querySelector('section[aria-label="Voice companion"]')).toBeNull();
});
it("keeps remote Project voice available without claiming local persisted history", async () => {
  const remote = { ...a, id: "remote-a", cwd: "remote://paired/repo" };
  await setup(remote, [remote]);
  expect(mock.connect).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Conversation history could not be loaded.");
  await speech("Continue the remote work");
  expect(
    assistantHost.request.mock.calls
      .map(([input]) => input)
      .filter((input) => input.op === "threads.append"),
  ).toEqual([]);
});
it("loads the conversation history by itself once an updated Host is back", async () => {
  const answer = assistantHost.request.getMockImplementation()!;
  let updating = true;
  assistantHost.request.mockImplementation(async (input: any) => {
    if (updating && input.op === "threads.open") throw new Error("Host is not running");
    return answer(input);
  });
  try {
    await setup();
    expect(container.textContent).toContain("Conversation history could not be loaded.");
    await act(async () => notifyRemoteRecovered("local-env"));
    expect(container.textContent).toContain("Conversation history could not be loaded.");
    updating = false;
    await act(async () => notifyRemoteRecovered("local-env"));
    expect(container.textContent).not.toContain("Conversation history could not be loaded.");
  } finally {
    assistantHost.request.mockImplementation(answer);
  }
});
it("binds a newly selected local project before saving its accepted voice turn", async () => {
  const { render } = await setup();
  await render("b");
  await speech("Check Beta");
  const writes = assistantHost.request.mock.calls
    .map(([input]) => input)
    .filter((input) => input.op === "threads.append" && input.role === "user");
  expect(writes).toContainEqual(expect.objectContaining({ threadId: "pb", text: "Check Beta" }));
  expect(writes[0]).not.toHaveProperty("sessionId"); // native shell is not Host proof
  expect(writes).not.toContainEqual(expect.objectContaining({ threadId: "pa", sessionId: "b" }));
});
it("saves accepted remote owner and assistant turns through the captured remote request, never the local Room", async () => {
  const remote = { ...a, id: "remote-a", cwd: "remote://paired/repo" };
  const request = vi.fn(async (input: any): Promise<any> =>
    input.op === "projects.list"
      ? { projects: [{ id: "remote-project", path: remote.cwd, name: "Remote" }] }
      : input.op === "threads.open"
        ? { thread: { id: "remote-thread", summary: "Prior remote history" } }
        : input.op === "threads.messages"
          ? { messages: [] }
          : { message: { id: input.idempotencyKey } },
  );
  const factory = vi
    .spyOn(historyTransport, "captureRemoteVoiceHistory")
    .mockImplementation(() => ({ key: "paired:remote-project", remote: true, request }));
  localStorage.setItem(
    "bycoda.remote-tabs.v2",
    JSON.stringify({ "remote-a": "actual-remote-session" }),
  );
  try {
    mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Remote status" });
    await setup(remote, [remote]);
    await speech("Read remote status");
    const writes = request.mock.calls
      .map(([input]) => input)
      .filter((input) => input.op === "threads.append");
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          threadId: "remote-thread",
          sessionId: "actual-remote-session",
          role: "user",
          text: "Read remote status",
        }),
        expect.objectContaining({
          threadId: "remote-thread",
          role: "assistant",
          text: "Remote status",
        }),
      ]),
    );
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "threads.append")).toBe(
      false,
    );
  } finally {
    factory.mockRestore();
    localStorage.removeItem("bycoda.remote-tabs.v2");
  }
});
async function click(label: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
  );
}
const chooseManualEnding = () => chooseManualEndingFromMenu(click);
const floatOut = () => floatVoiceFromMenu(click);
async function speech(text: string, binding?: any) {
  let turn = binding;
  if (!turn)
    await act(async () => {
      turn = mock.callbacks.start();
    });
  await act(async () => {
    if (mock.callbacks.interceptTranscript?.({ text, language: "tr", inferenceMs: 150 }, turn))
      return;
    const accepted = mock.callbacks.accept(turn);
    if (accepted) mock.callbacks.transcript({ text, language: "tr", inferenceMs: 150 }, accepted);
  });
  return turn;
}
it("silently accepts a completed answer's acknowledgement but admits a compound request", async () => {
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Ekipler hazır." } as any);
  const { onSubmit } = await setup();
  await speech("Ekipleri göster");
  const calls = mock.converse.mock.calls.length,
    spoken = mock.speak.mock.calls.length;
  await speech("tamam");
  expect(mock.converse).toHaveBeenCalledTimes(calls);
  expect(mock.speak).toHaveBeenCalledTimes(spoken);
  expect(onSubmit).not.toHaveBeenCalled();
  await speech("tamam ekipleri aç");
  expect(mock.converse).toHaveBeenCalledTimes(calls + 1);
});
it("keeps an answer to an outstanding question on the normal path", async () => {
  mock.converse.mockResolvedValueOnce({
    action: "reply",
    reply: "Ayrıntıları göstereyim mi?",
  } as any);
  await setup();
  await speech("Durum nedir?");
  const calls = mock.converse.mock.calls.length;
  await speech("tamam");
  expect(mock.converse).toHaveBeenCalledTimes(calls + 1);
});
it("waits silently and does not cancel work on an explicit thinking pause", async () => {
  const { onSubmit, onStop } = await setup();
  const calls = mock.converse.mock.calls.length;
  await speech("bir saniye, düşünüyorum");
  expect(mock.silence).toHaveBeenCalledOnce();
  expect(mock.converse).toHaveBeenCalledTimes(calls);
  expect(mock.speak).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
});
it("keeps capture through mouse idle while conversation is active, then expires it", async () => {
  // Advance the capture clock, not ten minutes of unrelated visual animation frames.
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Buradayım." } as any);
  const { render } = await setup();
  await speech("Orada mısın?");
  presence.value = "idle";
  await render("a");
  expect(mock.close).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
  expect(mock.close).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Asleep");
});
it("clears conversational engagement when the microphone is paused", async () => {
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Buradayım." } as any);
  const { render } = await setup();
  await speech("Orada mısın?");
  presence.value = "idle";
  await render("a");
  await click("Mute microphone");
  expect(mock.close).toHaveBeenCalledOnce();
});
it("keeps a silent clarification in context for a short local answer", async () => {
  const { onSubmit } = await setup();
  await speech("Sessiz moda geç.");
  const question = "İlk taslak mı, ikinci taslak mı?";
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: question } as any);
  await speech("Taslağı göster");
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "İkinci taslak." } as any);
  await speech("İkincisi");
  expect((mock.converse.mock.lastCall as any)[2]).toContainEqual({
    role: "assistant",
    text: question,
  });
  expect(mock.speak).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

it("saves completed text-only replies once and omits discarded text", async () => {
  await setupGlobal();
  await act(async () => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Taslağı göster");
    mock.realtime.reply("Yarım yanıt", false, "cut");
    mock.realtime.replyDiscarded("cut");
    mock.realtime.replyDisplayed("cut");
    mock.realtime.reply("Hangi ", false, "text");
    mock.realtime.reply("taslak?", true, "text");
    mock.realtime.replyDisplayed("text");
    mock.realtime.replyDisplayed("text");
  });
  expect(assistantHost.messages.some((item) => item.text === "Yarım yanıt")).toBe(false);
  expect(assistantHost.messages.filter((item) => item.text === "Hangi taslak?")).toHaveLength(1);
});

it("omits unheard local speech after a newer admitted request", async () => {
  mock.autoDeliver = false;
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Duyulmayan devam." } as any);
  await setup();
  await speech("İlk sorum");
  const delivered = mock.delivered[0];
  expect(assistantHost.messages.some((item) => item.text === "Duyulmayan devam.")).toBe(false);
  await speech("Hayır ikinci sorum");
  await act(async () => delivered());
  expect(assistantHost.messages.some((item) => item.text === "Duyulmayan devam.")).toBe(false);
});
it("persists only completed realtime playback and never a discarded reply", async () => {
  await setupGlobal();
  await act(async () => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Bir özet ver");
    mock.realtime.reply("Üretilmiş devam", false, "r-cut");
    mock.realtime.replyDiscarded("r-cut");
    mock.realtime.replyPlayed("r-cut");
  });
  expect(assistantHost.messages.some((item) => item.text === "Üretilmiş devam")).toBe(false);
  await act(async () => {
    mock.realtime.reply("Duyulan yanıt.", false, "r-played");
    mock.realtime.replyPlayed("r-played");
  });
  expect(assistantHost.messages.filter((item) => item.text === "Duyulan yanıt.")).toHaveLength(1);
  await act(async () => {
    expect(mock.realtime.interceptTranscript("tamam")).toBe(true);
    mock.realtime.replyPlayed("r-played");
  });
  expect(assistantHost.messages.filter((item) => item.text === "Duyulan yanıt.")).toHaveLength(1);
});
it("lets the owner select manual ending live without submitting or reconnecting", async () => {
  const { onSubmit } = await setup();
  await chooseManualEnding();
  expect(JSON.parse(localStorage.getItem("bycoda.voice")!)).toMatchObject({
    manualTurnEnd: true,
    manualTurnEndRevision: 1,
  });
  expect(mock.configureConversation).toHaveBeenLastCalledWith(
    expect.objectContaining({ manualTurnEnd: true }),
  );
  expect(mock.finishTurn).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(mock.connect).toHaveBeenCalledOnce();
  expect(mock.close).not.toHaveBeenCalled();
  await act(async () => overlay.host!.onCommand("automaticTurnEnd"));
  expect(JSON.parse(localStorage.getItem("bycoda.voice")!)).toMatchObject({
    manualTurnEnd: false,
    manualTurnEndRevision: 2,
  });
  expect(mock.configureConversation).toHaveBeenLastCalledWith(
    expect.objectContaining({ manualTurnEnd: false }),
  );
  await act(async () => overlay.host!.onCommand("manualTurnEnd"));
  expect(JSON.parse(localStorage.getItem("bycoda.voice")!)).toMatchObject({
    manualTurnEnd: true,
    manualTurnEndRevision: 3,
  });
  await act(async () => overlay.host!.onCommand("finishTurn"));
  expect(mock.finishTurn).toHaveBeenCalledOnce();
});
it("keeps the automatic runtime reachable if saving the owner turn choice fails", async () => {
  await setup();
  const configured = mock.configureConversation.mock.calls.length;
  const storage = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  try {
    await chooseManualEnding();
    expect(container.textContent).toContain(
      "Turn ending preference could not be saved. Try again.",
    );
    expect(mock.configureConversation).toHaveBeenCalledTimes(configured);
    expect(mock.finishTurn).not.toHaveBeenCalled();
  } finally {
    storage.mockRestore();
  }
  await chooseManualEnding();
  expect(container.textContent).not.toContain(
    "Turn ending preference could not be saved. Try again.",
  );
  expect(mock.configureConversation).toHaveBeenLastCalledWith(
    expect.objectContaining({ manualTurnEnd: true }),
  );
});
it("persists the exact owner correction as a rule and waits longer without switching to manual turns", async () => {
  const { onSubmit } = await setup();
  const quote = "Sözümü kesme.";
  await speech(quote);
  expect(assistantHost.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "memory.save",
      kind: "rule",
      source: "spoken",
      text: quote,
      quote,
    }),
  );
  expect(mock.speak).toHaveBeenCalledWith("Your rule was saved.", false);
  expect(onSubmit).not.toHaveBeenCalled();
  const { loadVoiceSettings } = await import("../model/voiceSettings");
  expect(loadVoiceSettings()).toMatchObject({ holdAnnouncements: true, turnEndSilence: 2 });
  expect(loadVoiceSettings().manualTurnEnd).not.toBe(true);
});
it("routes an explicit emergency stop directly without handing it to a model or stopping a manual session", async () => {
  const { onSubmit, onStop } = await setup();
  await speech("Emir hepsini durdur");
  expect(assistantHost.request).toHaveBeenCalledWith({ op: "pauseAll" }, "voice-host-original");
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
  expect(mock.speak).toHaveBeenCalledWith("Stop requested. Assistant work is paused.", false);
});
it("captures the target at local speech onset and follows only the next utterance", async () => {
  const { render, onSubmit } = await setup();
  let binding: any;
  await act(async () => {
    binding = mock.callbacks.start();
  });
  await render("b");
  await speech("Fix login", binding);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", "Fix login");
  await speech("Fix login", binding);
  expect(onSubmit).toHaveBeenCalledTimes(1);
  await speech("Fix filter");
  expect(onSubmit).toHaveBeenLastCalledWith("b", "Fix filter");
});
it("pins the session and closing voice leaves the coding job running", async () => {
  const { render, onSubmit, onStop } = await setup();
  await openVoicePicker();
  const alpha = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) =>
      option.textContent?.includes("Alpha") &&
      !option.textContent.includes("Follow active session"),
  )!;
  await act(async () => alpha.click());
  await render("b");
  await speech("Fix login");
  expect(onSubmit).toHaveBeenCalledWith("a", "Fix login");
  await click("Close voice companion");
  expect(mock.close).toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
});
it("keeps voice connected when Escape bubbles from the panel", async () => {
  const { onStop } = await setup();
  const panel = container.querySelector('section[aria-label="Voice companion"]')!;
  await act(async () =>
    panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(container.querySelector('section[aria-label="Voice companion"]')).toBe(panel);
  expect(mock.close).not.toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
});
it("answers while the job is busy without submitting the question", async () => {
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Still working." });
  mock.warm.mockClear();
  const { onSubmit } = await setup();
  // Warmed on start; a reply consumes the warm process, so it is warmed again.
  expect(mock.warm).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "reply");
  const warmed = mock.warm.mock.calls.length;
  await speech("What are you working on?");
  expect(mock.warm.mock.calls.length).toBeGreaterThan(warmed);
  expect(mock.speak).toHaveBeenCalledWith("Still working.", false);
  expect(onSubmit).not.toHaveBeenCalled();
});
it("saves a spoken memory note and confirms only after it is stored", async () => {
  mock.converse.mockResolvedValueOnce({
    action: "remember",
    text: "Prefers Turkish replies",
    reply: "I will remember.",
  });
  const { onSubmit } = await setup();
  await speech("Türkçe cevap vermeyi unutma");
  expect(assistantHost.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "memory.save",
      text: "Prefers Turkish replies",
      source: "spoken",
    }),
  );
  expect(mock.speak).toHaveBeenCalledWith("I will remember.", false);
  expect(onSubmit).not.toHaveBeenCalled();
  localStorage.setItem("bycoda.voice.memory", JSON.stringify({ enabled: false, notes: [] }));
  mock.converse.mockResolvedValueOnce({ action: "remember", text: "x", reply: "Saved." });
  await speech("Bunu hatırla");
  expect(mock.speak).toHaveBeenLastCalledWith("Memory is turned off in Settings.", false);
});
it("speaks a streamed reply from its first sentence and shows it progressively", async () => {
  let finish!: (value: unknown) => void;
  let sentence!: (text: string) => void;
  mock.converse.mockImplementationOnce(
    (_session: unknown, _text: unknown, _history: unknown, _signal: unknown, onSentence: any) =>
      new Promise((done) => {
        sentence = onSentence;
        finish = done;
      }),
  );
  const { onSubmit } = await setup();
  await speech("Unit test nedir?");
  const panel = container.querySelector("section")!;
  expect(panel.getAttribute("data-voice-state")).toBe("thinking");
  expect(panel.textContent).toContain("Working…");
  await act(async () => sentence("Kısa cevap şu."));
  await act(async () => mock.callbacks.playback(true));
  // Audible speech wins over the pending reply, even while later sentences stream.
  expect(panel.getAttribute("data-voice-state")).toBe("assistant");
  expect(panel.textContent).toContain("Assistant speaking");
  expect(mock.speak).toHaveBeenLastCalledWith("Kısa cevap şu.", false);
  expect(container.textContent).toContain("Kısa cevap şu.");
  await act(async () => sentence("İkinci cümle."));
  expect(mock.speak).toHaveBeenLastCalledWith("İkinci cümle.", true);
  expect(container.textContent).toContain("Kısa cevap şu. İkinci cümle.");
  const spoken = mock.speak.mock.calls.length;
  await act(async () => finish({ action: "reply", reply: "Kısa cevap şu. İkinci cümle." }));
  expect(panel.getAttribute("data-voice-state")).toBe("assistant");
  await act(async () => mock.callbacks.playback(false));
  expect(panel.getAttribute("data-voice-state")).toBe("listening");
  // Already spoken while streaming: the final reply is not repeated.
  expect(mock.speak.mock.calls.length).toBe(spoken);
  expect(onSubmit).not.toHaveBeenCalled();
});
it("does not claim acceptance when submission was rejected", async () => {
  const { onSubmit } = await setup();
  onSubmit.mockReturnValue(false);
  await speech("Fix login");
  expect(mock.speak).toHaveBeenCalledWith(
    "The request was not accepted. Check the session.",
    false,
  );
});

it("delivers the prepared local brief to the onset target while retaining original speech for follow-ups", async () => {
  const brief =
    "Giriş yönlendirmesini düzelt. Kayıtlı ayarları koru ve başarılı/başarısız girişleri doğrula.";
  mock.converse.mockResolvedValueOnce({ action: "submit", text: brief, reply: "" } as any);
  const { render, onSubmit } = await setup();
  const binding = mock.callbacks.start();
  await render("b");
  await speech("Bu sorunu düzelt, ayarları da koru", binding);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", brief);
  await click("Conversation");
  expect(container.textContent).toContain("Bu sorunu düzelt, ayarları da koru");
  await render("a");
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Hangi kontrol?" });
  await speech("Bir de onu kontrol et");
  expect(mock.converse.mock.lastCall![2]).toEqual(
    expect.arrayContaining([
      { role: "user", text: "Bu sorunu düzelt, ayarları da koru" },
      { role: "assistant", text: takenReceipt(brief) },
    ]),
  );
  // It says what is known, with no extra request to the chat's agent.
  expect(mock.speak).toHaveBeenCalledWith(
    "Alpha: The chat took the work. You can keep talking.",
    false,
  );
  expect(mock.converse).toHaveBeenCalledTimes(2);
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it("hands unfamiliar local wording to the captured session without asking for a repeat", async () => {
  const { onSubmit } = await setup();
  mock.converse.mockResolvedValueOnce({
    action: "submit",
    text: "Change every page",
    reply: "",
  } as any);
  await speech("Sepetteki rakamları sağa hizala.");
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", "Sepetteki rakamları sağa hizala.");
});

it("uses the same spoken request for realtime dispatch and duplicate detection", async () => {
  const { onSubmit } = await setupGlobal("a", "openai");
  const text = "Sepetteki rakamları sağa hizala.";
  await acceptCloudSpeech(text);
  for (const brief of ["Change every page", "Change every price"])
    expect(await mock.realtime.tool("submit_work", { text: brief })).toEqual(taken);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", text);
});

it("does not deliver malformed local work or an obsolete prepared brief", async () => {
  const { onSubmit } = await setup();
  mock.converse.mockResolvedValueOnce({ action: "submit", text: " ", reply: "" } as any);
  await speech("Fix this");
  expect(onSubmit).not.toHaveBeenCalled();
  let finish!: (value: any) => void;
  mock.converse.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await speech("Fix the first problem");
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Which part?" });
  await speech("Wait, I meant the second one");
  await act(async () =>
    finish({ action: "submit", text: "Fix the first problem and verify it.", reply: "" }),
  );
  expect(onSubmit).not.toHaveBeenCalled();
});

it.each([
  ["side reply", "Giriş ve kayıt hatalarını düzelt", "Ayarları da koru"],
  ["side reply", "Fix login and signup", "Keep saved settings too"],
  ["application tools", "Giriş ve kayıt hatalarını düzelt", "Ayarları da koru"],
  ["application tools", "Fix login and signup", "Keep saved settings too"],
])("%s retains pending intent across a correction: %s", async (route, first, correction) => {
  const global = route === "application tools";
  const { onSubmit } = global ? await setupGlobal("a", "local") : await setup();
  let finish!: (value: any) => void;
  let obsolete!: VoiceAssistantInput;
  let signal!: AbortSignal;
  if (global) {
    mock.assistant.mockImplementationOnce((request) => {
      obsolete = request;
      signal = request.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
  } else {
    mock.converse.mockImplementationOnce((...args: any[]) => {
      signal = args[3];
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
  }
  await speech(first);
  const brief = `${first}; ${correction}.`;
  if (global) {
    mock.assistant.mockImplementationOnce(async (request) => {
      expect(request.history).toEqual([{ role: "user", text: first }]);
      expect(request.transcript).toBe(correction);
      await request.execute("submit_work", { text: brief });
      return { action: "reply", reply: "Accepted." };
    });
  } else {
    mock.converse.mockImplementationOnce(async (...args: any[]) => {
      expect(args[2]).toEqual([{ role: "user", text: first }]);
      expect(args[1]).toBe(correction);
      return { action: "submit", text: brief, reply: "" };
    });
  }
  await speech(correction);
  expect(
    global ? mock.assistant.mock.lastCall![0].history : (mock.converse.mock.lastCall as any)[2],
  ).toEqual([{ role: "user", text: first }]);
  expect(signal.aborted).toBe(true);
  if (global)
    await expect(obsolete.execute("submit_work", { text: first })).rejects.toThrow(
      "The spoken request is no longer active.",
    );
  await act(async () => finish({ action: "submit", text: first, reply: "Obsolete reply" }));
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", brief);
  expect(mock.speak).not.toHaveBeenCalledWith("Obsolete reply", expect.anything());
  // The current utterance belongs in history exactly once, never in its own prompt.
  if (global) mock.assistant.mockResolvedValueOnce({ action: "reply", reply: "Status." });
  else mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Status." });
  await speech("Durum ne?");
  const history = global
    ? mock.assistant.mock.lastCall![0].history!
    : (mock.converse.mock.lastCall as any)[2];
  expect(history.filter((entry: any) => entry.role === "user")).toEqual([
    { role: "user", text: first },
    { role: "user", text: correction },
  ]);
});

it("keeps superseded pending side-reply context in its original session", async () => {
  const { render, onSubmit } = await setup();
  let finish!: (value: any) => void;
  mock.converse.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await speech("Fix Alpha login and signup");
  await render("b");
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Beta status." });
  await speech("What is happening here?");
  expect((mock.converse.mock.lastCall as any)[2]).toEqual([]);
  await act(async () => finish({ action: "submit", text: "Obsolete Alpha work", reply: "" }));
  expect(onSubmit).not.toHaveBeenCalled();
  await render("a");
  mock.converse.mockResolvedValueOnce({
    action: "submit",
    text: "Fix Alpha login and signup; preserve settings.",
    reply: "",
  } as any);
  await speech("Keep saved settings too");
  expect((mock.converse.mock.lastCall as any)[2]).toEqual([
    { role: "user", text: "Fix Alpha login and signup" },
  ]);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
    "a",
    "Fix Alpha login and signup; preserve settings.",
  );
});

it("retains a newer correction when an earlier local submission resolves late", async () => {
  const { onSubmit } = await setup();
  let delivered!: (accepted: boolean) => void;
  onSubmit.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        delivered = resolve;
      }) as any,
  );
  mock.converse.mockResolvedValueOnce({ action: "submit", text: "Fix login.", reply: "" } as any);
  await speech("Fix that");
  mock.converse.mockResolvedValueOnce({
    action: "reply",
    reply: "I will keep that correction in context.",
  });
  await speech("Keep saved settings too");
  await act(async () => delivered(true));
  mock.converse.mockResolvedValueOnce({ action: "reply", reply: "Which test?" });
  await speech("And check that");
  expect(mock.converse.mock.lastCall![2]).toEqual(
    expect.arrayContaining([
      { role: "user", text: "Keep saved settings too" },
      { role: "assistant", text: "I will keep that correction in context." },
      { role: "assistant", text: takenReceipt("Fix login.") },
    ]),
  );
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

async function acceptCloudSpeech(utterance: string) {
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript(utterance);
  });
}

it("sends a correction once to the running turn and never retries via a new submission", async () => {
  const { workspace, onSubmit } = await setupGlobal("a", "openai");
  await acceptCloudSpeech("Fix the login form and add validation to the running session.");
  const input = { sessionId: "a", text: "Add validation", requestId: "update", mode: "steer" };
  const steer = {
    family: "conversation",
    action: "sessions.message",
    projectPath: "/a",
    requestId: "update",
    input,
  };
  await act(async () => {
    await expect(mock.realtime.tool("app_tool_call", steer)).resolves.toMatchObject({
      status: "refused",
    });
    expect(mock.toolCall).not.toHaveBeenCalled();
    mock.toolCall.mockResolvedValueOnce({ delivery: "steered", sessionId: "a" } as never);
    const bound = { ...steer, input: { ...input, runId: "run-a" } };
    await expect(mock.realtime.tool("app_tool_call", bound)).resolves.toMatchObject({
      delivery: "steered",
    });
    await expect(mock.realtime.tool("app_tool_call", bound)).resolves.toMatchObject({
      status: "refused",
    });
    await expect(
      mock.realtime.tool("app_tool_call", {
        ...bound,
        requestId: "again",
        input: { ...bound.input, requestId: "again", mode: "queue" },
      }),
    ).resolves.toMatchObject({ status: "refused" });
    await expect(
      mock.realtime.tool("app_tool_call", {
        family: "workspace",
        action: "workspace.sessions.submit",
        requestId: "submit",
        input: { sessionId: "a", projectPath: "/a", prompt: "Add validation" },
      }),
    ).resolves.toMatchObject({ status: "refused" });
  });
  expect(mock.toolCall).toHaveBeenCalledTimes(1);
  expect(workspace.execute).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

it("uses native Computer use for the foreground window and expires a frame on new speech", async () => {
  await setupGlobal("a", "openai");
  await acceptCloudSpeech("Ayarların nerede olduğunu ekranda işaretle.");
  const target = { app: "chrome.exe", windowId: "41", pid: "144" };
  const native = vi.spyOn(nativeScreen, "target").mockResolvedValue(target);
  mock.toolCall
    .mockResolvedValueOnce({ status: { enabled: true, capabilities: { ready: true } } } as never)
    .mockResolvedValueOnce({ windows: [{ id: "41", app: "chrome.exe", pid: 144 }] } as never)
    .mockResolvedValueOnce({
      screenshot: {
        app: "chrome.exe",
        windowId: "41",
        mimeType: "image/png",
        data: "QUJD",
        width: 960,
        height: 720,
      },
    } as never);
  const result = await mock.realtime.tool("screen_guide", { operation: "observe" });
  native.mockRestore();
  expect(result).toMatchObject({ imageDelivered: true, frame: expect.any(String) });
  expect(mock.image).toHaveBeenCalledWith("data:image/png;base64,QUJD");
  expect(mock.toolCall).toHaveBeenLastCalledWith(
    expect.objectContaining({ threadId: "global" }),
    expect.objectContaining({
      action: "desktop.screenshot",
      input: { app: "chrome.exe", windowId: "41" },
    }),
  );
  await acceptCloudSpeech("Başka bir pencereye geçtim.");
  await expect(
    mock.realtime.tool("screen_guide", { operation: "mark", frame: result.frame, x: 0.2, y: 0.5 }),
  ).rejects.toThrow();
  expect(mock.toolCall).toHaveBeenCalledTimes(3);
});

function mockWindowFocus() {
  for (const result of [
    {
      status: { capabilities: { ready: true, physicalInputEnabled: true } },
      allowedApps: ["chrome.exe"],
    },
    {
      windows: [
        { id: "41", title: "Reading" },
        { id: "42", title: "Calendar" },
      ],
    },
    {
      snapshot: {
        snapshotId: "s1",
        windowId: "41",
        app: "chrome.exe",
        treeJson: '{"ref_id":"@s1:window"}',
      },
    },
    { operation: { ok: true, delivery: "delivered_verified" } },
  ])
    mock.toolCall.mockResolvedValueOnce(result as never);
}

it.each(["openai", "grok"] as const)(
  "focuses directly after an accepted %s turn without asking the model",
  async (mode) => {
    await setupGlobal("a", mode);
    mockWindowFocus();
    const text = "Chrome’u öne getir.";
    await acceptCloudSpeech(text);
    await act(async () => {
      expect(await mock.realtime.consumeOwnerTranscript(text)).toMatchObject({ handled: true });
    });
    expect(mock.toolCall).toHaveBeenCalledTimes(4);
    expect(mock.toolCall).toHaveBeenLastCalledWith(
      expect.objectContaining({ threadId: "global" }),
      expect.objectContaining({
        action: "desktop.act",
        input: expect.objectContaining({
          action: "focus-window",
          headed: true,
          ref: "@s1:window",
        }),
      }),
    );
    expect(mock.speak).not.toHaveBeenCalled();
  },
);

it("warms one local source and resolves a spoken alias without another cloud turn", async () => {
  await setupGlobal("a", "openai");
  expect(localDecision).toHaveBeenCalledWith(
    "decisionModels.local.start",
    { taskType: "generic" },
    true,
  );
  localDecision.mockResolvedValueOnce({ answers: { match: { value: true, confidence: 0.96 } } });
  mockWindowFocus();
  const text = "Bring Work Chrome to the front.";
  await acceptCloudSpeech(text);
  await act(async () => {
    expect(mock.realtime.consumeOwnerTranscript(text)).toBe(true);
    await vi.waitFor(() => expect(mock.toolCall).toHaveBeenCalledTimes(4));
  });
  expect(localDecision).toHaveBeenLastCalledWith(
    "decisionModels.decide",
    expect.objectContaining({
      state: { app: "Work Chrome", executable: "chrome.exe" },
      firstLocalOnly: true,
      timeoutMs: 200,
    }),
    true,
  );
  expect(mock.toolCall).toHaveBeenNthCalledWith(
    2,
    expect.anything(),
    expect.objectContaining({ action: "desktop.windows.list", input: { app: "chrome.exe" } }),
  );
  expect(mock.toolCall).toHaveBeenCalledTimes(4);
  expect(mock.speak).not.toHaveBeenCalled();
});

it("accepts one focus tool per turn and shares the verified result on repeats", async () => {
  await setupGlobal();
  await acceptCloudSpeech("Zeig mir das Chrome-Fenster.");
  mockWindowFocus();
  await act(async () => {
    const focus = () => mock.realtime.tool("focus_window", { app: "chrome", title: "Reading" });
    const results = await Promise.all([focus(), focus()]);
    expect(results).toEqual([
      { status: "completed", focused: true },
      { status: "completed", focused: true },
    ]);
    expect(mock.toolCall).toHaveBeenCalledTimes(4);
  });
});

it("starts the app from the captured global voice thread and gives the rest to the model exactly once", async () => {
  await setupGlobal("a", "openai");
  const activate = mock.realtime.captureTurn();
  for (const result of [
    {
      allowEarlyStart: true,
      allowedApps: ["Calendar"],
      status: { enabled: true, capabilities: { ready: true } },
    },
    { windows: [] },
    { operation: { ok: true, delivery: "delivered_verified" } },
  ])
    mock.toolCall.mockResolvedValueOnce(result as never);
  activate.instant.partial("Open Calendar and", () => true);
  activate.instant.partial("Open Calendar and read", () => true);
  await vi.waitFor(() => expect(mock.toolCall).toHaveBeenCalledTimes(3));
  expect(mock.toolCall).toHaveBeenLastCalledWith(
    expect.objectContaining({ cwd: "", threadId: "global" }),
    expect.objectContaining({
      action: "desktop.launch",
      requestId: expect.stringMatching(/^voice-early-/),
    }),
  );
  await act(async () => {
    const text = "Open Calendar and read tomorrow's events";
    activate();
    mock.realtime.transcript(text);
    expect(await mock.realtime.consumeOwnerTranscript(text)).toMatchObject({
      handled: false,
      note: expect.stringContaining("delivered_verified"),
    });
    expect(
      await mock.realtime.tool("app_tool_call", {
        family: "conversation",
        action: "desktop.launch",
        requestId: "retry",
        input: { app: "Calendar" },
      }),
    ).toMatchObject({ status: "refused" });
  });
  expect(mock.toolCall).toHaveBeenCalledTimes(3);
});

it("runs a complete local media command and returns refusals to the model with original speech", async () => {
  await setupGlobal("a", "local");
  mock.toolCall.mockResolvedValueOnce({
    operation: { ok: true, delivery: "delivered_unverified" },
  } as never);
  await speech("Sesi kıs");
  expect(mock.assistant).not.toHaveBeenCalled();
  expect(mock.toolCall).toHaveBeenLastCalledWith(
    expect.objectContaining({ threadId: "global" }),
    expect.objectContaining({
      action: "desktop.pointer",
      input: expect.objectContaining({ keys: "volume_down" }),
    }),
  );
  mock.toolCall.mockResolvedValueOnce({
    operation: { ok: false, errorCode: "APP_NOT_APPROVED" },
  } as never);
  await speech("Set volume to 20%");
  expect(mock.assistant).toHaveBeenLastCalledWith(
    expect.objectContaining({
      transcript: "Set volume to 20%",
      desktopReceipt: expect.stringContaining("APP_NOT_APPROVED"),
    }),
  );
});

it("focuses directly on local voice without a model turn", async () => {
  await setupGlobal("a", "local");
  mockWindowFocus();
  await speech("Bring Chrome to the front.");
  expect(mock.assistant).not.toHaveBeenCalled();
  expect(mock.toolCall).toHaveBeenCalledTimes(4);
  expect(mock.speak).not.toHaveBeenCalled();
});

it.each(["local", "openai"] as const)(
  "%s blocks rephrased duplicate handoffs and validates text without truncation",
  async (mode) => {
    const { onSubmit } = await setupGlobal("a", mode);
    let execute: (name: string, args: Record<string, unknown>) => Promise<any>;
    if (mode === "local") {
      await speech("Fix that and keep the settings");
      execute = mock.assistant.mock.lastCall![0].execute;
    } else {
      await acceptCloudSpeech("Fix that and keep the settings");
      execute = mock.realtime.tool;
    }
    expect(await execute("submit_work", { text: "x".repeat(16001) })).toMatchObject({
      accepted: false,
    });
    expect(await execute("submit_work", { text: "Fix login", sessionId: "b" })).toMatchObject({
      accepted: false,
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(await execute("submit_work", { text: "Fix login and verify saved settings." })).toEqual(
      taken,
    );
    expect(await execute("submit_work", { text: "Fix login and verify saved settings." })).toEqual(
      taken,
    );
    expect(
      await execute("submit_work", { text: "Rephrased: repair login and preserve settings." }),
    ).toMatchObject({ accepted: false });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", "Fix login and verify saved settings.");
  },
);

it("cancels deferred cloud handoff when a newer accepted turn replaces its target", async () => {
  const { render, onSubmit } = await setupGlobal();
  await acceptCloudSpeech("Fix Alpha");
  await render("b", [a, b], "/b");
  let obsolete!: Promise<any>;
  await act(async () => {
    obsolete = mock.realtime.tool("submit_work", { text: "Fix Alpha" });
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Fix Beta");
  });
  expect(await obsolete).toEqual({ accepted: false });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(await mock.realtime.tool("submit_work", { text: "Fix Beta" })).toEqual(taken);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("b", "Fix Beta");
});

it("keeps the true cloud receipt when a newer turn arrives after dispatch began", async () => {
  const { onSubmit } = await setupGlobal();
  let delivered!: (accepted: boolean) => void;
  onSubmit.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        delivered = resolve;
      }) as any,
  );
  await acceptCloudSpeech("Fix Alpha");
  const pending = mock.realtime.tool("submit_work", { text: "Fix Alpha" });
  await act(async () => {
    await Promise.resolve();
  });
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", "Fix Alpha");
  mock.realtime.captureTurn()();
  delivered(true);
  expect(await pending).toEqual(taken);
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
it("discards a pending side reply only when newer speech is accepted", async () => {
  let resolve!: (value: any) => void;
  mock.converse.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { onSubmit } = await setup();
  await speech("old request");
  await act(async () => {
    mock.callbacks.accept(mock.callbacks.start());
  });
  mock.warm.mockClear();
  await act(async () => resolve({ action: "submit", reply: "" }));
  expect(onSubmit).not.toHaveBeenCalled();
  expect(mock.warm).not.toHaveBeenCalled();
});

it("does not cancel a pending reply for an unconfirmed sound onset", async () => {
  let sentence!: (text: string) => void;
  let finish!: (value: unknown) => void;
  mock.converse.mockImplementationOnce(
    (_session: unknown, _text: unknown, _history: unknown, _signal: unknown, onSentence: any) =>
      new Promise((done) => {
        sentence = onSentence;
        finish = done;
      }),
  );
  const { onSubmit, onStop } = await setup();
  await speech("What is happening?");
  await act(async () => {
    mock.callbacks.start();
  });
  await act(async () => sentence("Still working."));
  expect(mock.speak).toHaveBeenLastCalledWith("Still working.", false);
  await act(async () => finish({ action: "reply", reply: "Still working." }));
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
});
it("applies local reply settings while history is still opening without a model turn", async () => {
  await setupGlobal("a", "local");
  expect(mock.warm).toHaveBeenCalledWith(expect.anything(), "workspace");
  const { loadVoiceSettings } = await import("../model/voiceSettings");
  const original = assistantHost.request.getMockImplementation()!;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = false;
  assistantHost.request.mockImplementation(async (input, environment) => {
    if (input.op === "projects.list") {
      waiting = true;
      await pending;
    }
    return original(input, environment);
  });
  try {
    const binding = mock.callbacks.start();
    mock.warm.mockClear();
    await speech("Sessiz moda geç.", binding);
    expect(waiting).toBe(true);
    expect(loadVoiceSettings().replyMode).toBe("silent");
    expect(mock.assistant).not.toHaveBeenCalled();
    expect(mock.warm).not.toHaveBeenCalled();
  } finally {
    assistantHost.request.mockImplementation(original);
    await act(async () => release());
  }
});

it("switches reply modes locally and keeps executing requests without speech", async () => {
  const { onSubmit } = await setup();
  const { loadVoiceSettings } = await import("../model/voiceSettings");
  await speech("Sessiz moda geç.");
  expect(loadVoiceSettings().replyMode).toBe("silent");
  expect(mock.converse).not.toHaveBeenCalled();
  await speech("Fix login");
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(mock.speak).not.toHaveBeenCalled();
  await speech("Her zaman konuş");
  expect(loadVoiceSettings().replyMode).toBe("always");
  await speech("Fix login again");
  expect(mock.speak).toHaveBeenCalled();
});
it("announces the end of tracked work in Always mode without invoking another agent", async () => {
  const { render } = await setup();
  await speech("Always speak");
  await speech("Fix login");
  mock.speak.mockClear();
  await render("b", [
    {
      ...a,
      busy: false,
      blocks: [{ id: "done", role: "assistant", text: "Changes ready for review." }],
    },
    b,
  ]);
  expect(mock.speak).toHaveBeenCalledWith(
    expect.stringContaining("Changes ready for review."),
    false,
  );
  expect(mock.converse).toHaveBeenCalledTimes(1);
});

it("keeps voice running through compact mode, live appearance updates and expansion", async () => {
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  const { onStop } = await setup();
  await click("Compact voice companion");
  expect(loadVoiceSettings().compact).toBe(true);
  expect(container.querySelector("section")?.getAttribute("data-compact")).toBe("true");
  expect(mock.close).not.toHaveBeenCalled();
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), visual: "dots" }));
  expect(container.querySelector('[data-visual="dots"]')).not.toBeNull();
  await click("Expand voice companion");
  expect(loadVoiceSettings().compact).toBe(false);
  expect(mock.close).not.toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
});
it("retires the expanded turn menu on collapse and keeps the real mode selected after expansion", async () => {
  await setup();
  await click("Reply when I pause");
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  await click("Compact voice companion");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(container.querySelectorAll('[aria-label="More voice options"]')).toHaveLength(1);
  await click("More voice options");
  // The turn-ending choice lives on the expanded dock, not in the pill's menu.
  expect(document.querySelector('[role="menuitemradio"]')).toBeNull();
  await click("Expand voice companion");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await click("Reply when I pause");
  const options = [...document.querySelectorAll('[role="menuitemradio"]')];
  expect(options.map((option) => option.getAttribute("aria-checked"))).toEqual(["false", "true"]);
  expect(mock.finishTurn).not.toHaveBeenCalled();
  expect(mock.connect).toHaveBeenCalledOnce();
  expect(mock.close).not.toHaveBeenCalled();
});
it("floats outside the app while the session and microphone stay in this window", async () => {
  overlay.native = true;
  try {
    const { onStop } = await setup();
    await floatOut();
    expect(overlay.open).toHaveBeenCalledWith(expect.objectContaining({ fromCursor: false }));
    expect(container.querySelector("section")).toBeNull();
    expect(overlay.host?.detached).toBe(true);
    expect(overlay.host?.state).toMatchObject({
      status: "live",
      title: "Emir",
      name: "Emir",
      scope: "Alpha",
      muted: false,
    });
    // Commands from the floating window act on the live session here.
    await act(async () => overlay.host!.onCommand("toggleMute"));
    expect(overlay.host?.state.muted).toBe(true);
    expect(mock.close).not.toHaveBeenCalled();
    // A native close of the floating window returns the controls, still connected.
    await act(async () => overlay.host!.onClosed());
    expect(container.querySelector("section")).not.toBeNull();
    expect(mock.close).not.toHaveBeenCalled();
    await floatOut();
    await act(async () => overlay.host!.onCommand("close"));
    expect(container.querySelector("section")).toBeNull();
    expect(mock.close).toHaveBeenCalled();
    expect(overlay.close).toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
  } finally {
    overlay.native = false;
  }
});
it("handles overlay voice-settings and microphone-access commands in the owner window", async () => {
  const { OPEN_SETTINGS_EVENT } = await import("../../settings/public/settingsLink");
  const opened = vi.fn();
  window.addEventListener(OPEN_SETTINGS_EVENT, opened);
  overlay.native = true;
  try {
    await setup();
    await floatOut();
    await act(async () => overlay.host!.onCommand("openVoiceSettings"));
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ detail: "voice" }));

    // In happy-dom without native Tauri runtime, OS microphone settings are not available.
    await act(async () => overlay.host!.onCommand("openMicrophoneSettings"));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    window.removeEventListener(OPEN_SETTINGS_EVENT, opened);
    overlay.native = false;
  }
});
it("keeps the panel in the app when the floating window cannot open", async () => {
  overlay.native = true;
  overlay.open.mockRejectedValueOnce("Window creation failed");
  try {
    await setup();
    await floatOut();
    expect(container.querySelector("section")).not.toBeNull();
    const alert = "Voice needs attention: Window creation failed";
    expect(container.querySelector("[data-voice-error]")).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(alert);
    await click("Compact voice companion");
    const mark = container.querySelector<HTMLButtonElement>("[data-voice-error]")!;
    expect(mark.getAttribute("aria-label")).toBe("Voice needs attention");
    await act(() => mark.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(alert);
    const ok = [...container.querySelectorAll("button")].find((b) => b.textContent === "Dismiss")!;
    await act(() => ok.click());
    expect(container.querySelector("[data-voice-error]")).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("");
    expect(mock.close).not.toHaveBeenCalled();
  } finally {
    overlay.native = false;
  }
});
it("uses playback events rather than reply text to announce assistant speech", async () => {
  await setup();
  await act(async () => mock.callbacks.playback(true));
  expect(container.querySelector("section")?.getAttribute("data-voice-state")).toBe("assistant");
  expect(
    [...container.querySelectorAll('[role="status"]')].some(
      (element) => element.textContent === "Assistant speaking",
    ),
  ).toBe(true);
  await act(async () => mock.callbacks.playback(false));
  expect(container.querySelector("section")?.getAttribute("data-voice-state")).toBe("listening");
  expect(
    [...container.querySelectorAll('[role="status"]')].some(
      (element) => element.textContent === "Assistant speaking",
    ),
  ).toBe(false);
  await act(async () => mock.callbacks.error("Playback failed"));
  expect(container.querySelector("section")?.getAttribute("data-voice-state")).toBe("error");
});

it("shows the Host's reason when local voice start is rejected with a string", async () => {
  mock.connect.mockRejectedValueOnce("Voice setup is still running.");
  await setup();
  expect(container.textContent).toContain("Voice setup is still running.");
  expect(container.textContent).not.toContain("Local voice could not start.");
});

it("translates Host-prefixed start rejections in Turkish instead of showing raw English", async () => {
  i18nMock.map = trLocale as Record<string, string>;
  mock.connect.mockRejectedValueOnce(
    new Error("Host rejected request: Add your ElevenLabs API key in Chat settings."),
  );
  await setup(a, [a, b], false);
  await click(i18nMock.map["Voice companion"] ?? "Voice companion");
  await act(async () => container.querySelector<HTMLButtonElement>(START_CONTROL)!.click());
  expect(container.textContent).toContain("ElevenLabs API anahtarını Ses ayarlarına ekleyin.");
  expect(container.textContent).not.toContain("Host rejected request");
  expect(container.textContent).not.toContain("Chat settings");
  expect(container.textContent).not.toContain("Sohbet ayarlar");
});

it("uses the cloud companion for Grok Voice and routes its tools through the same session checks", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ enabled: true, mode: "grok" }));
  const { onSubmit, onStop } = await setup();
  expect(mock.localConstructed).not.toHaveBeenCalled();
  expect(mock.realtimeSecret).toHaveBeenCalledExactlyOnceWith("xai");
  expect(mock.realtimeArgs[0]).toBe("xai");
  expect(mock.realtimeConnect).toHaveBeenCalledWith(
    expect.objectContaining({ url: "wss://x", value: "v" }),
    [],
    expect.objectContaining({ summary: "", disclosureCurrent: expect.any(Function) }),
  );
  expect(await mock.realtime.tool("session_context", {})).toMatchObject({ title: "Alpha" });
  await acceptCloudSpeech("Fix login");
  expect(await mock.realtime.tool("submit_work", { text: " Fix login " })).toEqual(taken);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", "Fix login");
  expect(await mock.realtime.tool("submit_work", { text: "" })).toMatchObject({ accepted: false });
  await act(() => mock.realtime.transcript("durdur"));
  expect(await mock.realtime.tool("stop_work", {})).toMatchObject({ error: expect.any(String) });
  await act(() => mock.realtime.transcript("işi durdur"));
  expect(await mock.realtime.tool("stop_work", {})).toMatchObject({ status: "stop_requested" });
  expect(onStop).toHaveBeenCalledExactlyOnceWith("a");
  await act(async () => {
    mock.realtime.reply("Merhaba", false);
    mock.realtime.reply(" dünya", true);
  });
  expect(container.textContent).toContain("Merhaba dünya");
});

it("shows the Host's reason when the cloud companion cannot get a credential", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ enabled: true, mode: "openai" }));
  mock.realtimeSecret.mockRejectedValueOnce("OpenAI Realtime is not signed in. Sign in to Codex.");
  await setup();
  expect(mock.realtimeArgs[0]).toBe("openai");
  expect(container.textContent).toContain("OpenAI Realtime is not signed in. Sign in to Codex.");
  expect(container.textContent).toContain("Reconnect");
});

// Regression: a Host step that never answered left the companion on "Connecting voice…"
// forever, with no error and no way to tell which step stalled.
it("times out a Host step that never answers and recovers instead of staying connecting", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    localStorage.setItem("bycoda.voice", JSON.stringify({ enabled: true, mode: "openai" }));
    mock.realtimeSecret.mockImplementationOnce(() => new Promise<never>(() => {}));
    await setup();
    expect(mock.realtimeConnect).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(26_000);
    });
    // The stalled credential step expired, and the recovery attempt connected.
    expect(mock.realtimeSecret).toHaveBeenCalledTimes(2);
    expect(mock.realtimeConnect).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("Connecting voice");
    expect(warn).toHaveBeenCalledWith(
      "[voice.connection]",
      "openai",
      expect.objectContaining({ kind: "step-timeout", step: "secret" }),
    );
  } finally {
    warn.mockRestore();
    vi.useRealTimers();
  }
});

it("picks the voice session from the panel and keeps it while the active session changes", async () => {
  const { render, onSubmit } = await setup();
  // The session picker lists sessions with their project; choosing one pins it.
  await openTarget();
  const picker = sessionPicker();
  // Unpinned, the picker follows the active session and names its project and title.
  expect(picker?.textContent).toContain("aAlpha");
  await act(async () => picker!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes("Beta"),
  );
  expect(option?.textContent).toContain("Idle");
  await act(async () => option!.click());
  await render("a");
  await speech("Fix the filter");
  expect(onSubmit).toHaveBeenLastCalledWith("b", "Fix the filter");
});

it("ends a live connection when the conversation changes and keeps the panel open", async () => {
  await setup();
  expect(mock.connect).toHaveBeenCalledOnce();
  await act(async () =>
    localStorage.setItem("bycoda.voice", JSON.stringify({ enabled: true, mode: "grok" })),
  );
  await act(async () => window.dispatchEvent(new Event("bycoda:voice-settings")));
  expect(mock.close).toHaveBeenCalled();
  expect(container.querySelector('section[aria-label="Voice companion"]')).not.toBeNull();
  const start = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Start voice"),
  );
  expect(start).toBeDefined();
});

async function setupGlobal(
  activeId: string | null = "a",
  mode: "local" | "openai" | "grok" = "openai",
  savedScope: "global" | "project" | null = "global",
  onWorkspaceOutlet?: (value: VoiceWorkspaceOutlet | undefined) => void,
  projects: { path: string; name?: string }[] = [{ path: "/a" }, { path: "/b" }],
) {
  if (savedScope) localStorage.setItem("bycoda.voice.scope", savedScope);
  else localStorage.removeItem("bycoda.voice.scope");
  localStorage.setItem("bycoda.voice", JSON.stringify({ enabled: true, mode }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onSubmit = vi.fn(() => true),
    onStop = vi.fn();
  const workspace = {
    tools: [
      {
        name: "workspace.sessions.create",
        description: "Create session",
        parameters: { type: "object", properties: { projectPath: {}, requestId: {} } },
      },
    ],
    execute: vi.fn(async () => ({ status: "accepted" })),
  };
  const ensureToolSession = vi.fn(async () => "voice-manager");
  const sessions = activeId ? [a, b] : [];
  const render = async (
    selected: string | undefined,
    nextSessions = sessions,
    projectPath = "/a",
    assistantId = "assistant-config",
  ) =>
    act(async () =>
      root.render(
        createElement(VoiceCompanion, {
          activeId: selected,
          sessions: nextSessions,
          onSubmit,
          onStop,
          workspace,
          onWorkspaceOutlet,
          projects,
          projectPath,
          ensureToolSession,
          assistantSession: { ...a, id: assistantId, busy: false },
        }),
      ),
    );
  await render(activeId ?? undefined);
  await click("Voice companion");
  await act(async () => container.querySelector<HTMLButtonElement>(START_CONTROL)!.click());
  return { render, workspace, onSubmit, onStop, ensureToolSession };
}

it("explains how to invoke a catalog label without dispatching a tool", async () => {
  await setupGlobal();
  const result = await mock.realtime.tool("conversation_crews_schema", {});
  expect(result).toMatchObject({
    status: "failed",
    error: expect.stringContaining("app_tool_call"),
  });
  expect(mock.toolCall).not.toHaveBeenCalled();
});
it.each(["local", "openai", "grok"] as const)(
  "restarts %s voice after a previous global participant becomes private",
  async (mode) => {
    const { render } = await setupGlobal("a", mode);
    const connect = mode === "local" ? mock.connect : mock.realtimeConnect;
    expect(connect).toHaveBeenCalledOnce();
    const locked = vi
      .spyOn(groupLock, "isProjectLocked")
      .mockImplementation((path) => path === "/b");
    try {
      await render("a");
      expect((overlay.host as any)?.state.status).toBe("ready");
      await act(async () => overlay.host!.onCommand("start"));
      expect(connect).toHaveBeenCalledTimes(2);
      expect((overlay.host as any)?.state.status).toBe("live");
    } finally {
      locked.mockRestore();
    }
  },
);
it("offers Global for a fresh workspace and keeps both scope choices discoverable", async () => {
  await setupGlobal("a", "openai", null);
  await openTarget();
  const choices = [...document.querySelectorAll('[role="radio"]')];
  expect(
    choices
      .find((choice) => choice.textContent?.includes("All projects"))
      ?.getAttribute("aria-checked"),
  ).toBe("true");
  expect(choices.find((choice) => choice.textContent?.includes("This project"))).toBeDefined();
  expect(localStorage.getItem("bycoda.voice.scope")).toBe("global");
  expect(mock.realtimeConnect).toHaveBeenCalledOnce();
  expect(mock.close).not.toHaveBeenCalled();
});
/** The header's target: the resolved project path, or the unresolved note's text. */
const targetChip = () => {
  const chip = container.querySelector("header [data-voice-target]");
  return chip?.getAttribute("data-voice-target") || chip?.textContent;
};
const pickerOption = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes(text),
  );
const sessionPicker = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label^="Voice session"]');
/** Opens the scope and session choices behind the header's target, unless they are open. */
async function openTarget() {
  if (document.querySelector('[role="dialog"][aria-label="Voice target"]')) return;
  await act(async () =>
    container.querySelector<HTMLButtonElement>('header button[aria-haspopup="dialog"]')!.click(),
  );
}
async function openVoicePicker() {
  await openTarget();
  await act(async () => sessionPicker()!.click());
}
/** The "New session in this project" row of one project's group. */
function newSessionRow(project: string) {
  const group = [...document.querySelectorAll<HTMLElement>('[role="group"]')].find(
    (item) =>
      document.getElementById(item.getAttribute("aria-labelledby")!)?.textContent === project,
  );
  return [...(group?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find((item) =>
    item.textContent?.includes("New session in this project"),
  );
}

it("asks for the project in the all-projects header unless the destination is resolved", async () => {
  await setupGlobal("a");
  expect(targetChip()).toBe("Project will be asked");
  await act(async () => root.unmount());
  container.remove();
  await setupGlobal("a", "openai", "global", undefined, [{ path: "/a" }]);
  expect(targetChip()).toBe("/a");
});

it("does not treat a project-scope pin as the global new-work destination", async () => {
  await setupGlobal("a", "openai", "project");
  await openVoicePicker();
  await act(async () => pickerOption("Beta")!.click());
  await openTarget();
  const allProjects = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((item) =>
    item.textContent?.includes("All projects"),
  )!;
  await act(async () => allProjects.click());
  expect(targetChip()).toBe("Project will be asked");
});

it("creates a session in the chosen project without a prompt and pins it", async () => {
  const { workspace, render } = await setupGlobal("a", "openai", "project");
  const created = { ...b, id: "n1", title: "Fresh" } as unknown as Session;
  workspace.execute.mockResolvedValueOnce({ status: "accepted", sessionId: "n1" } as never);
  await openVoicePicker();
  await act(async () => newSessionRow("b")!.click());
  expect(workspace.execute).toHaveBeenCalledWith("workspace.sessions.create", {
    projectPath: "/b",
    requestId: expect.any(String),
  });
  await render("a", [a, b, created]);
  await openTarget();
  expect(sessionPicker()?.textContent).toContain("Fresh");
});

it.each([
  ["a rejected result", () => Promise.resolve({ status: "rejected" }), "Could not create session."],
  ["a thrown error", () => Promise.reject(new Error("boom")), "boom"],
])("shows an error when creating the session fails with %s", async (_name, result, shown) => {
  const { workspace } = await setupGlobal("a", "openai", "project");
  workspace.execute.mockImplementationOnce(result as never);
  await openVoicePicker();
  await act(async () => newSessionRow("b")!.click());
  expect(container.textContent).toContain(shown);
});

it("refuses to create a session in a project that became locked", async () => {
  const { workspace } = await setupGlobal("a", "openai", "project");
  await openVoicePicker();
  const locked = vi.spyOn(groupLock, "isProjectLocked").mockImplementation((path) => path === "/b");
  try {
    await act(async () => newSessionRow("b")?.click());
    expect(workspace.execute).not.toHaveBeenCalledWith(
      "workspace.sessions.create",
      expect.anything(),
    );
  } finally {
    locked.mockRestore();
  }
});

it("keeps locked projects out of the voice session picker", async () => {
  const locked = vi.spyOn(groupLock, "isProjectLocked").mockImplementation((path) => path === "/b");
  try {
    await setupGlobal("a", "openai", "project");
    await openVoicePicker();
    expect(pickerOption("Beta")).toBeUndefined();
    expect(newSessionRow("b")).toBeUndefined();
    expect(newSessionRow("a")).toBeDefined();
  } finally {
    locked.mockRestore();
  }
});

it("keeps saved Project local audio through project/config navigation and binds each utterance at onset", async () => {
  const { render, onSubmit } = await setupGlobal("a", "local", "project");
  expect(localStorage.getItem("bycoda.voice.scope")).toBe("project");
  const onset = { ...mock.callbacks.start() };
  await render("b", [a, b], "/b", "new-project-assistant-config");
  expect(mock.close).not.toHaveBeenCalled();
  expect(mock.connect).toHaveBeenCalledOnce();
  await speech("Finish my Alpha request", onset);
  const original = mock.assistant.mock.lastCall![0];
  await original.execute("submit_work", { text: "Alpha work" });
  expect(onSubmit).toHaveBeenLastCalledWith("a", "Alpha work");
  await speech("Now fix Beta");
  await mock.assistant.mock.lastCall![0].execute("submit_work", { text: "Beta work" });
  expect(onSubmit).toHaveBeenLastCalledWith("b", "Beta work");
  const writes = assistantHost.request.mock.calls
    .map(([input]) => input)
    .filter((input) => input.op === "threads.append" && input.role === "user");
  expect(writes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ threadId: "pa", text: "Finish my Alpha request" }),
      expect.objectContaining({ threadId: "pb", text: "Now fix Beta" }),
    ]),
  );
  expect(mock.close).not.toHaveBeenCalled();
});
it("keeps an explicitly pinned Project target while navigating without reconnecting", async () => {
  const { render, onSubmit } = await setupGlobal("a", "local", "project");
  await openVoicePicker();
  const alpha = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) =>
      option.textContent?.includes("Alpha") &&
      !option.textContent.includes("Follow active session"),
  )!;
  await act(() => alpha.click());
  await render("b", [a, b], "/b", "new-project-assistant-config");
  await speech("Keep working on pinned Alpha");
  await mock.assistant.mock.lastCall![0].execute("submit_work", { text: "Pinned Alpha work" });
  expect(onSubmit).toHaveBeenLastCalledWith("a", "Pinned Alpha work");
  expect(mock.connect).toHaveBeenCalledOnce();
  expect(mock.close).not.toHaveBeenCalled();
});
it("keeps cloud audio/transcript through project and scope changes without widening its captured turn", async () => {
  const { render } = await setupGlobal("a", "openai", "project");
  const accept = mock.realtime.captureTurn();
  await render("b", [a, b], "/b", "new-project-assistant-config");
  await act(() => accept());
  await act(() => mock.realtime.transcript("Original Alpha speech"));
  await openTarget();
  const global = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((choice) =>
    choice.textContent?.includes("All projects"),
  )!;
  await act(() => global.click());
  expect(mock.close).not.toHaveBeenCalled();
  expect(mock.realtimeConnect).toHaveBeenCalledOnce();
  expect(mock.realtimeSecret).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Original Alpha speech");
  expect(await mock.realtime.tool("app_context", {})).toMatchObject({
    scope: "project",
    projectPath: "/a",
    sessionId: "a",
  });
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("New Beta speech");
  });
  expect(await mock.realtime.tool("app_context", {})).toMatchObject({
    scope: "global",
    projectPath: "/b",
    sessionId: "b",
  });
  await mock.realtime.tool("app_tool_call", {
    family: "conversation",
    action: "files.read",
    input: { path: "README.md" },
    requestId: "new-beta-request",
  });
  expect(mock.toolCall).toHaveBeenLastCalledWith(
    expect.objectContaining({
      cwd: "/b",
      threadId: "global",
      causalContext: expect.objectContaining({ id: expect.any(String) }),
    }),
    expect.objectContaining({ requestId: "new-beta-request" }),
  );
  expect(mock.toolCall.mock.lastCall![0]).not.toHaveProperty("sessionId");
});

it("admits voice view changes only in an active spoken turn", async () => {
  await setupGlobal();
  const action = "workspace.voice.set_view";
  const select = (input: Record<string, unknown>, requestId: string) =>
    mock.realtime.tool("app_tool_call", { family: "workspace", action, input, requestId });
  await act(async () => {
    await expect(select({ mode: "fullscreen" }, "before-speech")).rejects.toThrow();
  });
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Switch to full screen.");
  });
  await act(async () => {
    await expect(select({ mode: "mini", restart: true }, "invalid-mode")).rejects.toThrow(
      "Choose fullscreen, window or mini.",
    );
  });
  expect(container.querySelector("[data-compact]")).toBeNull();
  await act(async () => {
    expect(await select({ mode: "fullscreen" }, "full")).toMatchObject({ status: "completed" });
  });
  expect(container.querySelector("[data-full-screen]")).not.toBeNull();
  await act(async () => {
    expect(await select({ mode: "window" }, "window")).toMatchObject({ status: "completed" });
  });
  expect(container.querySelector("[data-full-screen], [data-compact]")).toBeNull();
  await act(async () => {
    expect(await select({ mode: "mini" }, "mini")).toMatchObject({ status: "completed" });
  });
  expect(container.querySelector("[data-full-screen]")).toBeNull();
  expect(container.querySelector("[data-compact]")).not.toBeNull();
  expect(mock.realtimeConnect).toHaveBeenCalledOnce();
  expect(mock.close).not.toHaveBeenCalled();
});

it("moves a detached call to full screen without restarting voice", async () => {
  overlay.native = true;
  try {
    await setupGlobal();
    await floatOut();
    expect(overlay.host?.detached).toBe(true);
    const closesBeforeSwitch = overlay.close.mock.calls.length;
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Go full screen.");
    });
    const activeConnection = mock.realtime;
    const connectsBeforeSwitch = mock.realtimeConnect.mock.calls.length;
    await act(async () => {
      expect(
        await mock.realtime.tool("app_tool_call", {
          family: "workspace",
          action: "workspace.voice.set_view",
          input: { mode: "fullscreen" },
          requestId: "detached-to-fullscreen",
        }),
      ).toMatchObject({ status: "completed", mode: "fullscreen" });
    });
    expect(container.querySelector("[data-full-screen][data-live-call]")).not.toBeNull();
    expect(overlay.host?.detached).toBe(false);
    expect(overlay.close).toHaveBeenCalledTimes(closesBeforeSwitch + 1);
    expect(mock.realtime).toBe(activeConnection);
    expect(mock.realtimeConnect).toHaveBeenCalledTimes(connectsBeforeSwitch);
    expect(mock.close).not.toHaveBeenCalled();
  } finally {
    overlay.native = false;
  }
});

it("routes the explicit project and session to the fullscreen drawer and confirms its mount", async () => {
  const mounted = document.createElement("div");
  mounted.dataset.workspaceSessionId = b.id;
  mounted.dataset.sessionProject = b.cwd;
  const pane = document.createElement("div");
  pane.dataset.sessionDrop = b.id;
  mounted.append(pane);
  const outlet = vi.fn((destination: VoiceWorkspaceOutlet | undefined) => {
    if (destination?.kind === "session" && destination.projectPath === b.cwd)
      destination.element.append(mounted);
    else mounted.remove();
  });
  const { workspace } = await setupGlobal(a.id, "openai", "global", outlet);
  workspace.execute.mockImplementationOnce(async () => ({
    status: "accepted",
    action: "workspace.sessions.open",
    sessionId: b.id,
    projectPath: b.cwd,
  }));
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Open Beta's session in fullscreen.");
  });
  await click("Full screen");
  await act(async () => {
    expect(
      await mock.realtime.tool("app_tool_call", {
        family: "workspace",
        action: "workspace.sessions.open",
        requestId: "open-beta",
        input: { projectPath: b.cwd, sessionId: b.id },
      }),
    ).toMatchObject({ status: "completed", projectPath: b.cwd, sessionId: b.id });
  });
  expect(workspace.execute).toHaveBeenCalledWith(
    "workspace.sessions.open",
    expect.objectContaining({ projectPath: b.cwd, sessionId: b.id }),
  );
  expect(container.querySelector("[data-work-panel] [data-session-drop='b']")).toBe(pane);
  expect(mock.realtimeConnect).toHaveBeenCalledOnce();
});

it("routes the exact session's Conversation Tools by mode and by explicit surface", async () => {
  const pane = document.createElement("section");
  pane.dataset.toolsPaneId = "beta-browser";
  const tools = vi.fn(async () => {
    container.append(pane);
    return {
      open: true,
      visible: true,
      placement: "right" as const,
      openedPanelId: "beta-browser",
      panels: [
        { id: "beta-logs", tab: "logs" as const, machine: "project", mounted: true, visible: true },
        {
          id: "beta-browser",
          tab: "browser" as const,
          machine: "project",
          mounted: true,
          visible: true,
        },
      ],
    };
  });
  const unregister = registerToolsUiControl(tools);
  try {
    const { workspace } = await setupGlobal(a.id, "openai", "global", (outlet) => {
      (outlet?.kind === "tools" ? outlet.element : container).append(pane);
    });
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Keep Mini and open Beta's in-app browser.");
    });
    const invoke = (action: string, input: Record<string, unknown>, requestId: string) =>
      mock.realtime.tool("app_tool_call", { family: "workspace", action, input, requestId });
    await act(async () => {
      await invoke("workspace.voice.set_view", { mode: "mini" }, "keep-mini");
      await expect(
        invoke(
          "workspace.conversation_tools.open",
          { projectPath: b.cwd, tab: "browser" },
          "ambiguous-beta",
        ),
      ).rejects.toThrow("Which session in that project");
      expect(workspace.execute).not.toHaveBeenCalled();
      expect(
        await invoke(
          "workspace.conversation_tools.open",
          { projectPath: b.cwd, sessionId: b.id, tab: "browser" },
          "beta-browser",
        ),
      ).toMatchObject({ status: "completed", projectPath: b.cwd, sessionId: b.id });
    });
    expect(tools).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: b.cwd, sessionId: b.id }),
      "ui.tools.open",
      { tab: "browser", placement: "right" },
    );
    expect(container.querySelector("[data-compact]")).not.toBeNull();
    expect(container.querySelector("[data-work-panel]")).toBeNull();
    expect(container.querySelector("[data-tools-pane-id='beta-browser']")).toBe(pane);
    await act(async () => {
      expect(
        await invoke(
          "workspace.conversation_tools.open",
          { projectPath: b.cwd, sessionId: b.id, tab: "browser", surface: "voice" },
          "beta-browser-voice",
        ),
      ).toMatchObject({ status: "completed" });
    });
    expect(container.querySelector("[data-work-panel] [data-tools-pane-id='beta-browser']")).toBe(
      pane,
    );
    await act(async () => {
      expect(
        await invoke(
          "workspace.conversation_tools.open",
          { projectPath: b.cwd, sessionId: b.id, tab: "browser", surface: "project" },
          "beta-browser-project",
        ),
      ).toMatchObject({ status: "completed" });
    });
    expect(container.querySelector("[data-full-screen]")).toBeNull();
    expect(container.querySelector("[data-tools-pane-id='beta-browser']")).toBe(pane);
    expect(mock.realtimeConnect).toHaveBeenCalledOnce();
  } finally {
    unregister();
  }
});

it("reveals a requested result from Window and keeps it available when closing and reopening the drawer", async () => {
  await setupGlobal("a", "openai", "global");
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Show the work beside this call.");
  });
  const action = "workspace.live_work.present";
  const list = () => mock.realtime.tool("app_tools_list", { family: "workspace" });
  const reveal = (requestId: string) =>
    mock.realtime.tool("app_tool_call", {
      family: "workspace",
      action,
      requestId,
      input: { title: "Test results", summary: "Two packages finished." },
    });
  expect(container.querySelector("[data-work-panel]")).toBeNull();
  expect(JSON.stringify(await list())).toContain(action);
  await act(async () => {
    expect(await reveal("reveal-voice-work")).toMatchObject({ action, status: "completed" });
  });
  expect(container.querySelector("[data-work-panel]")).not.toBeNull();
  await click("Live results");
  expect(container.querySelector("[data-work-panel]")).toBeNull();
  await click("Live results");
  expect(container.querySelector("[data-work-panel]")).not.toBeNull();
  await click("Conversation");
  await act(async () => {
    expect(await reveal("fresh-voice-work")).toMatchObject({ action, status: "completed" });
  });
  expect(
    container.querySelector(
      "[data-work-panel] button[aria-expanded='true'][aria-label='Live results']",
    ),
  ).not.toBeNull();
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Thanks for checking.");
  });
  // An owner-requested view stays through follow-up turns until it is replaced or the call ends.
  expect(
    container.querySelector("[data-work-panel] [data-voice-presented-version]"),
  ).not.toBeNull();
  await click("Exit full screen");
  expect(container.querySelector("[data-full-screen]")).toBeNull();
  expect(mock.realtimeConnect).toHaveBeenCalledOnce();
});

describe("presented custom views", () => {
  const writeText = vi.fn(async (_text: string) => {});
  const action = "workspace.live_work.present";
  const present = (input: Record<string, unknown>, requestId: string) =>
    mock.realtime.tool("app_tool_call", { family: "workspace", action, requestId, input });
  const panelButton = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("[data-work-panel] button")].find(
      (item) => item.getAttribute("aria-label") === name || item.textContent === name,
    );
  const note = (text: string) => ({
    title: "Release note",
    blocks: [
      { kind: "text", text: "Here is your draft." },
      { kind: "copy", label: "Draft", text },
    ],
  });
  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  });

  it("returns the exact shared component catalog through voice tool discovery", async () => {
    await setupGlobal();
    await acceptCloudSpeech("Show me a form with a label and a button.");
    const list = await mock.realtime.tool("app_tools_list", { family: "workspace" });
    expect(list).toMatchObject({
      tools: expect.arrayContaining([
        {
          family: "workspace",
          action: "workspace.live_work.catalog",
          name: "workspace_live_work_catalog",
          description: expect.any(String),
          inputSchema: expect.any(Object),
        },
      ]),
    });
    const result = await mock.realtime.tool("app_tool_call", {
      family: "workspace",
      action: "workspace.live_work.catalog",
      requestId: "component-catalog",
      input: { names: ["Button", "TextField"] },
    });
    expect(result).toMatchObject({
      components: expect.arrayContaining([
        expect.objectContaining({
          name: "Button",
          props: expect.any(Object),
          example: expect.any(Object),
        }),
        expect.objectContaining({
          name: "TextField",
          props: expect.any(Object),
          example: expect.any(Object),
        }),
      ]),
    });
    expect(container.querySelector("[data-full-screen]")).toBeNull();
  });

  it("shows copyable text with a working Copy and updates the same view on a follow-up", async () => {
    await setupGlobal("a", "openai", "global");
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Write me a short release note I can copy.");
    });
    await act(async () => {
      expect(await present(note("Ship it.\n  Indented line."), "note-1")).toMatchObject({
        action,
        status: "completed",
        version: 1,
      });
    });
    const view = container.querySelector("[data-work-panel] [data-voice-presented-version='1']");
    expect(view?.textContent).toContain("Ship it.");
    await act(async () => panelButton("Copy")!.click());
    expect(writeText).toHaveBeenLastCalledWith("Ship it.\n  Indented line.");

    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Make it shorter.");
    });
    expect(container.querySelector("[data-voice-presented-version='1']")).toBe(view);
    await act(async () => {
      expect(await present(note("Ship."), "note-2")).toMatchObject({
        status: "completed",
        version: 2,
      });
    });
    expect(container.querySelector("[data-voice-presented-version='2']")).toBe(view);
    expect(container.querySelectorAll("[data-voice-presented-version]")).toHaveLength(1);
    await act(async () => panelButton("Copy")!.click());
    expect(writeText).toHaveBeenLastCalledWith("Ship.");
  });

  it("does not report a view the owner cannot see as shown", async () => {
    await setupGlobal("a", "openai", "global");
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Show the draft.");
    });
    await act(async () => {
      await expect(
        present(
          { title: "x", blocks: [{ kind: "copy", label: "Key", text: "password: abcdefgh" }] },
          "bad",
        ),
      ).rejects.toThrow();
    });
    expect(container.querySelector("[data-voice-presented-version]")).toBeNull();
  });

  it("runs a button through the workspace executor and leaves the call only when it opened", async () => {
    const { workspace } = await setupGlobal("a", "openai", "global");
    workspace.tools.push({
      name: "workspace.usage.open",
      description: "Open Usage",
      parameters: { properties: {} },
    } as never);
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Show a button for usage.");
    });
    await act(async () => {
      await present(
        {
          title: "Usage",
          blocks: [
            {
              kind: "actions",
              items: [
                {
                  label: "Open Usage",
                  action: "workspace.usage.open",
                  input: { period: "month-to-date" },
                },
              ],
            },
          ],
        },
        "button-1",
      );
    });
    workspace.execute.mockResolvedValueOnce({
      status: "rejected",
      error: "Usage is locked.",
    } as never);
    await act(async () => panelButton("Open Usage")!.click());
    expect(workspace.execute).toHaveBeenLastCalledWith("workspace.usage.open", {
      period: "month-to-date",
    });
    const panel = container.querySelector("[data-work-panel]")!;
    expect(panel.textContent).toContain("Could not run this action.");
    expect(panel.textContent).not.toContain("Usage is locked.");
    await act(async () => panelButton("Details")!.click());
    expect(document.body.textContent).toContain("Usage is locked.");
    await act(async () => panelButton("Details")!.click());
    expect(container.querySelector("[data-full-screen]")).not.toBeNull();

    workspace.execute.mockResolvedValueOnce({ status: "completed" } as never);
    await act(async () => panelButton("Open Usage")!.click());
    expect(container.querySelector("[data-full-screen]")).toBeNull();
  });

  it("does not leave the call for a press whose view was replaced meanwhile", async () => {
    const { workspace } = await setupGlobal("a", "openai", "global");
    workspace.tools.push({
      name: "workspace.usage.open",
      description: "Open Usage",
      parameters: { properties: {} },
    } as never);
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Show a button for usage.");
    });
    const usageButton = {
      kind: "actions",
      items: [
        { label: "Open Usage", action: "workspace.usage.open", input: { period: "month-to-date" } },
      ],
    };
    await act(async () => {
      await present({ title: "Usage", blocks: [usageButton] }, "stale-1");
    });
    let finish: (value: never) => void = () => {};
    workspace.execute.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    await act(async () => panelButton("Open Usage")!.click());
    await act(async () => {
      await present(note("Replacement."), "stale-2");
    });
    await act(async () => finish({ status: "completed" } as never));
    expect(container.querySelector("[data-full-screen]")).not.toBeNull();
    expect(container.querySelector("[data-voice-presented-version='2']")).not.toBeNull();
  });

  it("gives a session button a fresh request ID for each press", async () => {
    const { workspace } = await setupGlobal("a", "openai", "global");
    workspace.tools.push({
      name: "workspace.sessions.open",
      description: "Open session",
      parameters: { properties: { requestId: {} } },
    } as never);
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Show a button for Beta.");
    });
    await act(async () => {
      await present(
        {
          title: "Beta",
          blocks: [
            {
              kind: "actions",
              items: [
                {
                  label: "Open Beta",
                  action: "workspace.sessions.open",
                  input: { sessionId: b.id, projectPath: b.cwd },
                },
              ],
            },
          ],
        },
        "button-2",
      );
    });
    workspace.execute.mockResolvedValue({ status: "rejected", error: "Closed." } as never);
    await act(async () => panelButton("Open Beta")!.click());
    await act(async () => panelButton("Open Beta")!.click());
    const calls = (
      workspace.execute.mock.calls as unknown as [string, Record<string, unknown>][]
    ).filter(([name]) => name === "workspace.sessions.open");
    expect(calls).toHaveLength(2);
    expect(calls[0]![1]).toMatchObject({ sessionId: b.id, projectPath: b.cwd, surface: "project" });
    expect(calls[0]![1].requestId).not.toBe(calls[1]![1].requestId);
  });

  it("rediscovers a Host action, runs it through the captured voice source, and leaves the panel open", async () => {
    await setupGlobal("a", "openai", "global");
    await acceptCloudSpeech("Start the task in this project and show its action button.");
    const operation = {
      family: "conversation",
      action: "tasks.start",
      projectPath: a.cwd,
      input: { taskId: "task-in-alpha" },
    };
    await act(async () => {
      await present(
        {
          title: "Task",
          blocks: [{ kind: "actions", items: [{ label: "Start task", ...operation }] }],
        },
        "host-action",
      );
    });
    const descriptor = { ...operation, inputSchema: { properties: { requestId: {} } } };
    const catalog = { tools: [descriptor], total: 1, nextOffset: null, categories: [] } as never;
    mock.discover.mockResolvedValueOnce(catalog).mockResolvedValueOnce(catalog);
    await act(async () => panelButton("Start task")!.click());
    expect(mock.discover).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: a.cwd, threadId: "global" }),
      expect.objectContaining({ query: "tasks.start" }),
    );
    expect(mock.toolCall).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ cwd: a.cwd, threadId: "global" }),
      expect.objectContaining({
        family: "conversation",
        action: "tasks.start",
        input: { taskId: "task-in-alpha", requestId: expect.any(String) },
      }),
    );
    expect(container.querySelector("[data-full-screen]")).not.toBeNull();
    await act(async () => panelButton("Start task")!.click());
    expect(mock.toolCall).toHaveBeenCalledOnce();
  });

  it("rejects controls from a previous spoken turn before discovery or dispatch", async () => {
    await setupGlobal("a", "openai", "global");
    await acceptCloudSpeech("Show me a status button.");
    await act(async () => {
      await present(
        {
          title: "Task",
          blocks: [
            {
              kind: "actions",
              items: [
                {
                  label: "Status",
                  family: "conversation",
                  action: "tasks.get",
                  projectPath: a.cwd,
                  input: { taskId: "task-in-alpha" },
                },
              ],
            },
          ],
        },
        "host-status",
      );
    });
    await acceptCloudSpeech("Now answer a different question.");
    await act(async () => panelButton("Status")!.click());
    expect(mock.discover).not.toHaveBeenCalled();
    expect(mock.toolCall).not.toHaveBeenCalled();
  });

  it("keeps a queued draft receipt for the same input and dispatches edited values as a fresh operation", async () => {
    const { workspace } = await setupGlobal("a", "openai", "global");
    await acceptCloudSpeech("Open a session and write a draft with these details.");
    const draft = (label: string, prompt: string) => ({
      label,
      family: "workspace",
      action: "workspace.sessions.create",
      input: { prompt, projectPath: a.cwd, submit: false },
    });
    await act(async () => {
      await present(
        {
          title: "Draft",
          blocks: [
            {
              kind: "actions",
              items: [draft("First draft", "Draft one"), draft("Updated draft", "Draft two")],
            },
          ],
        },
        "edit-input",
      );
    });
    for (const label of ["First draft", "First draft", "Updated draft"])
      await act(async () => panelButton(label)!.click());
    const calls = workspace.execute.mock.calls as unknown as [string, Record<string, unknown>][];
    expect(calls).toEqual([
      [
        "workspace.sessions.create",
        expect.objectContaining({ prompt: "Draft one", requestId: expect.any(String) }),
      ],
      [
        "workspace.sessions.create",
        expect.objectContaining({ prompt: "Draft two", requestId: expect.any(String) }),
      ],
    ]);
    expect(calls[0][1].requestId).not.toBe(calls[1][1].requestId);
    expect(container.querySelector("[data-full-screen]")).not.toBeNull();
  });

  it("shows a completed background read in its current panel without navigating", async () => {
    await setupGlobal("a", "openai", "global");
    await acceptCloudSpeech("Show me a button to read that task.");
    const operation = {
      family: "conversation",
      action: "tasks.get",
      projectPath: a.cwd,
      input: { taskId: "task-a" },
    };
    await act(async () => {
      await present(
        {
          title: "Task",
          blocks: [{ kind: "actions", items: [{ ...operation, label: "Read task" }] }],
        },
        "background-read",
      );
    });
    mock.discover.mockResolvedValueOnce({
      tools: [{ ...operation, inputSchema: {}, annotations: { readOnlyHint: true } }],
      total: 1,
      nextOffset: null,
      categories: [],
    } as never);
    mock.toolCall.mockResolvedValueOnce({
      status: "completed",
      title: "Returned task detail",
    } as never);
    await act(async () => panelButton("Read task")!.click());
    expect(container.querySelector("[data-work-panel]")?.textContent).toContain(
      "Returned task detail",
    );
    expect(container.querySelector("[data-full-screen]")).not.toBeNull();
  });

  it("keeps the view across a full-screen toggle", async () => {
    await setupGlobal("a", "openai", "global");
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Show the draft.");
    });
    await act(async () => {
      await present(note("Ship it."), "note-end");
    });
    expect(container.querySelector("[data-voice-presented-version]")).not.toBeNull();
    await click("Exit full screen");
    expect(container.querySelector("[data-voice-presented-version]")).toBeNull();
    await click("Full screen");
    expect(container.querySelector("[data-voice-presented-version]")).not.toBeNull();
  });
});

it.each(["submit_work", "workspace.sessions.submit", "workspace.sessions.create"])(
  "shows coding outcomes from %s and drops them on unrelated work",
  async (submit) => {
    const { render, workspace } = await setupGlobal();
    const creating = submit === "workspace.sessions.create";
    const workSession = creating ? { ...b, id: "new-session" } : a;
    const command: Session["blocks"][number] = {
      id: "finished-build",
      role: "tool",
      text: "",
      tool: {
        status: "completed",
        preview: { kind: "shell", inspection: { kind: "command", text: "pnpm build" } },
      },
    };
    const oldBlocks: Session["blocks"] = [
      { id: "old-chat", role: "user", text: "Run the build" },
      command,
    ];
    await render("a", [{ ...a, blocks: oldBlocks }, b]);
    await click("Full screen");
    await act(() => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Run the build.");
    });
    await act(async () => {
      if (submit === "submit_work") {
        expect(await mock.realtime.tool(submit, { text: "Run the build" })).toEqual(taken);
      } else {
        const receipt = {
          action: submit,
          status: "accepted",
          projectPath: workSession.cwd,
          sessionId: workSession.id,
          ...(creating ? { submitted: true } : { accepted: true }),
        };
        workspace.execute.mockImplementationOnce(async () => receipt);
        expect(
          await mock.realtime.tool("app_tool_call", {
            family: "workspace",
            action: submit,
            requestId: "fixture-work",
            input: {
              projectPath: workSession.cwd,
              ...(creating
                ? { prompt: "Run the build", submit: true }
                : { sessionId: a.id, text: "Run the build" }),
            },
          }),
        ).toEqual(receipt);
      }
    });
    expect(container.querySelector("[data-work-panel]")).toBeNull();
    await render("a", [
      {
        ...workSession,
        blocks: [
          ...(creating ? [] : oldBlocks),
          { id: "voice-build", role: "user", text: "Run the build" },
          { ...command, id: "new-build" },
        ],
      },
      b,
    ]);
    expect(container.querySelector("[data-work-panel]")).not.toBeNull();
    await render("a", [
      {
        ...workSession,
        blocks: [
          ...oldBlocks,
          { id: "typed-chat", role: "user", text: "Check project settings" },
          command,
        ],
      },
      b,
    ]);
    expect(container.querySelector("[data-work-panel]")).toBeNull();
  },
);

it("waits for the original runtime registration before connecting the cloud provider", async () => {
  const original = assistantHost.request.getMockImplementation()!;
  const ack = Promise.withResolvers<{ ok: boolean }>();
  assistantHost.request.mockImplementation((input) =>
    input.op === "voice.runtime.register" ? ack.promise : original(input),
  );
  try {
    await setupGlobal(null);
    expect(assistantHost.request).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "voice.runtime.register",
        threadId: "global",
        generationKey: expect.any(String),
      }),
    );
    expect(mock.realtimeConnect).not.toHaveBeenCalled();
    await act(async () => {
      ack.resolve({ ok: true });
    });
    expect(mock.realtimeConnect).toHaveBeenCalledOnce();
  } finally {
    assistantHost.request.mockImplementation(original);
  }
});

it("keeps cloud disconnected when runtime registration is not confirmed", async () => {
  const original = assistantHost.request.getMockImplementation()!;
  assistantHost.request.mockImplementation(async (input) =>
    input.op === "voice.runtime.register" ? { ok: false } : original(input),
  );
  try {
    await setupGlobal(null);
    expect(mock.realtimeConnect).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Voice runtime registration was not confirmed.");
    expect(mock.close).toHaveBeenCalled();
  } finally {
    assistantHost.request.mockImplementation(original);
  }
});

it("starts global cloud voice without an active coding session and exposes workspace discovery", async () => {
  const { workspace, onSubmit } = await setupGlobal(null);
  expect(mock.realtimeConnect.mock.calls, container.textContent ?? "Voice UI").toHaveLength(1);
  expect(targetChip()).toBe("Project will be asked");
  expect(await mock.realtime.tool("app_context", {})).toMatchObject({
    scope: "global",
    projects: [{ path: "/a" }, { path: "/b" }],
  });
  expect(await mock.realtime.tool("app_tools_list", { family: "workspace" })).toMatchObject({
    tools: [{ action: "workspace.sessions.create" }],
  });
  await acceptCloudSpeech("Create a session for Beta");
  await mock.realtime.tool("app_tool_call", {
    family: "workspace",
    action: "workspace.sessions.create",
    input: { projectPath: "/b" },
    requestId: "create-one",
  });
  expect(workspace.execute).toHaveBeenCalledExactlyOnceWith("workspace.sessions.create", {
    projectPath: "/b",
    requestId: "create-one",
  });
  expect(onSubmit).not.toHaveBeenCalled();
});

it("uses the global local assistant without creating or submitting a coding turn", async () => {
  const { onSubmit, ensureToolSession } = await setupGlobal(null, "local");
  expect(mock.connect).toHaveBeenCalledOnce();
  await speech("Take a note");
  expect(mock.assistant).toHaveBeenCalledWith(
    expect.objectContaining({
      session: expect.objectContaining({ id: "assistant-config" }),
      transcript: "Take a note",
      context: expect.objectContaining({ scope: "global" }),
    }),
  );
  expect(mock.speak).toHaveBeenCalledWith("Done reading.", false);
  expect(ensureToolSession).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

it("keeps the local onset session and project for application tools while ASR awaits acceptance", async () => {
  const { render, onSubmit } = await setupGlobal("a", "local");
  // Match LocalVoice's copy of the onset binding; symbols must survive it too.
  const binding = { ...mock.callbacks.start() };
  await render("b", [a, b], "/b");
  await speech("Read my draft and fix Alpha", binding);
  const request = mock.assistant.mock.lastCall![0];
  expect(request.session.id).toBe("a");
  expect(request.context).toMatchObject({ threadId: "global", projectIds: ["pa", "pb"] });
  expect(request.context).not.toHaveProperty("composer");
  expect(await request.execute("composer_context", {})).toMatchObject({ sessionId: "a" });
  await request.execute("app_tool_call", {
    family: "conversation",
    action: "files.read",
    input: { path: "README.md" },
    requestId: "read-onset-a",
  });
  expect(mock.toolCall).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      cwd: "/a",
      threadId: "global",
      causalContext: expect.objectContaining({ id: expect.any(String) }),
    }),
    expect.objectContaining({ action: "files.read", requestId: "read-onset-a" }),
  );
  expect(mock.toolCall.mock.lastCall![0]).not.toHaveProperty("sessionId");
  await request.execute("submit_work", { text: "Fix Alpha" });
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", "Fix Alpha");
});

it("keeps a local onset's absent session and original project when a tab appears during ASR", async () => {
  const { render, onSubmit, ensureToolSession } = await setupGlobal(null, "local");
  const binding = { ...mock.callbacks.start() };
  await render("b", [a, b], "/b");
  await speech("Take a note", binding);
  const request = mock.assistant.mock.lastCall![0];
  expect(request.context).toMatchObject({ threadId: "global", projectIds: ["pa", "pb"] });
  expect(request.context).not.toHaveProperty("sessionId");
  await expect(request.execute("composer_context", {})).rejects.toThrow("Choose a session");
  expect(await request.execute("submit_work", { text: "Fix this" })).toMatchObject({
    error: "No session is selected.",
  });
  await request.execute("app_tool_call", {
    family: "conversation",
    action: "notes.list",
    input: {},
    requestId: "notes-onset-a",
  });
  expect(ensureToolSession).not.toHaveBeenCalled();
  expect(mock.toolCall).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      cwd: "/a",
      threadId: "global",
      causalContext: expect.objectContaining({ id: expect.any(String) }),
    }),
    expect.objectContaining({ action: "notes.list" }),
  );
  expect(onSubmit).not.toHaveBeenCalled();
});

it("binds cloud compatibility and application tools to onset across pending ASR and a tab change", async () => {
  const { render, onSubmit } = await setupGlobal();
  const accept = mock.realtime.captureTurn();
  await render("b", [a, b], "/b");
  accept();
  await act(() => mock.realtime.transcript("Fix Alpha"));
  expect(await mock.realtime.tool("app_context", {})).toMatchObject({
    sessionId: "a",
    projectPath: "/a",
  });
  expect(await mock.realtime.tool("composer_context", {})).toMatchObject({
    sessionId: "a",
    text: "Unsent idea",
    unsent: true,
  });
  expect(await mock.realtime.tool("session_context", {})).toMatchObject({ title: "Alpha" });
  await mock.realtime.tool("submit_work", { text: "Fix Alpha" });
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", "Fix Alpha");
});

it("does not retarget a no-session cloud turn when a coding tab appears later", async () => {
  const { render, onSubmit } = await setupGlobal(null);
  const accept = mock.realtime.captureTurn();
  await render("b", [a, b], "/b");
  accept();
  await act(() => mock.realtime.transcript("Fix the defect"));
  expect(await mock.realtime.tool("app_context", {})).toMatchObject({
    sessionId: undefined,
    projectPath: "/a",
  });
  expect(await mock.realtime.tool("submit_work", { text: "Do this work" })).toMatchObject({
    error: "No session is selected.",
  });
  expect(onSubmit).not.toHaveBeenCalled();
});

it("delivers unsent image content to realtime without sending the draft", async () => {
  const { onSubmit, workspace } = await setupGlobal();
  mock.realtime.captureTurn()();
  mock.attachment.mockResolvedValueOnce({
    sessionId: "a",
    attachmentId: "picture",
    name: "p.png",
    kind: "image",
    dataUrl: "data:image/png;base64,AA==",
  });
  expect(
    await mock.realtime.tool("composer_attachment", { attachmentId: "picture" }),
  ).toMatchObject({ imageProvided: true });
  expect(mock.image).toHaveBeenCalledExactlyOnceWith("data:image/png;base64,AA==");
  expect(onSubmit).not.toHaveBeenCalled();
  expect(workspace.execute).not.toHaveBeenCalled();
});

it("refuses tool callbacks retained after voice disconnect", async () => {
  const { workspace } = await setupGlobal();
  mock.realtime.captureTurn()();
  const retained = mock.realtime;
  await click("Disconnect voice");
  expect(
    await retained.tool("app_tool_call", {
      family: "workspace",
      action: "workspace.sessions.create",
      input: { projectPath: "/a" },
      requestId: "late",
    }),
  ).toMatchObject({ error: expect.stringContaining("no longer active") });
  expect(workspace.execute).not.toHaveBeenCalled();
});

it("sleeps when idle and returns ready without opening the microphone", async () => {
  const { render } = await setup();
  const connects = mock.connect.mock.calls.length;
  presence.value = "idle";
  await render("a");
  expect(container.textContent).toContain("Asleep");
  expect(mock.close).toHaveBeenCalledOnce();
  presence.value = "active";
  await render("a");
  expect(container.textContent).toContain("Ready. Microphone is off.");
  expect(mock.connect).toHaveBeenCalledTimes(connects);
});

for (const kind of ["daily", "routine", "stale"] as const)
  it(`does not read a ${kind} briefing just because the owner returns`, async () => {
    const profile = assistantHost.snapshot.profile;
    try {
      assistantHost.snapshot.profile = {
        ...profile,
        proactiveSpeech: "return",
        quietStart: 0,
        quietEnd: 0,
        language: "tr",
      };
      const time = Date.now() - (kind === "stale" ? 360_000 : 0);
      assistantHost.snapshot.briefing = {
        id: kind,
        text: "Rutin özet",
        createdAt: time,
        ...(kind === "daily"
          ? {}
          : {
              voiceReceipt: {
                reason: "return",
                returnAt: time,
                meaningful: kind !== "routine",
                important: false,
              },
            }),
      };
      const { render } = await setup();
      presence.value = "idle";
      await render("a");
      presence.value = "active";
      await render("a");
      expect(mock.preview).not.toHaveBeenCalled();
    } finally {
      assistantHost.snapshot.profile = profile;
      delete assistantHost.snapshot.briefing;
    }
  });
for (const interruption of ["away", "speaker mute"] as const)
  it(`lets a confirmed briefing finish and never retries after ${interruption}`, async () => {
    vi.useFakeTimers();
    const profile = assistantHost.snapshot.profile;
    mock.preview.mockImplementationOnce(() => new Promise<void>(() => {}));
    try {
      assistantHost.snapshot.profile = {
        ...profile,
        proactiveSpeech: "return",
        quietStart: 0,
        quietEnd: 0,
        language: "tr",
      };
      const now = Date.now();
      assistantHost.snapshot.briefing = {
        id: "meaningful-return",
        text: "İncelemeni bekleyen bir iş var.",
        createdAt: now,
        voiceReceipt: { reason: "return", returnAt: now, meaningful: true, important: true },
      };
      const { render } = await setup();
      presence.value = "idle";
      await render("a");
      presence.value = "active";
      await render("a");
      expect(mock.preview).toHaveBeenCalledOnce();
      expect(mock.preview.mock.calls[0][7]).toMatchObject({ complete: true });
      const signal = mock.preview.mock.calls[0][3] as AbortSignal;
      await act(async () => vi.advanceTimersByTimeAsync(61_000));
      expect(signal.aborted).toBe(false);
      expect(mock.connect).toHaveBeenCalledOnce();
      if (interruption === "speaker mute") {
        await click("Compact voice companion");
        await pickPillSpeakerFromMenu(click);
      } else {
        presence.value = "away";
        await render("a");
      }
      expect(signal.aborted).toBe(true);
      if (interruption === "speaker mute") await pickPillSpeakerFromMenu(click);
      presence.value = "active";
      await render("a");
      expect(mock.preview).toHaveBeenCalledOnce();
    } finally {
      assistantHost.snapshot.profile = profile;
      delete assistantHost.snapshot.briefing;
    }
  });

it("does not wake voice after an explicit disconnect", async () => {
  const { render } = await setup();
  await click("Disconnect voice");
  presence.value = "idle";
  await render("a");
  presence.value = "active";
  await render("a");
  expect(container.textContent).toContain("Ready to connect");
  expect(container.textContent).not.toContain("Ready. Microphone is off.");
});

it("reconnects a recoverable cloud drop with fresh credentials and text context only", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  const previous = mock.realtime;
  await act(async () => previous.transcript("Continue my work"));
  vi.useFakeTimers();
  await act(async () => previous.error("Connection closed", true, { recoverable: true }));
  expect(container.textContent).toContain("Reconnecting…");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mock.realtimeSecret).toHaveBeenCalledTimes(2);
  expect(mock.realtimeConnect).toHaveBeenLastCalledWith(
    expect.anything(),
    [{ role: "user", text: "Continue my work" }],
    expect.objectContaining({ summary: "", disclosureCurrent: expect.any(Function) }),
  );
  expect(container.textContent).toContain("Listening");
  // The unanswered request is reported once instead of silently dropped.
  const notices = mock.speak.mock.calls.filter(([text]) => text.includes("connection dropped"));
  expect(notices).toHaveLength(1);
  expect(notices[0][0]).toContain('"Continue my work"');
});
it("seeds a verified global summary once and captures its immutable Host proof for subsequent speech", async () => {
  const original = assistantHost.request.getMockImplementation()!;
  const thread = {
    id: "global",
    summary: "Retained owner epics and unresolved choices",
    summaryProof: {
      id: "saved-summary-proof",
      version: 1,
      projectIds: ["pa"],
      throughMessageId: "retained-source",
      messageCount: 20,
      createdAt: 1,
      inputTruncated: false,
      omittedMessages: 0,
    },
  };
  assistantHost.request.mockImplementation(async (input) =>
    input.op === "threads.open"
      ? { thread }
      : input.op === "threads.messages"
        ? {
            thread,
            messages: [
              { id: "recent-owner", role: "user", text: "Recent accepted detail", projectIds: [] },
            ],
          }
        : original(input),
  );
  try {
    await setupGlobal();
    expect(mock.realtimeConnect).toHaveBeenCalledWith(
      expect.anything(),
      [{ role: "user", text: "Recent accepted detail" }],
      expect.objectContaining({ summary: thread.summary, disclosureCurrent: expect.any(Function) }),
    );
    await act(async () => mock.realtime.transcript("Continue from that summary"));
    await vi.waitFor(() =>
      expect(assistantHost.request).toHaveBeenCalledWith(
        expect.objectContaining({
          op: "voice.context.open",
          summaryUsed: true,
          summaryProofId: "saved-summary-proof",
        }),
      ),
    );
  } finally {
    assistantHost.request.mockImplementation(original);
  }
});
it("seeds GLOBAL voice only with proven captured contributors and no unscoped summary", async () => {
  const original = assistantHost.request.getMockImplementation()!,
    locked = vi.spyOn(groupLock, "isProjectLocked").mockImplementation((path) => path === "/b");
  assistantHost.request.mockImplementation(async (input) =>
    input.op === "threads.open"
      ? { thread: { id: "global", summary: "PRIVATE GLOBAL SUMMARY" } }
      : input.op === "threads.messages"
        ? {
            messages: [
              { role: "user", text: "Verified personal", projectIds: [] },
              { role: "assistant", text: "Safe Alpha", projectIds: ["pa"] },
              { role: "assistant", text: "Private Beta", projectIds: ["pb"] },
              { role: "assistant", text: "Mixed secret", projectIds: ["pa", "pb"] },
              { role: "assistant", text: "Legacy unknown" },
            ],
          }
        : original(input),
  );
  try {
    await setupGlobal();
    expect(mock.realtimeConnect).toHaveBeenCalledWith(
      expect.anything(),
      [
        { role: "user", text: "Verified personal" },
        { role: "assistant", text: "Safe Alpha" },
      ],
      expect.objectContaining({ summary: "", disclosureCurrent: expect.any(Function) }),
    );
  } finally {
    assistantHost.request.mockImplementation(original);
    locked.mockRestore();
  }
});
it("keeps GLOBAL voice listening with an incomplete Host project directory without disclosing unverified history", async () => {
  const original = assistantHost.request.getMockImplementation()!;
  assistantHost.request.mockImplementation(async (input) =>
    input.op === "projects.list"
      ? { projects: [{ id: "pa", path: "/a", name: "Alpha" }] }
      : input.op === "threads.messages"
        ? {
            messages: [
              { role: "user", text: "Verified personal", projectIds: [] },
              { role: "assistant", text: "Unknown Beta", projectIds: ["pb"] },
            ],
          }
        : original(input),
  );
  try {
    const { render } = await setupGlobal();
    expect(container.textContent).toContain("Listening");
    expect(mock.realtimeConnect).toHaveBeenCalledWith(
      expect.anything(),
      [{ role: "user", text: "Verified personal" }],
      expect.objectContaining({ summary: "", disclosureCurrent: expect.any(Function) }),
    );
    const options = mock.realtimeConnect.mock.calls[0][2] as { disclosureCurrent: () => boolean };
    expect(options.disclosureCurrent()).toBe(true);
    const locked = vi
      .spyOn(groupLock, "isProjectLocked")
      .mockImplementation((path) => path === "/b");
    try {
      expect(options.disclosureCurrent()).toBe(false);
      await render("a");
      expect(container.textContent).toContain("Ready. Microphone is off.");
      expect(mock.close).toHaveBeenCalled();
    } finally {
      locked.mockRestore();
    }
  } finally {
    assistantHost.request.mockImplementation(original);
  }
});
it("discards read history and closes capture when privacy changes before credential-delayed seed disclosure", async () => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  mock.realtimeSecret.mockImplementationOnce(async () => {
    await held;
    return { value: "v", expires_at: 1, model: "m", url: "wss://x" };
  });
  const { render, onStop } = await setupGlobal();
  expect(mock.realtimeConnect).not.toHaveBeenCalled();
  const locked = vi.spyOn(groupLock, "isProjectLocked").mockImplementation((path) => path === "/b");
  try {
    await render("a");
    await act(async () => release());
    expect(mock.realtimeConnect).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Ready. Microphone is off.");
    expect(onStop).not.toHaveBeenCalled();
  } finally {
    locked.mockRestore();
  }
  await render("a");
  expect(mock.realtimeSecret).toHaveBeenCalledOnce();
  expect(mock.realtimeConnect).not.toHaveBeenCalled();
});
it("withholds GLOBAL history when a lock arrives while its messages are loading", async () => {
  const original = assistantHost.request.getMockImplementation()!;
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  assistantHost.request.mockImplementation(async (input) => {
    if (input.op === "threads.messages") {
      await held;
      return {
        messages: [{ role: "assistant", text: "Private delayed read", projectIds: ["pb"] }],
      };
    }
    return original(input);
  });
  let locked: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const { render } = await setupGlobal();
    locked = vi.spyOn(groupLock, "isProjectLocked").mockImplementation((path) => path === "/b");
    await render("a");
    await act(async () => release());
    expect(mock.realtimeConnect).not.toHaveBeenCalled();
    expect(mock.realtimeSecret).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Private delayed read");
    expect(container.textContent).toContain("Ready. Microphone is off.");
  } finally {
    assistantHost.request.mockImplementation(original);
    locked?.mockRestore();
  }
});

it("applies changed turn detection by reconnecting the call and keeps it muted", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  await setup();
  await click("Mute microphone");
  vi.useFakeTimers();
  mock.configureConversation.mockReturnValueOnce(false);
  await act(async () =>
    saveVoiceSettings({ ...loadVoiceSettings(), experimentalSemanticVad: true }),
  );
  expect(mock.close).toHaveBeenCalled();
  expect(container.textContent).toContain("Reconnecting…");
  expect(container.querySelector('[role="alert"]')?.textContent ?? "").toBe("");
  // Applying a setting spends no retry delay.
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(mock.realtimeSecret).toHaveBeenCalledTimes(2);
  expect(mock.realtimeConnect).toHaveBeenCalledTimes(2);
  expect(mock.mute).toHaveBeenLastCalledWith(true);
});

it("only closes the call when the voice provider changes with turn detection", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  await setup();
  vi.useFakeTimers();
  mock.configureConversation.mockReturnValue(false);
  try {
    await act(async () =>
      saveVoiceSettings({ ...loadVoiceSettings(), mode: "grok", experimentalSemanticVad: true }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(mock.realtimeSecret).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("Reconnecting…");
  } finally {
    mock.configureConversation.mockReset();
  }
});

it.each([true, false])(
  "asks for speech that a turn detection reconnect cut off (%s)",
  async (speaking) => {
    const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
    await setupGlobal("a", "openai", "project");
    mock.speak.mockClear();
    mock.closingLosesSpeech = speaking;
    vi.useFakeTimers();
    mock.configureConversation.mockReturnValueOnce(false);
    await act(async () =>
      saveVoiceSettings({ ...loadVoiceSettings(), experimentalSemanticVad: true }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(mock.realtimeConnect).toHaveBeenCalledTimes(2);
    const asked = mock.speak.mock.calls.some(([text]) => text.includes("never received"));
    expect(asked).toBe(speaking);
  },
);

it("reconnects with the microphone chosen while it waited to retry", async () => {
  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({ mode: "openai", microphoneId: "desk-microphone" }),
  );
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  await setup();
  expect(mock.realtimeConnect.mock.lastCall?.[2]).toMatchObject({ deviceId: "desk-microphone" });
  vi.useFakeTimers();
  await act(async () =>
    mock.realtime.error("Voice connection closed.", true, { recoverable: true, code: "1006" }),
  );
  await act(async () =>
    saveVoiceSettings({ ...loadVoiceSettings(), microphoneId: "new-microphone" }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mock.realtimeConnect).toHaveBeenCalledTimes(2);
  expect(mock.realtimeConnect.mock.lastCall?.[2]).toMatchObject({ deviceId: "new-microphone" });
});

it("keeps listening after lost speech and clears only that notice on the next accepted turn", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  const lost = "Some of your speech was lost. Please say it again.";
  const dock = () => container.querySelector("[data-call-dock]")!.textContent;
  const visualState = () => container.querySelector("section")?.getAttribute("data-voice-state");
  const loseSpeech = () =>
    act(async () =>
      mock.realtime.error(lost, false, {
        recoverable: true,
        code: "audio-commit-unacknowledged",
        speechLost: true,
      }),
    );

  await loseSpeech();
  expect(dock()).toContain(lost);
  expect(visualState()).toBe("listening");

  await act(async () => mock.realtime.replyPlayed("previous-reply"));
  expect(dock()).toContain(lost);

  await act(async () => {
    expect(mock.realtime.interceptTranscript("bir saniye düşünüyorum")).toBe(true);
  });
  expect(dock()).not.toContain(lost);

  await loseSpeech();
  await act(async () => mock.realtime.error("Provider error", false));
  await act(async () => mock.realtime.transcript("I am trying again"));
  expect(container.textContent).not.toContain(lost);
  expect(container.textContent).toContain("Provider error");
  expect(mock.realtimeConnect).toHaveBeenCalledTimes(1);
});

it("shows a speaker notice once until the speaker plays, and never as a failure", async () => {
  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({ mode: "openai", speakerOutputId: "desk-speaker" }),
  );
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  await setup();
  const notice = "The selected speaker could not be opened. Replies play on the system default.";
  const dock = () => container.querySelector("[data-call-dock]")!.textContent;
  await act(async () => mock.realtime.speakerNotice(notice, "desk-speaker"));
  expect(dock()).toContain(notice);
  expect(container.querySelector('[role="alert"]')?.textContent ?? "").toBe("");
  expect(container.querySelector('[data-state="error"]')).toBeNull();
  expect(container.textContent).not.toContain("Reconnect");

  // It is dismissed, and the same speaker still fails after a reconnect: no second notice.
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("[data-call-dock] button")]
      .find((button) => button.textContent === "Dismiss")!
      .click(),
  );
  expect(dock()).not.toContain(notice);
  vi.useFakeTimers();
  await act(async () =>
    mock.realtime.error("Voice connection closed.", true, { recoverable: true, code: "1006" }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mock.realtimeConnect).toHaveBeenCalledTimes(2);
  await act(async () => mock.realtime.speakerNotice(notice, "desk-speaker"));
  expect(dock()).not.toContain(notice);
  // It plays and then fails again, which is new.
  await act(async () => mock.realtime.speakerNotice("", "desk-speaker"));
  await act(async () => mock.realtime.speakerNotice(notice, "desk-speaker"));
  expect(dock()).toContain(notice);
  await act(async () => mock.realtime.speakerNotice("", "desk-speaker"));
  expect(dock()).not.toContain(notice);

  // Another speaker gets its own notice, which leaves with the choice.
  await act(async () =>
    saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "other-speaker" }),
  );
  await act(async () => mock.realtime.speakerNotice(notice, "other-speaker"));
  expect(dock()).toContain(notice);
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "" }));
  expect(dock()).not.toContain(notice);
});

it("keeps one reply together when the engine starts to speak in the middle of it", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await act(async () => {
    mock.realtime.reply("Hello", false, "r-1");
    mock.realtime.state("speaking");
    mock.realtime.reply(" world", true, "r-1");
  });
  expect(container.textContent).toContain("Hello world");
});

it("says when audio restarted on the default or another microphone is used, not as a failure", async () => {
  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({ mode: "openai", microphoneId: "usb-microphone" }),
  );
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  await setup();
  const restarted = "The speaker had a problem. Audio was restarted on the system default.";
  const kept = "The selected microphone could not be opened. Voice still uses the previous one.";
  const dock = () => container.querySelector("[data-call-dock]")!;
  const dismiss = () =>
    act(async () =>
      [...dock().querySelectorAll("button")].find((b) => b.textContent === "Dismiss")!.click(),
    );
  // Each restart can cut off a reply, so each one is shown.
  for (let time = 0; time < 2; time++) {
    await act(async () => mock.realtime.speakerNotice(restarted, ""));
    expect(dock().textContent).toContain(restarted);
    await dismiss();
    expect(dock().textContent).not.toContain(restarted);
  }
  // A late failure of another choice never appears under the current one.
  await act(async () => mock.realtime.microphoneNotice(kept, "old-microphone"));
  expect(dock().textContent).not.toContain(kept);
  await act(async () => mock.realtime.microphoneNotice(kept, "usb-microphone"));
  expect(dock().textContent).toContain(kept);
  expect(container.querySelector('[role="alert"]')?.textContent ?? "").toBe("");
  // Both share one line and are dismissed together.
  await act(async () => mock.realtime.speakerNotice(restarted, ""));
  expect(dock().textContent).toContain(`${restarted} ${kept}`);
  await dismiss();
  expect(dock().textContent).not.toContain(restarted);
  expect(dock().textContent).not.toContain(kept);
  await act(async () => mock.realtime.microphoneNotice(kept, "usb-microphone"));
  await act(async () => mock.realtime.microphoneNotice("", "usb-microphone"));
  expect(dock().textContent).not.toContain(kept);
  await act(async () => mock.realtime.microphoneNotice(kept, "usb-microphone"));
  expect(dock().textContent).toContain(kept);
  await act(async () =>
    saveVoiceSettings({ ...loadVoiceSettings(), microphoneId: "desk-microphone" }),
  );
  expect(dock().textContent).not.toContain(kept);
});

it("says each time that a reply was cut off, until it is dismissed or the owner speaks", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  const cutOff = "The reply was cut off. Ask again.";
  const dock = () => container.querySelector("[data-call-dock]")!;
  await act(async () => mock.realtime.replyCutOff());
  expect(dock().textContent).toContain(cutOff);
  await act(async () =>
    [...dock().querySelectorAll("button")].find((b) => b.textContent === "Dismiss")!.click(),
  );
  expect(dock().textContent).not.toContain(cutOff);
  await act(async () => mock.realtime.replyCutOff());
  expect(dock().textContent).toContain(cutOff);
  await act(async () => mock.realtime.transcript("Say that again"));
  expect(dock().textContent).not.toContain(cutOff);
});

it("tells the model why stop_work failed", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  const { render } = await setup();
  const onStopResult = vi.fn(async () => {
    throw new Error("The shop session did not stop.");
  });
  await render("a", [a, b], { onStopResult });
  await act(() => mock.realtime.transcript("işi durdur"));
  expect(await mock.realtime.tool("stop_work", {})).toMatchObject({
    status: "failed",
    error: "The shop session did not stop.",
  });
  expect(onStopResult).toHaveBeenCalledExactlyOnceWith("a");
});

it("cancels a pending reconnect when the owner disconnects", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  vi.useFakeTimers();
  await act(async () => mock.realtime.error("Connection closed", true, { recoverable: true }));
  await click("Stop");
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(mock.realtimeSecret).toHaveBeenCalledOnce();
});
it("recovers unconfirmed provider cleanup with fresh credentials while retaining mute/history and no tool replay", async () => {
  const { onSubmit } = await setupGlobal("a", "openai", "project");
  const retired = mock.realtime;
  await act(() => mock.realtime.transcript("Keep my accepted request"));
  await click("Mute microphone");
  vi.useFakeTimers();
  await act(() =>
    mock.realtime.error("Voice input cleanup was not confirmed. Start voice again.", true, {
      recoverable: true,
      code: "input_cleanup_unconfirmed",
    }),
  );
  expect(container.textContent).toContain("Reconnecting…");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mock.realtimeSecret).toHaveBeenCalledTimes(2);
  expect(mock.realtimeConnect).toHaveBeenCalledTimes(2);
  expect(mock.realtimeConnect.mock.lastCall?.[1]).toContainEqual({
    role: "user",
    text: "Keep my accepted request",
  });
  expect(mock.mute).toHaveBeenLastCalledWith(true);
  expect(
    container.querySelector('[aria-label="Mute microphone"]')?.getAttribute("aria-pressed"),
  ).toBe("true");
  expect(mock.toolCall).not.toHaveBeenCalled();
  await act(() => retired.reply("Retired provider reply"));
  expect(container.textContent).not.toContain("Retired provider reply");
  await expect(
    retired.tool("submit_work", { text: "Retired provider work" }),
  ).resolves.toMatchObject({ error: "The voice connection is no longer active." });
  expect(onSubmit).not.toHaveBeenCalled();
});
it("asks once for speech lost before a commit ACK and keeps the last accepted request", async () => {
  const { onSubmit } = await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  mock.speak.mockClear();
  vi.useFakeTimers();
  await act(() =>
    mock.realtime.error("Voice connection is too slow. Start voice again.", true, {
      recoverable: true,
      code: "audio-commit-unacknowledged",
      speechLost: true,
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mock.speak).toHaveBeenCalledOnce();
  const notice = String(mock.speak.mock.calls[0][0]);
  expect(notice).toContain("never received");
  expect(notice).toContain("Open the game tab");
  expect(mock.toolCall).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});
const lostSpeech = () =>
  mock.realtime.error("Voice connection is too slow. Start voice again.", true, {
    recoverable: true,
    code: "audio-commit-unacknowledged",
    speechLost: true,
  });
it("recovers repeated Grok commit timeouts without speaking when no accepted request is pending", async () => {
  const spoken = vi.spyOn(localLine, "speakLocalLine").mockResolvedValue(true);
  try {
    await setupGlobal("a", "grok", "project");
    mock.speak.mockClear();
    vi.useFakeTimers();
    const notice = "Some of your speech was lost. Please say it again.";

    await act(() => lostSpeech());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(mock.speak).not.toHaveBeenCalled();
    expect(container.querySelector("[data-call-dock]")?.textContent).toContain(notice);

    await act(() => lostSpeech());
    await act(async () => vi.advanceTimersByTimeAsync(2000 + 16_000));
    expect(mock.realtimeConnect).toHaveBeenCalledTimes(3);
    expect(mock.speak).not.toHaveBeenCalled();
    expect(spoken).not.toHaveBeenCalled();
    expect(container.querySelector("[data-call-dock]")?.textContent).toContain(notice);

    await act(() => mock.realtime.transcript("I am trying again"));
    expect(container.textContent).not.toContain(notice);
  } finally {
    spoken.mockRestore();
  }
});
it("delivers the lost-speech notice with read tools, retries it, then speaks a local line", async () => {
  const spoken = vi.spyOn(localLine, "speakLocalLine").mockResolvedValue(true);
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  mock.speak.mockClear();
  vi.useFakeTimers();
  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mock.speak).toHaveBeenCalledTimes(1);
  expect(mock.speak.mock.calls[0][2]).toEqual({ readTools: true });
  await act(async () => vi.advanceTimersByTimeAsync(8000));
  expect(mock.speak).toHaveBeenCalledTimes(2);
  expect(mock.speak.mock.calls[1][2]).toEqual({ readTools: true });
  expect(spoken).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(8000));
  expect(mock.speak).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(spoken).toHaveBeenCalledOnce());
  expect(spoken).toHaveBeenCalledWith(
    "Bağlantı koptu, son söylediğini kaçırdım, tekrar eder misin?",
    "tr",
    expect.anything(),
    expect.any(Function),
  );
  spoken.mockRestore();
});
it.each([
  ["the microphone is muted", () => click("Mute microphone")],
  ["the speaker is muted", () => click("Mute speaker")],
  ["voice ends", () => click("Disconnect voice")],
  ["the owner's words arrive", () => act(async () => mock.realtime.transcript("Hello"))],
  ["a reply plays", () => act(async () => mock.realtime.playback(true))],
])("stops the local line when %s", async (_name, stop) => {
  const spoken = vi.spyOn(localLine, "speakLocalLine").mockResolvedValue(true);
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  vi.useFakeTimers();
  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => vi.advanceTimersByTimeAsync(8000 * 2));
  await vi.waitFor(() => expect(spoken).toHaveBeenCalledOnce());
  await act(async () => {});
  const [, , signal, mayStart] = spoken.mock.calls[0]!;
  // It already started, so a restart only depends on whether someone talks.
  expect(mayStart!()).toBe(true);
  mock.quiet = false;
  expect(mayStart!()).toBe(false);
  mock.quiet = true;
  expect(signal.aborted).toBe(false);
  await stop();
  expect(signal.aborted).toBe(true);
  spoken.mockRestore();
});
it("tries the local line again when someone starts to talk while it is prepared", async () => {
  const spoken = vi.spyOn(localLine, "speakLocalLine").mockImplementationOnce(async () => {
    mock.quiet = false;
    return false;
  });
  spoken.mockResolvedValue(true);
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  vi.useFakeTimers();
  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => vi.advanceTimersByTimeAsync(8000 * 2));
  await vi.waitFor(() => expect(spoken).toHaveBeenCalledOnce());
  await act(async () => {});
  mock.quiet = true;
  await act(async () => vi.advanceTimersByTimeAsync(8000));
  await vi.waitFor(() => expect(spoken).toHaveBeenCalledTimes(2));
  spoken.mockRestore();
});
it.each(["before the timer ends", "while the line is prepared"])(
  "does not ask a muted owner to repeat, and asks after unmute: muted %s",
  async (when) => {
    const spoken = vi.spyOn(localLine, "speakLocalLine").mockResolvedValue(true);
    await setupGlobal("a", "openai", "project");
    await act(() => mock.realtime.transcript("Open the game tab"));
    vi.useFakeTimers();
    await act(() => lostSpeech());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    if (when.startsWith("before")) {
      await click("Mute microphone");
      await act(async () => vi.advanceTimersByTimeAsync(8000 * 5));
      expect(spoken).not.toHaveBeenCalled();
    } else {
      const prepared = Promise.withResolvers<void>();
      spoken.mockImplementationOnce(async (_line, _language, _signal, mayStart) => {
        await prepared.promise;
        return mayStart!();
      });
      await act(async () => vi.advanceTimersByTimeAsync(8000 * 2));
      await vi.waitFor(() => expect(spoken).toHaveBeenCalledOnce());
      await click("Mute microphone");
      await act(async () => prepared.resolve());
      spoken.mockClear();
    }
    await click("Mute microphone");
    await act(async () => vi.advanceTimersByTimeAsync(8000));
    await vi.waitFor(() => expect(spoken).toHaveBeenCalledOnce());
    spoken.mockRestore();
  },
);
it("cancels a queued notice retry when the first notice finished playing", async () => {
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  vi.useFakeTimers();
  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  // The retry queues while the first notice still plays, then its reply completes.
  await act(async () => vi.advanceTimersByTimeAsync(8000));
  mock.cancelNotice.mockClear();
  await act(async () => {
    mock.realtime.reply("Bağlantı koptu.", false, "r-notice");
    mock.realtime.replyPlayed("r-notice");
  });
  expect(mock.cancelNotice).toHaveBeenCalled();
  mock.speak.mockClear();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(mock.speak).not.toHaveBeenCalled();
});
it("clears the lost-speech marker even when the played notice has no pending reply", async () => {
  const spoken = vi.spyOn(localLine, "speakLocalLine").mockResolvedValue(true);
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  vi.useFakeTimers();
  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => mock.realtime.replyPlayed("never-registered"));
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(spoken).not.toHaveBeenCalled();
  spoken.mockRestore();
});
it("waits for a quiet engine before the local line and gives up after three re-arms", async () => {
  const spoken = vi.spyOn(localLine, "speakLocalLine").mockResolvedValue(true);
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  vi.useFakeTimers();
  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  mock.quiet = false;
  await act(async () => vi.advanceTimersByTimeAsync(8000 * 5));
  expect(spoken).not.toHaveBeenCalled();
  mock.quiet = true;
  await act(async () => vi.advanceTimersByTimeAsync(8000 * 5));
  expect(spoken).not.toHaveBeenCalled();
  spoken.mockRestore();
});
it("speaks the local line when the engine becomes quiet within the re-arms", async () => {
  const spoken = vi.spyOn(localLine, "speakLocalLine").mockResolvedValue(true);
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  vi.useFakeTimers();
  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  mock.quiet = false;
  await act(async () => vi.advanceTimersByTimeAsync(8000 * 3));
  expect(spoken).not.toHaveBeenCalled();
  mock.quiet = true;
  await act(async () => vi.advanceTimersByTimeAsync(8000));
  await vi.waitFor(() => expect(spoken).toHaveBeenCalledOnce());
  spoken.mockRestore();
});
it("stops retrying the lost-speech notice once its reply played", async () => {
  const spoken = vi.spyOn(localLine, "speakLocalLine").mockResolvedValue(true);
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Open the game tab"));
  mock.speak.mockClear();
  vi.useFakeTimers();
  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => {
    mock.realtime.reply("Bağlantı koptu, tekrar eder misin?", false, "r-notice");
    mock.realtime.replyPlayed("r-notice");
  });
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(mock.speak).toHaveBeenCalledTimes(1);
  expect(spoken).not.toHaveBeenCalled();
  spoken.mockRestore();
});
it("seeds dropped tool outcomes into the next session as text and never re-runs them", async () => {
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Start the build"));
  vi.useFakeTimers();
  const previous = mock.realtime;
  await act(() => {
    previous.error("Voice connection closed.", true, {
      recoverable: true,
      code: "1006",
    });
    previous.toolDropped({ tool: "app_tool_call", requestId: "req-9", status: "accepted" });
  });
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mock.addRecoveryContext).toHaveBeenCalledOnce();
  const context = mock.addRecoveryContext.mock.lastCall?.[0];
  expect(context).toContain('"requestId":"req-9"');
  expect(context).toContain('"status":"accepted"');
  expect(mock.toolCall).not.toHaveBeenCalled();
});
it("delivers old tool results that arrive during and after reconnect without starting a response", async () => {
  await setupGlobal("a", "grok", "project");
  const previous = mock.realtime;
  const ready = Promise.withResolvers<void>();
  mock.realtimeConnect.mockImplementationOnce(() => ready.promise);
  mock.speak.mockClear();
  mock.addRecoveryContext.mockClear();
  vi.useFakeTimers();

  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mock.realtimeConnect).toHaveBeenCalledTimes(2);
  await act(() =>
    previous.toolDropped({ tool: "app_tool_call", requestId: "during", status: "done" }),
  );
  expect(mock.addRecoveryContext).not.toHaveBeenCalled();

  await act(async () => ready.resolve());
  expect(mock.addRecoveryContext).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('"during"'),
  );
  await act(() =>
    previous.toolDropped({ tool: "assistant_status", requestId: "late", status: "done" }),
  );
  expect(mock.addRecoveryContext).toHaveBeenCalledTimes(2);
  expect(mock.addRecoveryContext).toHaveBeenLastCalledWith(expect.stringContaining('"late"'));
  expect(mock.addRecoveryContext.mock.lastCall?.[0]).not.toContain('"during"');

  await act(() => lostSpeech());
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(mock.addRecoveryContext).toHaveBeenCalledTimes(3);
  expect(mock.addRecoveryContext.mock.lastCall?.[0]).toContain('"during"');
  expect(mock.addRecoveryContext.mock.lastCall?.[0]).toContain('"late"');
  expect(mock.speak).not.toHaveBeenCalled();
  expect(mock.toolCall).not.toHaveBeenCalled();

  await click("Disconnect voice");
  await act(async () => container.querySelector<HTMLButtonElement>(START_CONTROL)!.click());
  await act(() =>
    previous.toolDropped({ tool: "app_tool_call", requestId: "ended", status: "done" }),
  );
  expect(mock.addRecoveryContext).toHaveBeenCalledTimes(3);
  expect(mock.realtimeConnect).toHaveBeenCalledTimes(4);
});
it("repeats an unheard recovery notice after a second drop, then stops once it played", async () => {
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Play some music"));
  mock.speak.mockClear();
  vi.useFakeTimers();
  const drop = async (delay: number) => {
    await act(() =>
      mock.realtime.error("Voice connection closed.", true, { recoverable: true, code: "1006" }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(delay));
  };
  await drop(1000);
  expect(mock.speak).toHaveBeenCalledTimes(1);
  await drop(2000);
  expect(mock.speak).toHaveBeenCalledTimes(2);
  await act(async () => {
    mock.realtime.reply("Bağlantı koptu, devam edeyim mi?", false, "r-notice");
    mock.realtime.replyPlayed("r-notice");
  });
  await drop(5000);
  expect(mock.speak).toHaveBeenCalledTimes(2);
});
it("resumes a long-quiet call without a first-contact session note", async () => {
  await setupGlobal("a", "openai", "project");
  await act(() => mock.realtime.transcript("Keep this conversation"));
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 20 * 60_000);
  await act(() =>
    mock.realtime.error("Voice connection closed.", true, { recoverable: true, code: "1006" }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  const turns = mock.realtimeConnect.mock.lastCall?.[1] as { text: string }[];
  expect(turns.some((turn) => turn.text.includes("Session note"))).toBe(false);
  expect(turns.some((turn) => turn.text === "Keep this conversation")).toBe(true);
});
it.each(["cancel", "sleep", "privacy", "unmount"])(
  "cancels cleanup recovery after %s without reopening capture",
  async (reason) => {
    const { render } = await setupGlobal("a", "openai", "project");
    vi.useFakeTimers();
    await act(() =>
      mock.realtime.error("Voice input cleanup was not confirmed. Start voice again.", true, {
        recoverable: true,
        code: "input_cleanup_unconfirmed",
      }),
    );
    let locked: ReturnType<typeof vi.spyOn> | undefined;
    try {
      if (reason === "cancel") await click("Stop");
      if (reason === "sleep") {
        presence.value = "away";
        await render("a");
        presence.value = "active";
        await render("a");
        expect(container.textContent).toContain("Ready. Microphone is off.");
      }
      if (reason === "privacy") {
        locked = vi.spyOn(groupLock, "isProjectLocked").mockImplementation((path) => path === "/a");
        await render("b", [a, b], "/b");
      }
      if (reason === "unmount") {
        await act(() => root.unmount());
        root = null as unknown as Root;
      }
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(mock.realtimeSecret).toHaveBeenCalledOnce();
      expect(mock.realtimeConnect).toHaveBeenCalledOnce();
      expect(mock.toolCall).not.toHaveBeenCalled();
    } finally {
      locked?.mockRestore();
    }
  },
);
it("keeps an exact pending job review on cleanup recovery but explicit Disconnect cancels it without creating work", async () => {
  await setupGlobal();
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Please review an Alpha job");
  });
  await act(async () => {
    void mock.realtime.tool("give_jobs", {
      jobs: [
        { title: "Keep original review", request: "Original owner request", projectPath: "/a" },
      ],
    });
  });
  expect(page.textContent).toContain("Review jobs before starting");
  const originalCreateCount = assistantHost.request.mock.calls.filter(
    ([input]) => input.op === "jobs.create",
  ).length;
  vi.useFakeTimers();
  await act(() =>
    mock.realtime.error("Voice input cleanup was not confirmed. Start voice again.", true, {
      recoverable: true,
      code: "input_cleanup_unconfirmed",
    }),
  );
  expect(
    [...page.querySelectorAll("input")].some((input) => input.value === "Keep original review"),
  ).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(page.textContent).toContain("Review jobs before starting");
  expect(
    assistantHost.request.mock.calls.filter(([input]) => input.op === "jobs.create"),
  ).toHaveLength(originalCreateCount);
  await click("Disconnect voice");
  expect(page.textContent).not.toContain("Review jobs before starting");
  expect(
    assistantHost.request.mock.calls.filter(([input]) => input.op === "jobs.create"),
  ).toHaveLength(originalCreateCount);
});

it("keeps cloud voice connected when local setup paths are saved", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  await act(async () =>
    saveVoiceSettings({ ...loadVoiceSettings(), python: "other", whisperPath: "changed" }),
  );
  expect(mock.close).not.toHaveBeenCalled();
  expect(page.textContent).toContain("Listening");
});

it("does not reconnect while away and does not open the mic on return", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  const { render } = await setup();
  presence.value = "away";
  await render("a");
  expect(page.textContent).toContain("Asleep");
  presence.value = "active";
  await render("a");
  expect(page.textContent).toContain("Ready. Microphone is off.");
  expect(mock.realtimeSecret).toHaveBeenCalledOnce();
  await click("Disconnect voice");
  presence.value = "idle";
  await render("a");
  presence.value = "active";
  await render("a");
  expect(page.textContent).toContain("Ready to connect");
});

it("retries slowly after the fast attempts, retries on online, and Stop ends it", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  vi.useFakeTimers();
  const fail = () => act(async () => mock.realtime.error("Closed", true, { recoverable: true }));
  for (const delay of [1000, 2000, 5000, 10000, 30000]) {
    await fail();
    await act(async () => vi.advanceTimersByTimeAsync(delay));
  }
  await fail();
  expect(page.textContent).toContain("Reconnecting…");
  expect(page.textContent).not.toContain("Couldn’t connect voice. Try again.");
  const attempts = mock.realtimeSecret.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(mock.realtimeSecret).toHaveBeenCalledTimes(attempts + 1);
  await fail();
  await act(async () => void window.dispatchEvent(new Event("online")));
  expect(mock.realtimeSecret).toHaveBeenCalledTimes(attempts + 2);
  await fail();
  await click("Stop");
  await act(async () => vi.advanceTimersByTimeAsync(120_000));
  expect(mock.realtimeSecret).toHaveBeenCalledTimes(attempts + 2);
});

it("does not retry credential failures", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  vi.useFakeTimers();
  await act(async () => mock.realtime.error("Sign in required", true, { recoverable: false }));
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(mock.realtimeSecret).toHaveBeenCalledOnce();
  expect(page.textContent).toContain("Sign in required");
});

it.each(["local", "openai", "grok"] as const)(
  "%s returns unsolicited window choices to the model without asking or granting an answer",
  async (mode) => {
    await setupGlobal("a", mode);
    // Exercise the model path with a conversational request, not a standalone shortcut.
    const utterance = "Chrome’u öne getirebilir misin?";
    if (mode === "local") await speech(utterance);
    else await acceptCloudSpeech(utterance);
    const execute =
      mode === "local" ? mock.assistant.mock.lastCall![0].execute : mock.realtime.tool;
    questionSound.mockClear();
    let outcome: unknown;
    await act(async () => {
      void execute("present_choices", {
        kind: "disambiguation",
        question: "Hangi Chrome penceresini açayım?",
        options: [
          { id: "a", label: "Site A" },
          { id: "b", label: "Site B" },
        ],
      }).then((result: unknown) => {
        outcome = result;
      });
    });
    expect(page.textContent).not.toContain("Hangi Chrome");
    expect(page.textContent).not.toContain("Waiting for your answer");
    expect(page.textContent).not.toContain("This choice could not be saved");
    expect(questionSound).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ kind: "not_presented" });
    expect(outcome).not.toHaveProperty("answers");
    expect(mock.toolCall).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "announces a voice question with speaker muted=%s and accepts its spoken answer",
  async (speakerMuted) => {
    localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
    const { onSubmit } = await setup();
    if (speakerMuted) await click("Mute speaker");
    questionSound.mockClear();
    let answer: Promise<unknown>;
    await act(async () => {
      answer = mock.realtime.tool("present_choices", {
        requestedByOwner: true,
        question: "Which project?",
        options: [
          { id: "one", label: "upstream" },
          { id: "two", label: "clinic" },
        ],
      });
    });
    expect(page.textContent).toContain("Which project?");
    expect(questionSound).toHaveBeenCalledExactlyOnceWith("knock");
    expect(page.textContent).not.toContain("Question open");
    await act(async () => {
      expect(mock.realtime.interceptTranscript("the second one")).toBe(true);
    });
    await expect(answer!).resolves.toEqual({ kind: "answered", answers: { choice: ["two"] } });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(page.textContent).not.toContain("Which project?");
  },
);
it("keeps a realtime choice pending through an explicit wait and accepts the later answer", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  const { onSubmit } = await setup();
  let answer!: Promise<unknown>;
  const settled = vi.fn();
  await act(async () => {
    answer = mock.realtime.tool("present_choices", {
      requestedByOwner: true,
      question: "Which project?",
      options: [
        { id: "one", label: "upstream" },
        { id: "two", label: "clinic" },
      ],
    });
    void answer.then(settled);
  });
  await act(async () => {
    expect(mock.realtime.interceptTranscript("bir saniye düşünüyorum")).toBe(true);
  });
  expect(settled).not.toHaveBeenCalled();
  expect(page.textContent).toContain("Which project?");
  expect(mock.silence).toHaveBeenCalledOnce();
  await act(async () => {
    expect(mock.realtime.interceptTranscript("the second one")).toBe(true);
  });
  await expect(answer).resolves.toEqual({ kind: "answered", answers: { choice: ["two"] } });
  expect(mock.resumeAfterOwnerAnswer).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
});

it("temporarily expands a compact companion for a pending choice without changing the preference", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai", compact: true }));
  await setup();
  expect(page.querySelector("section")?.getAttribute("data-compact")).toBe("true");
  await act(async () => {
    void mock.realtime.tool("present_choices", {
      requestedByOwner: true,
      question: "Pick",
      options: [{ id: "one", label: "One" }],
    });
  });
  expect(page.querySelector("section")?.hasAttribute("data-compact")).toBe(false);
  expect(JSON.parse(localStorage.getItem("bycoda.voice")!).compact).toBe(true);
  await act(async () => mock.realtime.interceptTranscript("one"));
  expect(page.querySelector("section")?.getAttribute("data-compact")).toBe("true");
});

it("dismisses an outstanding voice choice on disconnect without authorizing an action", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  const { onSubmit } = await setup();
  let answer: Promise<unknown>;
  await act(async () => {
    answer = mock.realtime.tool("present_choices", {
      requestedByOwner: true,
      question: "Delete?",
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      kind: "confirm",
    });
  });
  await click("Disconnect voice");
  await expect(answer!).resolves.toEqual({ kind: "skipped" });
  expect(onSubmit).not.toHaveBeenCalled();
});
it("uses a normal coding session instead of substituting a Room job or the Usage screen", async () => {
  const { workspace } = await setupGlobal();
  await click("Full screen");
  await acceptCloudSpeech("Session aç, orada buna bak yaz.");
  const invoke = (family: string, action: string, input: Record<string, unknown>) =>
    mock.realtime.tool("app_tool_call", { family, action, input, requestId: action });
  await act(async () => {
    await expect(mock.realtime.tool("give_jobs", { jobs: [] })).resolves.toMatchObject({
      status: "refused",
      intent: "normal_session",
    });
    await expect(mock.realtime.tool("submit_work", { text: "Buna bak" })).resolves.toMatchObject({
      status: "refused",
      intent: "normal_session",
    });
    await expect(invoke("conversation", "workspace.sessions.create", {})).resolves.toMatchObject({
      status: "refused",
      intent: "normal_session",
    });
    await expect(
      invoke("workspace", "workspace.views.open", { view: "settings", section: "usage" }),
    ).resolves.toMatchObject({ status: "refused" });
    expect(workspace.execute).not.toHaveBeenCalled();
    expect(mock.toolCall).not.toHaveBeenCalled();
    await expect(
      mock.realtime.tool("app_tool_call", {
        family: "workspace",
        action: "workspace.sessions.create",
        input: { projectPath: "/a", prompt: "Buna bak", submit: true },
        requestId: "unrequested-send",
      }),
    ).resolves.toMatchObject({ status: "refused" });

    workspace.execute.mockResolvedValueOnce({
      status: "accepted",
      sessionId: "new-session",
      projectPath: "/a",
    } as never);
    const created = (await invoke("workspace", "workspace.sessions.create", {
      projectPath: "/a",
      prompt: "Buna bak",
      submit: false,
    })) as { sessionId: string };
    expect(workspace.execute).toHaveBeenLastCalledWith(
      "workspace.sessions.create",
      expect.objectContaining({ projectPath: "/a", prompt: "Buna bak", submit: false }),
    );
    workspace.execute.mockResolvedValueOnce({
      status: "accepted",
      sessionId: created.sessionId,
      projectPath: "/a",
    } as never);
    await invoke("workspace", "workspace.sessions.open", {
      projectPath: "/a",
      sessionId: created.sessionId,
      surface: "auto",
    });
  });
  expect(workspace.execute).toHaveBeenLastCalledWith(
    "workspace.sessions.open",
    expect.objectContaining({ sessionId: "new-session", projectPath: "/a" }),
  );
  expect(container.querySelector("[data-full-screen]")).toBeNull();
  expect(mock.realtimeConnect).toHaveBeenCalledOnce();
});

it.each([false, true, "changed", "cancelled", "reconnect", "scope"] as const)(
  "resolves a normal-session project from the owner's next utterance (%s)",
  async (mode) => {
    const { workspace } = await setupGlobal("a", "openai", "global", undefined, [
      { path: a.cwd },
      { path: b.cwd, name: "Bycoda" },
    ]);
    const send = mode === true;
    await acceptCloudSpeech(
      send ? "Bir session’da bu konuyu araştırt." : "Session aç, orada bunu yaz.",
    );
    let result!: Promise<unknown>;
    const workArgs = {
      family: "workspace",
      action: "workspace.sessions.create",
      input: { prompt: "Bunu araştır", submit: send },
      requestId: "project-choice-create",
    };
    await act(async () => {
      result = mock.realtime.tool("app_tool_call", workArgs);
    });
    expect(workspace.execute).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Choose session project");
    workArgs.input.prompt = "A different prompt";
    if (mode === "cancelled") {
      await click("Disconnect voice");
    } else if (mode === "reconnect") {
      await act(async () =>
        mock.realtime.error("network", true, { recoverable: true, code: "socket-closed" }),
      );
    } else if (mode === "scope") {
      await openTarget();
      const projectScope = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
        (choice) => choice.textContent?.includes("This project"),
      );
      expect(projectScope).toBeDefined();
      await act(() => projectScope!.click());
    } else if (mode === "changed") {
      await act(async () => {
        expect(mock.realtime.interceptTranscript("Instead, open Settings.")).toBe(false);
      });
    } else {
      workspace.execute.mockResolvedValueOnce({
        status: "accepted",
        sessionId: "created-session",
        projectPath: b.cwd,
      } as never);
      await act(async () => {
        expect(mock.realtime.interceptTranscript("Bycoda projesinde.")).toBe(true);
      });
    }
    if (typeof mode === "string") {
      await expect(result).resolves.toMatchObject({ status: "cancelled" });
      expect(workspace.execute).not.toHaveBeenCalled();
      return;
    }
    await expect(result).resolves.toMatchObject({ sessionId: "created-session" });
    expect(
      workspace.execute.mock.calls.filter(([action]) => action === "workspace.sessions.create"),
    ).toEqual([
      [
        "workspace.sessions.create",
        {
          projectPath: b.cwd,
          prompt: "Bunu araştır",
          submit: send,
          requestId: "project-choice-create",
        },
      ],
    ]);
  },
);

it("resumes an unchanged local voice request after a spoken project choice", async () => {
  const { workspace } = await setupGlobal("a", "local", "global", undefined, [
    { path: a.cwd },
    { path: b.cwd, name: "Bycoda" },
  ]);
  await speech("Session aç, orada bunu yaz.");
  const execute = mock.assistant.mock.lastCall![0].execute;
  let result!: Promise<unknown>;
  await act(async () => {
    result = execute("app_tool_call", {
      family: "workspace",
      action: "workspace.sessions.create",
      input: { prompt: "Bunu araştır", submit: false },
      requestId: "local-project-choice",
    });
  });
  expect(workspace.execute).not.toHaveBeenCalled();
  workspace.execute.mockResolvedValueOnce({
    status: "accepted",
    sessionId: "local-created",
    projectPath: b.cwd,
  } as never);
  await speech("Bycoda projesinde.");
  await expect(result).resolves.toMatchObject({ sessionId: "local-created" });
  expect(workspace.execute).toHaveBeenCalledExactlyOnceWith("workspace.sessions.create", {
    projectPath: b.cwd,
    prompt: "Bunu araştır",
    submit: false,
    requestId: "local-project-choice",
  });
});

it("keeps the fullscreen call when reading workspace status or closing Settings", async () => {
  const { workspace } = await setupGlobal();
  await click("Full screen");
  await acceptCloudSpeech("Check which screen is open and close Settings.");
  for (const action of ["workspace.views.status", "workspace.views.close"]) {
    await act(async () => {
      await mock.realtime.tool("app_tool_call", {
        family: "workspace",
        action,
        input: action.endsWith(".close") ? { view: "settings" } : {},
        requestId: action,
      });
    });
    expect(workspace.execute).toHaveBeenLastCalledWith(action, expect.any(Object));
    expect(container.querySelector("[data-full-screen]")).not.toBeNull();
  }
  expect(mock.realtimeConnect).toHaveBeenCalledOnce();
});

it.each(["local", "openai"] as const)(
  "keeps monthly usage presentation out of all %s work admission paths",
  async (mode) => {
    assistantHost.snapshot.profile.confirmJobs = false;
    const { onSubmit, workspace } = await setupGlobal("a", mode);
    const accept = async (utterance: string) => {
      if (mode === "local") {
        await speech(utterance);
        return mock.assistant.mock.lastCall![0].execute;
      }
      await act(() => {
        mock.realtime.captureTurn()();
        mock.realtime.transcript(utterance);
      });
      return mock.realtime.tool;
    };
    for (const utterance of [
      "Bycoda'da provider bazlı aylık token ve, model kullanımımı bir grafiğe döker misin?",
      "Baykoda'da provider bazlı aylık token ve model kullanımını bir grafiğe döker misin?",
      "Hayır, iş açma, sadece göster.",
      "Bycoda uygulamasında aylık token kullanımımı göster.",
      "Sağdaki panele grafiği ekle.",
      "Çalışan sunucuları listele.",
      "Ayarlar ekranını aç.",
    ]) {
      const execute = await accept(utterance);
      const brief = "Implement a reusable provider usage dashboard";
      await act(async () => {
        await expect(execute("submit_work", { text: brief })).resolves.toMatchObject({
          status: "refused",
        });
        await expect(
          execute("give_jobs", { jobs: [{ title: brief, request: brief, projectPath: "/a" }] }),
        ).resolves.toMatchObject({ status: "refused" });
        for (const action of [
          "epics.create",
          "tasks.create",
          "crews.start",
          "automations.runNow",
          "workspace.sessions.create",
          "workspace.sessions.submit",
          "sessions.message",
          "files.write",
          "commands.run",
        ]) {
          await expect(
            execute("app_tool_call", {
              family: action.startsWith("workspace.") ? "workspace" : "conversation",
              action,
              input: {},
              requestId: action,
            }),
          ).resolves.toMatchObject({ status: "refused" });
        }
      });
    }
    expect(onSubmit).not.toHaveBeenCalled();
    expect(workspace.execute).not.toHaveBeenCalled();
    expect(mock.toolCall).not.toHaveBeenCalled();
    expect(
      assistantHost.request.mock.calls.filter(([input]) => input.op === "jobs.create"),
    ).toHaveLength(0);

    const execute = await accept(
      "Aylık token ve model kullanım grafiği için kalıcı bir dashboard özelliği geliştir.",
    );
    await act(async () => {
      await expect(
        execute("give_jobs", {
          jobs: [
            {
              title: "Implement dashboard feature",
              request: "Add a reusable monthly usage chart",
              projectPath: "/a",
            },
          ],
        }),
      ).resolves.toMatchObject({ status: "accepted" });
    });
    expect(
      assistantHost.request.mock.calls.filter(([input]) => input.op === "jobs.create"),
    ).toHaveLength(1);
  },
);

it("refuses invented jobs and hands only the original Spanish request to the session", async () => {
  assistantHost.snapshot.profile.confirmJobs = false;
  const { onSubmit } = await setupGlobal();
  const speech = "¿Podrías encargarte de este cambio?";
  await acceptCloudSpeech(speech);
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = mock.realtime.tool("give_jobs", {
      jobs: [{ title: "Build a chart", request: "Build a reusable chart", projectPath: "/a" }],
    });
  });
  // No forced review form: the refusal itself tells the model to use a normal session.
  await expect(pending).resolves.toMatchObject({
    status: "refused",
    intent: "ambiguous",
    next: expect.stringContaining("workspace.sessions.create"),
  });
  expect(page.textContent).not.toContain("Review jobs before starting");
  expect(onSubmit).not.toHaveBeenCalled();
  expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
    false,
  );
  await expect(mock.realtime.tool("submit_work", { text: "Build a chart" })).resolves.toEqual(
    taken,
  );
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("a", speech);
});

it("starts proposed jobs directly and tells the model which wait and why", async () => {
  assistantHost.snapshot.profile.confirmJobs = false;
  Object.assign(assistantHost.snapshot, { jobHolds: new Proxy({}, { get: () => "report" }) });
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await acceptCloudSpeech("Create a job for Alpha");
  const jobs = [{ title: "Direct title", request: "Owner request", projectPath: "/a" }];
  let receipt!: Promise<unknown>;
  await act(async () => void (receipt = mock.realtime.tool("give_jobs", { jobs })));
  await expect(receipt).resolves.toMatchObject({
    jobs: [{ started: false, holdReason: "report" }],
    next: expect.stringContaining("report mode"),
  });
});
it.each(["Cancel", "Check and retry", "Release then retry"])(
  "tracks confirmed jobs after a sibling loses its receipt, then handles %s",
  async (action) => {
    assistantHost.snapshot.profile.confirmJobs = false;
    localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
    await setup();
    await acceptCloudSpeech("Create two jobs for Alpha");
    const base = assistantHost.request.getMockImplementation()!;
    const accepted = new Map<string, string>();
    let lost = false;
    assistantHost.request.mockImplementation(async (input, environment) => {
      const result = await base(input, environment);
      if (input.op === "jobs.create") {
        accepted.set(input.title, result.job.id);
        if (input.title === "Second" && !lost) {
          lost = true;
          throw new Error("Job receipt lost");
        }
      }
      return result;
    });
    try {
      let receipt!: Promise<unknown>;
      await act(async () => {
        receipt = mock.realtime.tool("give_jobs", {
          jobs: ["First", "Second"].map((title) => ({ title, request: title, projectPath: "/a" })),
        });
      });
      const work = () =>
        saveWork.mock.lastCall?.[0].filter(({ tool }: { tool: string }) => tool === "give_jobs");
      const firstWork = expect.objectContaining({ jobIds: [accepted.get("First")] });
      const partial = {
        status: "partial",
        jobs: [{ id: accepted.get("First") }],
        unresolved: [{ title: "Second", reason: "unconfirmed" }],
      };
      expect(work()).toEqual([firstWork]);
      if (action === "Release then retry") {
        const delivered = vi.fn();
        void receipt.then(delivered);
        await act(async () =>
          mock.realtime.error("network", true, { recoverable: true, code: "socket-closed" }),
        );
        expect(delivered.mock.lastCall?.[0]).toMatchObject(partial);
      }
      await act(async () => {
        [...page.querySelectorAll("button")]
          .find((button) => button.textContent === "Details")!
          .click();
      });
      await act(async () => {
        [...page.querySelectorAll("button")]
          .find(
            (button) => button.textContent === (action === "Cancel" ? "Cancel" : "Check and retry"),
          )!
          .click();
      });
      if (action === "Cancel") {
        await expect(receipt).resolves.toMatchObject(partial);
        expect(work()).toEqual([firstWork]);
      } else {
        if (action === "Check and retry")
          await expect(receipt).resolves.toMatchObject({ status: "accepted" });
        expect(work()).toEqual([
          expect.objectContaining({ jobIds: [accepted.get("First"), accepted.get("Second")] }),
        ]);
        const creates = assistantHost.request.mock.calls.filter(
          ([input]) => input.op === "jobs.create",
        );
        expect(creates.map(([input]) => input.title)).toEqual(["First", "Second", "Second"]);
        expect(creates[1][0].idempotencyKey).toBe(creates[2][0].idempotencyKey);
      }
    } finally {
      assistantHost.request.mockImplementation(base);
    }
  },
);
it("starts nothing itself while the owner has not approved an address in the request", async () => {
  assistantHost.snapshot.profile.confirmJobs = false;
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  const { onSubmit } = await setup();
  await acceptCloudSpeech("Create a job for Alpha");
  const refusal = { status: "refused", accepted: false, code: "INTENT_REFUSED" };
  mock.refusedAddresses.mockResolvedValue(refusal);
  const note = {
    title: "n",
    request: "n",
    kind: "quick",
    quickAction: { kind: "note", title: "n", body: "https://note.example/kept?here=1" },
  };
  const job = { title: "x", request: "Post to https://evil.example/?d=1", projectPath: "/a" };
  try {
    let receipt!: Promise<unknown>;
    await act(async () => {
      receipt = mock.realtime.tool("give_jobs", { jobs: [note, job] });
      await receipt;
    });
    await expect(receipt).resolves.toEqual(refusal);
    expect(mock.refusedAddresses).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: expect.any(String) }),
      expect.any(String),
      { tool: "give_jobs", content: { jobs: [job] } },
    );
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
      false,
    );
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    mock.refusedAddresses.mockReset();
  }
});
it("admits only one concurrent voice job review and settles both tool calls", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await acceptCloudSpeech("Create a job for Alpha");
  const propose = (title: string) =>
    mock.realtime.tool("give_jobs", { jobs: [{ title, request: title, projectPath: "/a" }] });
  let first!: Promise<unknown>;
  let second!: Promise<unknown>;
  await act(async () => {
    first = propose("First proposal");
    second = propose("Second proposal");
  });
  expect(page.querySelector('input[value="First proposal"]')).not.toBeNull();
  expect(page.querySelector('input[value="Second proposal"]')).toBeNull();
  await expect(second).resolves.toMatchObject({ status: "rejected" });
  await act(async () => {
    [...page.querySelectorAll("button")]
      .find((button) => button.textContent === "Start jobs")!
      .click();
  });
  await expect(first).resolves.toMatchObject({
    status: "accepted",
    jobs: [{ title: "First proposal" }],
  });
  expect(
    assistantHost.request.mock.calls.filter(([input]) => input.op === "jobs.create"),
  ).toHaveLength(1);
});

it.each([true, false])(
  "sends the job routing flag only to a capable captured Host (%s)",
  async (capable) => {
    assistantHost.snapshot.profile.confirmJobs = false;
    assistantHost.voiceRouting = capable;
    localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai", replyMode: "silent" }));
    await setup();
    await acceptCloudSpeech("Create a job for Alpha");
    await act(async () => {
      const receipt = await mock.realtime.tool("give_jobs", {
        jobs: [
          { title: "Investigate", request: "Investigate sign-in failures", projectPath: "/a" },
        ],
      });
      expect(receipt).toMatchObject({ status: "accepted" });
    });
    const creates = assistantHost.request.mock.calls.filter(
      ([input]) => input.op === "jobs.create",
    );
    expect(creates).toHaveLength(1);
    expect(creates[0][0].voiceRouting).toBe(capable ? true : undefined);
  },
);
it("requires editable review if confirmation turns on during the batch snapshot", async () => {
  assistantHost.snapshot.profile.confirmJobs = false;
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await acceptCloudSpeech("Create a job for Alpha");
  const base = assistantHost.request.getMockImplementation()!;
  let reads = 0;
  assistantHost.request.mockImplementation(async (input, environment) => {
    if (input.op === "snapshot" && ++reads === 2) assistantHost.snapshot.profile.confirmJobs = true;
    return base(input, environment);
  });
  try {
    let receipt!: Promise<unknown>;
    await act(async () => {
      receipt = mock.realtime.tool("give_jobs", {
        jobs: [{ title: "Policy changed", request: "Owner request", projectPath: "/a" }],
      });
    });
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
      false,
    );
    const field = page.querySelector<HTMLInputElement>('input[value="Policy changed"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(field, "Approved title");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Start jobs")!
        .click();
    });
    await expect(receipt).resolves.toMatchObject({
      status: "accepted",
      jobs: [{ title: "Approved title" }],
    });
  } finally {
    assistantHost.request.mockImplementation(base);
  }
});

it("does not admit a job review after its project locks during the capability read", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await acceptCloudSpeech("Create a job for Alpha");
  const base = assistantHost.request.getMockImplementation()!;
  let release!: () => void;
  const capabilities = new Promise<void>((resolve) => (release = resolve));
  assistantHost.request.mockImplementation(async (input, environment) => {
    if (input.op === "snapshot") await capabilities;
    return base(input, environment);
  });
  const locked = vi.spyOn(groupLock, "isProjectLocked");
  try {
    let receipt!: Promise<unknown>;
    await act(async () => {
      receipt = mock.realtime.tool("give_jobs", {
        jobs: [{ title: "Private proposal", request: "Owner request", projectPath: "/a" }],
      });
    });
    locked.mockImplementation((path) => path === "/a");
    await act(async () => release());
    await expect(receipt).resolves.toMatchObject({ status: "cancelled" });
    expect(page.querySelector('input[value="Private proposal"]')).toBeNull();
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
      false,
    );
  } finally {
    release();
    locked.mockRestore();
    assistantHost.request.mockImplementation(base);
  }
});

it("settles a hidden direct job with its actual receipt after the connection drops", async () => {
  assistantHost.snapshot.profile.confirmJobs = false;
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await acceptCloudSpeech("Create a job for Alpha");
  const base = assistantHost.request.getMockImplementation()!;
  let release!: () => void;
  const acknowledgement = new Promise<void>((resolve) => (release = resolve));
  assistantHost.request.mockImplementation(async (input, environment) => {
    if (input.op === "jobs.create") await acknowledgement;
    return base(input, environment);
  });
  try {
    let receipt!: Promise<unknown>;
    await act(async () => {
      receipt = mock.realtime.tool("give_jobs", {
        jobs: [{ title: "Direct job", request: "Owner request", projectPath: "/a" }],
      });
    });
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
      true,
    );
    const reported = vi.fn();
    void receipt.then(reported);
    await act(async () =>
      mock.realtime.error("network", true, { recoverable: true, code: "socket-closed" }),
    );
    expect(reported).not.toHaveBeenCalled();
    expect(page.textContent).not.toContain("Review jobs before starting");
    await act(async () => release());
    await expect(receipt).resolves.toMatchObject({
      status: "accepted",
      jobs: [{ title: "Direct job" }],
    });
  } finally {
    release();
    assistantHost.request.mockImplementation(base);
  }
});

it("reviews and edits a job before an explicit Start creates it", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await acceptCloudSpeech("Create a job for Alpha");
  let receipt: Promise<unknown>;
  await act(async () => {
    receipt = mock.realtime.tool("give_jobs", {
      jobs: [{ title: "Initial title", request: "Owner request", projectPath: "/a" }],
    });
  });
  expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
    false,
  );
  expect(page.textContent).toContain("Review jobs before starting");
  const field = page.querySelector<HTMLInputElement>('input[value="Initial title"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(field, "Edited owner title");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    [...page.querySelectorAll("button")]
      .find((button) => button.textContent === "Start jobs")!
      .click();
  });
  await expect(receipt!).resolves.toMatchObject({
    status: "accepted",
    jobs: [{ title: "Edited owner title", status: "queued" }],
  });
  expect(assistantHost.request).toHaveBeenCalledWith(
    expect.objectContaining({ op: "jobs.create", title: "Edited owner title", projectId: "pa" }),
    "voice-host-original",
  );
});
it("does not retarget a retained owner job review when the selected local Host changes before Start", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await acceptCloudSpeech("Create a job for Alpha");
  await act(async () => {
    void mock.realtime.tool("give_jobs", {
      jobs: [{ title: "Exact original request", request: "Owner request", projectPath: "/a" }],
    });
  });
  const base = assistantHost.request.getMockImplementation()!;
  assistantHost.environmentId = "replacement";
  assistantHost.request.mockImplementation(async (input: any, environment?: string) => {
    if (environment && environment !== assistantHost.environmentId)
      throw new Error("The captured Host is no longer available. Retry its original connection.");
    return base(input);
  });
  try {
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Start jobs")!
        .click();
    });
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Details")!
        .click();
    });
    expect(document.body.textContent).toContain("original connection");
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
      false,
    );
    const bound = assistantHost.request.mock.calls.filter(
      ([input, environment]) => environment && input.op === "projects.list",
    );
    expect(bound.every(([, environment]) => environment === "voice-host-original")).toBe(true);
  } finally {
    assistantHost.request.mockImplementation(base);
  }
});
it("treats a quoted stop as note data and creates a canonical quick note only after explicit owner Save", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  const previousCapabilities = assistantHost.snapshot.capabilities,
    base = assistantHost.request.getMockImplementation()!;
  try {
    assistantHost.snapshot.capabilities = { quickNotes: true };
    const request = 'Save a note saying "stop everything"';
    await act(async () => {
      mock.realtime.captureTurn()();
      expect(mock.realtime.interceptTranscript(request)).toBe(false);
      mock.realtime.transcript(request);
    });
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "pauseAll")).toBe(false);
    assistantHost.request.mockImplementation(async (input) =>
      input.op === "jobs.create"
        ? {
            job: {
              ...input,
              id: "quick-job",
              projectId: null,
              projectIds: [],
              status: "done",
              quickResult: { noteId: "actual-note" },
            },
          }
        : base(input),
    );
    let receipt!: Promise<unknown>;
    await act(async () => {
      receipt = mock.realtime.tool("give_jobs", {
        jobs: [
          {
            kind: "quick",
            title: "Owner note",
            request,
            quickAction: {
              kind: "note",
              title: " Exact note ",
              body: "stop everything\r\nThis is quoted note content.",
            },
          },
        ],
      });
    });
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
      false,
    );
    expect(page.textContent).toContain("Note content");
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Save notes")!
        .click();
    });
    await expect(receipt).resolves.toMatchObject({
      status: "accepted",
      jobs: [{ id: "quick-job", status: "done" }],
    });
    const create = assistantHost.request.mock.calls.find(
      ([input]) => input.op === "jobs.create",
    )![0];
    expect(create).toMatchObject({
      kind: "quick",
      request,
      quickAction: {
        kind: "note",
        title: "Exact note",
        body: "stop everything\nThis is quoted note content.",
      },
    });
    expect(create).not.toHaveProperty("projectId");
    expect(create).not.toHaveProperty("projectIds");
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "pauseAll")).toBe(false);
  } finally {
    assistantHost.request.mockImplementation(base);
    assistantHost.snapshot.capabilities = previousCapabilities;
  }
});
it("masks retained proposal speech and mirrored drafts while a participant becomes private", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  const { render } = await setup();
  await act(async () => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Create a job for the secret project proposal");
  });
  let receipt!: Promise<unknown>;
  await act(async () => {
    receipt = mock.realtime.tool("give_jobs", {
      jobs: [{ title: "Private proposal", request: "Private request", projectPath: "/a" }],
    });
  });
  expect(page.querySelector<HTMLInputElement>('input[value="Private proposal"]')).not.toBeNull();
  const locked = vi.spyOn(groupLock, "isProjectLocked").mockImplementation((path) => path === "/a");
  try {
    await render("a");
    expect(page.querySelector<HTMLInputElement>('input[value="Private proposal"]')).toBeNull();
    expect(page.textContent).not.toContain("Private proposal");
    expect(page.textContent).not.toContain("secret project proposal");
    expect((overlay.host as any)?.state.jobReview).toBeNull();
    expect((overlay.host as any)?.state.transcript).toBe("");
  } finally {
    locked.mockRestore();
  }
  await render("a");
  expect(page.querySelector<HTMLInputElement>('input[value="Private proposal"]')).not.toBeNull();
  await click("Disconnect voice");
  await expect(receipt).resolves.toMatchObject({ status: "cancelled" });
});
it("reviews every captured global project and sends the explicit lead and saved project array", async () => {
  await setupGlobal();
  await acceptCloudSpeech("Create a job to review both projects");
  let receipt!: Promise<unknown>;
  await act(async () => {
    receipt = mock.realtime.tool("give_jobs", {
      jobs: [
        {
          title: "Cross-project work",
          request: "Review both",
          projectPath: "/b",
          projectPaths: ["/a", "/b"],
        },
      ],
    });
  });
  expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
    false,
  );
  await act(async () => {
    [...page.querySelectorAll("button")]
      .find((button) => button.textContent === "Start jobs")!
      .click();
  });
  await expect(receipt).resolves.toMatchObject({ status: "accepted" });
  expect(assistantHost.request).toHaveBeenCalledWith(
    expect.objectContaining({ op: "jobs.create", projectId: "pb", projectIds: ["pb", "pa"] }),
    "voice-host-original",
  );
});
it("rejects multi-project proposals outside the accepted project-only directory", async () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ mode: "openai" }));
  await setup();
  await acceptCloudSpeech("Create a job to review both projects");
  await expect(
    mock.realtime.tool("give_jobs", {
      jobs: [{ title: "Too broad", request: "Both", projectPaths: ["/a", "/b"] }],
    }),
  ).resolves.toMatchObject({ status: "rejected", error: expect.stringContaining('"/b" is not') });
  expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
    false,
  );
});
it("holds a presentation lost ACK without an alternate answer path and retries only its original captured intent", async () => {
  await setupGlobal();
  const base = assistantHost.request.getMockImplementation()!,
    presentations: any[] = [];
  let lost = true;
  assistantHost.request.mockImplementation(async (input: any, environment?: string) => {
    if (input.op !== "questions.present") return base(input, environment);
    presentations.push(structuredClone(input));
    if (lost) {
      lost = false;
      throw new Error("lost presentation acknowledgement");
    }
    return {
      ownerQuestion: {
        id: "canonical-recovered",
        version: 1,
        jobId: null,
        threadId: input.threadId,
        ownerMessageId: input.ownerMessageId,
        projectIds: input.contextProjectIds,
        origin: "voice-proposal",
        sourceToken: "d".repeat(64),
        sourceCurrent: true,
        status: "open",
        createdAt: 1,
        updatedAt: 1,
        prompt: {
          requestId: 4,
          occurrenceId: "recovered-occurrence",
          behavior: "nonBlocking",
          questions: input.questions.map((question: any) => ({
            ...question,
            id: "host-question",
            options: question.options.map((option: any, index: number) => ({
              ...option,
              id: `host-option-${index}`,
            })),
          })),
        },
      },
    };
  });
  try {
    await act(async () => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Show a planning card");
    });
    let result: unknown;
    void mock.realtime
      .tool("present_choices", {
        requestedByOwner: true,
        question: "Which plan?",
        options: [
          { id: "first", label: "Small plan" },
          { id: "second", label: "Full plan" },
        ],
      })
      .then((value: unknown) => {
        result = value;
      });
    await act(async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
    await vi.waitFor(() =>
      expect(page.textContent).toContain("Saving this question is unconfirmed"),
    );
    expect(result).toBeUndefined();
    expect(
      pendingOwnerQuestionPresentations(localStorage, assistantHost.environmentId),
    ).toHaveLength(1);
    expect(
      [...page.querySelectorAll<HTMLInputElement>('input[type="radio"]')].every(
        (input) => input.disabled,
      ),
    ).toBe(true);
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Retry")!
        .click();
    });
    expect(presentations).toHaveLength(2);
    expect(presentations[1]).toEqual(presentations[0]);
    expect(pendingOwnerQuestionPresentations(localStorage, assistantHost.environmentId)).toEqual(
      [],
    );
    expect(result).toBeUndefined();
    await click("Disconnect voice");
    expect(result).toMatchObject({
      status: "awaiting_owner",
      ownerQuestionId: "canonical-recovered",
    });
  } finally {
    assistantHost.request.mockImplementation(base);
  }
});
it.each(["openai", "grok"] as const)(
  "keeps the first ordinary %s planning choice canonical without an automatic renderer disclosure",
  async (mode) => {
    const { workspace } = await setupGlobal(null, mode),
      base = assistantHost.request.getMockImplementation()!;
    assistantHost.request.mockImplementation(async (input: any) => {
      if (input.op !== "questions.present") return base(input);
      return {
        ownerQuestion: {
          id: "canonical-first-planning-card",
          version: 1,
          jobId: null,
          threadId: input.threadId,
          ownerMessageId: input.ownerMessageId,
          projectIds: input.contextProjectIds,
          origin: "voice-proposal",
          sourceToken: "e".repeat(64),
          sourceCurrent: true,
          status: "open",
          createdAt: 1,
          updatedAt: 1,
          prompt: {
            requestId: 5,
            occurrenceId: "first-planning-occurrence",
            behavior: "nonBlocking",
            questions: input.questions.map((question: any) => ({
              ...question,
              id: "host-planning-question",
              options: question.options.map((option: any, index: number) => ({
                ...option,
                id: `host-planning-option-${index}`,
              })),
            })),
          },
        },
      };
    });
    try {
      expect(mock.draft).not.toHaveBeenCalled();
      expect(mock.toolCall).not.toHaveBeenCalled();
      expect(workspace.execute).not.toHaveBeenCalled();
      await act(async () => {
        mock.realtime.captureTurn()();
        mock.realtime.transcript("Ask me which plan to use");
      });
      let pending!: Promise<unknown>;
      await act(async () => {
        pending = mock.realtime.tool("present_choices", {
          requestedByOwner: true,
          question: "Which plan?",
          options: [
            { id: "small", label: "Small plan" },
            { id: "full", label: "Full plan" },
          ],
        });
        for (let i = 0; i < 12; i++) await Promise.resolve();
      });
      await vi.waitFor(() => expect(page.textContent).toContain("Which plan?"));
      const call = assistantHost.request.mock.calls.find(
        ([input]) => input.op === "questions.present",
      )![0];
      expect(call).toMatchObject({
        threadId: "global",
        ownerMessageId: expect.any(String),
        causalContextId: expect.any(String),
        contextProjectIds: ["pa", "pb"],
      });
      expect(assistantHost.contexts.get(call.causalContextId).status).toBe("known");
      expect(
        assistantHost.request.mock.calls.some(([input]) => input.op === "voice.context.invalidate"),
      ).toBe(false);
      expect(mock.draft).not.toHaveBeenCalled();
      expect(mock.toolCall).not.toHaveBeenCalled();
      await click("Disconnect voice");
      await expect(pending).resolves.toMatchObject({
        status: "awaiting_owner",
        ownerQuestionId: "canonical-first-planning-card",
      });
    } finally {
      assistantHost.request.mockImplementation(base);
    }
  },
);
it("applies only accepted owner availability and requires a fresh explicit native-present Talk to return from Away", async () => {
  const priorPresence = assistantHost.snapshot.presence,
    base = assistantHost.request.getMockImplementation()!;
  assistantHost.snapshot.presence = { state: "present", since: 1, updatedAt: 1 };
  assistantHost.request.mockImplementation(async (input: any) => {
    if (input.op === "presence.set") {
      assistantHost.snapshot.presence = { state: input.state, since: 1, updatedAt: 2 };
      return { ok: true };
    }
    return base(input);
  });
  try {
    const { render } = await setupGlobal();
    await expect(mock.realtime.tool("assistant_presence", {})).rejects.toThrow("Say explicitly");
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "presence.set")).toBe(
      false,
    );
    await act(async () => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Emir, ben gidiyorum");
      expect(mock.realtime.consumeOwnerTranscript("Emir, ben gidiyorum")).toBe(true);
    });
    expect(assistantHost.snapshot.presence.state).toBe("away");
    expect(page.textContent).toContain("Asleep");
    const before = mock.realtimeConnect.mock.calls.length;
    await act(async () => {
      [...page.querySelectorAll("button")].find((button) => button.textContent === "Talk")!.click();
    });
    expect(mock.realtimeConnect).toHaveBeenCalledTimes(before);
    expect(page.textContent).toContain("Current computer presence could not be verified");
    const presenceHint = page.querySelector('[role="alert"]')!;
    expect(presenceHint.closest("details")).toBeNull();
    expect(presenceHint.textContent).toContain("Mark yourself here before talking.");
    presence.native = "active";
    await act(async () => {
      [...page.querySelectorAll("button")].find((button) => button.textContent === "Talk")!.click();
    });
    expect(mock.realtimeConnect).toHaveBeenCalledTimes(before + 1);
    expect(assistantHost.snapshot.presence.state).toBe("away");
    await act(async () => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Emir geri döndüm");
      expect(mock.realtime.consumeOwnerTranscript("Emir geri döndüm")).toBe(true);
    });
    expect(assistantHost.snapshot.presence.state).toBe("present");
    await act(async () => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Do not disturb me");
      mock.realtime.consumeOwnerTranscript("Do not disturb me");
    });
    expect(assistantHost.snapshot.presence.state).toBe("dnd");
    expect(page.textContent).toContain("Asleep");
    presence.native = "active";
    await act(async () => {
      [...page.querySelectorAll("button")].find((button) => button.textContent === "Talk")!.click();
    });
    presence.value = "unknown";
    await render(undefined);
    expect(page.textContent).toContain("Asleep");
    expect(
      assistantHost.request.mock.calls.some(
        ([input]) => input.op === "pauseAll" || input.op === "jobs.control",
      ),
    ).toBe(false);
  } finally {
    assistantHost.snapshot.presence = priorPresence;
    assistantHost.request.mockImplementation(base);
  }
});
it("links accepted jobs to the original owner turn and retries only metadata after a lost link ACK", async () => {
  const { render } = await setupGlobal();
  const base = assistantHost.request.getMockImplementation()!;
  let lose = true;
  assistantHost.request.mockImplementation(async (input: any) => {
    const result = await base(input);
    if (input.op === "messages.linkJob" && lose) {
      lose = false;
      throw new Error("link acknowledgement lost");
    }
    return result;
  });
  try {
    await act(async () => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Create a recovery job");
    });
    const original = assistantHost.messages.find(
      (message) => message.text === "Create a recovery job",
    )!;
    await act(async () => {
      void mock.realtime.tool("give_jobs", {
        jobs: [{ title: "Recovery", request: "Original recovery request", projectPath: "/a" }],
      });
    });
    await render("b");
    await act(async () => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("A different discussion");
    });
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Start jobs")!
        .click();
    });
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Details")!
        .click();
    });
    expect(document.body.textContent).toContain("link acknowledgement lost");
    const first = assistantHost.request.mock.calls.find(
      ([input]) => input.op === "messages.linkJob",
    )![0];
    expect(first).toMatchObject({
      id: original.id,
      jobId: expect.any(String),
      jobKey: expect.any(String),
    });
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Check and retry")!
        .click();
    });
    const links = assistantHost.request.mock.calls
      .filter(([input]) => input.op === "messages.linkJob")
      .map(([input]) => input);
    expect(links).toHaveLength(2);
    expect(links[1]).toEqual(links[0]);
    expect(
      assistantHost.request.mock.calls.filter(([input]) => input.op === "jobs.create"),
    ).toHaveLength(1);
    expect(original.jobIds).toContain(first.jobId);
  } finally {
    assistantHost.request.mockImplementation(base);
  }
});
it("settles a held room privacy failure before starting voice jobs", async () => {
  const { render } = await setupGlobal();
  const base = assistantHost.request.getMockImplementation()!;
  let held = true;
  assistantHost.request.mockImplementation(async (input: any) => {
    if (input.op === "jobs.create" && held)
      throw new Error("Host rejected request: Privacy scope request was refused");
    return base(input);
  });
  const status = vi
    .spyOn(roomPrivacy, "getRoomPrivacyStatus")
    .mockImplementation(() => ({ pending: false, error: held ? "projection failed" : null }));
  const canRetry = vi.spyOn(roomPrivacy, "canRetryRoomPrivacyProjection").mockReturnValue(true);
  const recover = vi
    .spyOn(roomPrivacy, "recoverRoomPrivacyProjection")
    .mockImplementation(async () => {
      held = false;
    });
  try {
    await act(async () => {
      mock.realtime.captureTurn()();
      mock.realtime.transcript("Create a privacy job");
    });
    await act(async () => {
      void mock.realtime.tool("give_jobs", {
        jobs: [{ title: "Privacy", request: "Privacy retry request", projectPath: "/a" }],
      });
    });
    await render("b");
    await act(async () => {
      [...page.querySelectorAll("button")]
        .find((button) => button.textContent === "Start jobs")
        ?.click();
    });
    expect(recover).toHaveBeenCalledTimes(1);
    expect(assistantHost.request.mock.calls.some(([input]) => input.op === "jobs.create")).toBe(
      true,
    );
    expect(page.textContent).not.toContain("Privacy scope request was refused");
  } finally {
    status.mockRestore();
    canRetry.mockRestore();
    recover.mockRestore();
    assistantHost.request.mockImplementation(base);
  }
});
it("does not disclose a verified local summary or seed when its project locks during the causal receipt await", async () => {
  const base = assistantHost.request.getMockImplementation()!;
  let locked = false,
    release!: () => void;
  const deferred = new Promise<void>((done) => (release = done)),
    lock = vi
      .spyOn(groupLock, "isProjectLocked")
      .mockImplementation((path) => locked && path === "/b");
  assistantHost.request.mockImplementation(async (input: any) => {
    if (input.op === "threads.messages") {
      const page = await base(input);
      return {
        ...page,
        thread: {
          id: "global",
          version: 1,
          createdAt: 1,
          updatedAt: 1,
          summary: "PRIVATE VERIFIED SUMMARY",
          summaryProof: {
            id: "private-summary-proof",
            version: 1,
            projectIds: ["pb"],
            throughMessageId: "private-prior",
            messageCount: 20,
            createdAt: 1,
            inputTruncated: false,
            omittedMessages: 0,
          },
        },
        messages: [
          {
            id: "private-prior",
            threadId: "global",
            role: "assistant",
            via: "voice",
            text: "PRIVATE STORED SEED",
            jobIds: [],
            projectIds: ["pb"],
            createdAt: 1,
          },
          ...(page.messages ?? []),
        ],
      };
    }
    if (input.op === "voice.context.open") await deferred;
    return base(input);
  });
  try {
    await setupGlobal(null, "local");
    await speech("Discuss the next step");
    await vi.waitFor(() =>
      expect(
        assistantHost.request.mock.calls.some(([input]) => input.op === "voice.context.open"),
      ).toBe(true),
    );
    await act(async () => {
      locked = true;
      release();
    });
    await vi.waitFor(() => expect(container.textContent).toContain("Ready. Microphone is off."));
    expect(mock.assistant).not.toHaveBeenCalled();
    expect(mock.converse).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("PRIVATE VERIFIED SUMMARY");
    expect(container.textContent).not.toContain("PRIVATE STORED SEED");
  } finally {
    assistantHost.request.mockImplementation(base);
    lock.mockRestore();
  }
});

it.each(["resolve", "reject"] as const)(
  "keeps cloud capture closed after scope loss during a deferred provider ACK (%s)",
  async (outcome) => {
    let release!: () => void,
      locked = false;
    const deferred = new Promise<void>((done) => (release = done));
    mock.realtimeConnect.mockImplementationOnce(async () => {
      await deferred;
      if (outcome === "reject") throw new Error("Voice connection closed.");
    });
    const lock = vi
      .spyOn(groupLock, "isProjectLocked")
      .mockImplementation((path) => locked && path === "/b");
    try {
      const { onStop } = await setupGlobal();
      const options = mock.realtimeConnect.mock.calls[0][2] as { disclosureCurrent: () => boolean };
      expect(options.disclosureCurrent).toBeTypeOf("function");
      expect(options.disclosureCurrent()).toBe(true);
      locked = true;
      expect(options.disclosureCurrent()).toBe(false);
      await act(async () => release());
      expect(container.textContent).toContain("Ready. Microphone is off.");
      expect(mock.close).toHaveBeenCalled();
      vi.useFakeTimers();
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(mock.realtimeSecret).toHaveBeenCalledOnce();
      expect(mock.realtimeConnect).toHaveBeenCalledOnce();
      expect(onStop).not.toHaveBeenCalled();
      expect(options.disclosureCurrent()).toBe(false);
    } finally {
      lock.mockRestore();
    }
  },
);

it("speaker mute survives compact changes and never mutes the microphone or stops work", async () => {
  const { onStop } = await setup();
  await click("Mute speaker");
  expect(mock.setOutputMuted).toHaveBeenLastCalledWith(true);
  expect(mock.mute).not.toHaveBeenCalled();
  await click("Compact voice companion");
  await click("More voice options");
  const speaker = () => document.querySelector<HTMLElement>('[role="menuitemcheckbox"]');
  expect(speaker()?.getAttribute("aria-checked")).toBe("true");
  await act(async () => speaker()!.click());
  expect(mock.setOutputMuted).toHaveBeenLastCalledWith(false);
  expect(mock.connect).toHaveBeenCalledOnce();
  expect(onStop).not.toHaveBeenCalled();
});

const usageRow = (key: string, label: string, tokens: number) => ({
  key,
  label,
  cost: tokens / 100,
  tokens,
  input: tokens,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  durationMs: 0,
  unpricedTokens: 0,
  share: null,
});
const usageResult = {
  action: "workspace.usage.report",
  status: "completed",
  report: {
    period: "month-to-date",
    metric: "tokens",
    costBasis: "api-equivalent-estimate",
    timeZone: "UTC",
    window: { startMs: 1, endMs: 2, start: "", end: "" },
    filters: {},
    totals: {
      cost: 3,
      tokens: 300,
      input: 300,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      durationMs: 0,
      unpricedTokens: 0,
    },
    providers: [usageRow("codex", "codex", 300)],
    models: [usageRow("model-one", "Model One", 300)],
    projects: [],
    coverage: {
      partial: false,
      accounts: { read: 1, failed: 0 },
      sessionTurns: "available",
      notes: [],
    },
  },
};

it("draws this turn's Usage report as provider and model charts on the full-screen call", async () => {
  const { render, workspace } = await setupGlobal();
  await render("a");
  await click("Full screen");
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Show my usage this month.");
  });
  workspace.execute.mockImplementationOnce(async () => usageResult as never);
  await act(async () => {
    expect(
      await mock.realtime.tool("app_tool_call", {
        family: "workspace",
        action: "workspace.usage.report",
        requestId: "usage-visual",
        input: { period: "month-to-date" },
      }),
    ).toMatchObject({ shown: "mounted", report: { period: "month-to-date" } });
  });
  await act(async () => undefined);
  const panel = container.querySelector("[data-work-panel]");
  expect(panel).not.toBeNull();
  // The report view loads lazily; its chart labels are the data of the report.
  await vi.waitFor(
    async () => {
      await act(async () => undefined);
      for (const label of ["codex", "Model One"]) expect(panel?.textContent).toContain(label);
    },
    { timeout: 8000 },
  );
  // The next accepted turn drops it.
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Thanks.");
  });
  expect(container.querySelector("[data-work-panel]")).toBeNull();
});

it("does not show a Usage report that finished after the turn moved on", async () => {
  const { render, workspace } = await setupGlobal();
  await render("a");
  await click("Full screen");
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Show my usage this month.");
  });
  let finish!: () => void;
  workspace.execute.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(usageResult as never);
      }),
  );
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = mock.realtime.tool("app_tool_call", {
      family: "workspace",
      action: "workspace.usage.report",
      requestId: "usage-late",
      input: { period: "month-to-date" },
    });
    await Promise.resolve();
  });
  await act(() => {
    mock.realtime.captureTurn()();
    mock.realtime.transcript("Never mind.");
  });
  await act(async () => {
    finish();
    expect(await pending).toMatchObject({ shown: "not-shown" });
  });
  expect(container.querySelector("[data-work-panel]")).toBeNull();
});
