import { describe, expect, it } from "vitest";
import { shouldWaitForVoice } from "../src/features/voice/model/voiceSpeechPolicy";
import { parseVoiceChoice, spokenVoiceChoice } from "../src/features/voice/model/voiceChoices";
import { TalkerWork } from "../src/shared/model/voice-realtime/talkerWork";
import { silenceRefusal } from "../src/shared/model/voice-realtime/talkerCalls";
import { isTalkerTool } from "../src/shared/model/voice-realtime/voiceRelay";
import { voiceSearchClauses } from "../src/shared/model/voice-realtime/voiceFeatureLexicon";
import {
  mayDeliverVoiceBriefing,
  type VoiceBriefingDelivery,
} from "../src/features/voice/model/voiceBriefing";
import type { AssistantProfile } from "../src/shared/model/host-contracts/assistant";
import en from "../src/shared/i18n/locales/en.json";
import tr from "../src/shared/i18n/locales/tr.json";
import de from "../src/shared/i18n/locales/de.json";
import es from "../src/shared/i18n/locales/es.json";
import fr from "../src/shared/i18n/locales/fr.json";
import ja from "../src/shared/i18n/locales/ja.json";
import pt from "../src/shared/i18n/locales/pt.json";
import zh from "../src/shared/i18n/locales/zh-CN.json";

// Sanitized, hand-authored decision cases; no provider or tool is invoked.
describe("voice decision regression corpus", () => {
  it.each([
    "Bycoda'da provider bazlı aylık token ve model kullanımımı bir grafiğe döker misin?",
    "¿Podrías encargarte de este cambio?",
    "Commit the changes",
    "Run the tests",
    "Rename the file",
    "Delete that file",
    "Make the button blue",
    "Renomme ce fichier",
    "このファイルの名前を変更して",
  ])("forwards the chosen ask_assistant request unchanged: %s", async (request) => {
    const sent: string[] = [];
    const work = new TalkerWork({
      now: Date.now,
      newTaskId: () => "task",
      async send(text) {
        sent.push(text);
        return { status: "completed", text: "Done." };
      },
      steer: async () => false,
      stop: async () => false,
      failure: (error) => ({ status: "failed", text: String(error) }),
      ready() {},
    });
    expect((await work.ask(request)).status).toBe("result");
    expect(sent).toEqual([request]);
  });

  it.each([
    "workspace.sessions.submit",
    "workspace.sessions.create",
    "sessions.message",
    "give_jobs",
    "submit_work",
    "app_tool_call",
  ])("cannot dispatch %s directly as a talker tool", (name) => {
    expect(isTalkerTool(name)).toBe(false);
  });

  it.each(["tamam", "evet anladım", "okay", "bycoda'da"])(
    "keeps %s routable when addressed or answering an open question",
    (transcript) => {
      const turn = { addressed: false, awaitsOwner: false, transcript, lastReply: "Tamamlandı." };
      expect(silenceRefusal(turn)).toBeUndefined();
      expect(silenceRefusal({ ...turn, addressed: true })).toBeDefined();
      expect(silenceRefusal({ ...turn, awaitsOwner: true })).toBeDefined();
      expect(silenceRefusal({ ...turn, lastReply: "Hangisi?" })).toBeDefined();
      const choice = parseVoiceChoice({
        question: "Hangisi?",
        options: [{ id: "project", label: "Bycoda" }],
      });
      expect(spokenVoiceChoice(choice, transcript)).toBeUndefined();
      expect(spokenVoiceChoice(choice, "Bycoda")).toEqual({
        kind: "answered",
        answers: { choice: ["project"] },
      });
      expect(spokenVoiceChoice({ ...choice, kind: "confirm" }, "Bycoda")).toBeUndefined();
    },
  );

  it.each([
    ["bir saniye", true],
    ["Bir dakika düşünüyorum", true],
    ["let me think", true],
    ["one moment", true],
    ["bir saniye ekipleri aç", false],
    ["düşünüyorum ama aç", false],
    ["tamam", false],
    ["hayır, ekipleri", false],
    ["stop", true],
    ["stop the server", false],
    ["", false],
  ])("thinking pause %s: %s", (transcript, expected) => {
    expect(shouldWaitForVoice(transcript)).toBe(expected);
  });
  it.each([
    ["ekipleri", "crews"],
    ["ekiplerim", "crews"],
    ["ekipteki", "crews"],
    ["takımlar", "crews"],
    ["görevler", "tasks"],
    ["notlar", "notes"],
    ["projeler", "projects"],
    ["gelen kutusu", "inbox"],
    ["sunucular", "servers"],
    ["ayarlar", "settings"],
    ["クルー", "crews"],
    ["小队", "crews"],
    ["tâches", "tasks"],
    ["proyectos", "projects"],
  ])("search phrase %s maps to %s", (query, feature) => {
    expect(voiceSearchClauses(query).some((clause) => clause.feature === feature)).toBe(true);
  });
  it.each(["Kree", "ekipman", "görevdaş", "sunuculuk"])(
    'does not promote unrelated name "%s" to a feature',
    (query) => {
      expect(voiceSearchClauses(query).some((clause) => clause.feature)).toBe(false);
    },
  );
  it.each([en, tr, de, es, fr, ja, pt, zh])("recognizes supported locale UI labels", (locale) => {
    const labels = {
      Crew: "crews",
      Crews: "crews",
      Tasks: "tasks",
      Notes: "notes",
      Projects: "projects",
      Inbox: "inbox",
      Archive: "archive",
      Settings: "settings",
      Servers: "servers",
      Search: "search",
    } as const;
    for (const [key, feature] of Object.entries(labels)) {
      const label = locale[key as keyof typeof labels];
      expect(
        voiceSearchClauses(label).some((clause) => clause.feature === feature),
        `${key}: ${label}`,
      ).toBe(true);
    }
  });
});

const profile = { proactiveSpeech: "return", quietStart: 22, quietEnd: 8 } as AssistantProfile;
const eligible: VoiceBriefingDelivery = {
  profile,
  presence: "active",
  status: "ready",
  hold: false,
  hour: 10,
  now: 100_000,
  briefing: { id: "return-demo", createdAt: 99_000 },
  reason: "return",
  returnAt: 98_000,
  returnBriefingId: "return-demo",
  meaningful: true,
  conversationBusy: false,
  delivery: "pending",
};
describe("briefing decision regression corpus", () => {
  it.each([
    ["fresh identified return", {}, true],
    ["daily snapshot", { returnBriefingId: "daily" }, false],
    ["no observed return", { returnAt: undefined }, false],
    ["stale return", { now: 500_000 }, false],
    ["future snapshot", { briefing: { id: "return-demo", createdAt: 101_000 } }, false],
    ["empty snapshot", { meaningful: false }, false],
    ["busy conversation", { conversationBusy: true }, false],
    ["already delivered", { delivery: "delivered" }, false],
    ["interrupted delivery", { delivery: "interrupted" }, false],
    ["unknown delivery", { delivery: "unknown" }, false],
    ["unknown presence", { presence: "unknown" }, false],
    ["held", { hold: true }, false],
    ["quiet hours", { hour: 23 }, false],
    ["disabled", { profile: { ...profile, proactiveSpeech: "never" } }, false],
    [
      "important event enabled",
      { reason: "important", profile: { ...profile, proactiveSpeech: "important" } },
      true,
    ],
    ["important event disabled", { reason: "important" }, false],
  ] as Array<[string, Partial<VoiceBriefingDelivery>, boolean]>)(
    "%s",
    (_name, changes, expected) => {
      expect(mayDeliverVoiceBriefing({ ...eligible, ...changes })).toBe(expected);
    },
  );
});
