import { describe, expect, it } from "vitest";
import {
  prepareVoiceWorkCall,
  voiceCarriedWorkSpeech,
  voiceWorkRefusal,
} from "./voiceWorkAdmission";

const pacMan = "Ufak bi Pac-Man oyunu yaptır Emir.";
const createSession = (speech: string, prompt: string, previous?: string) =>
  voiceWorkRefusal(
    speech,
    "app_tool_call",
    "workspace.sessions.create",
    previous,
    { prompt, submit: true },
    "workspace",
  );

describe("voice session handoff before dispatch", () => {
  const speech = "Sepetteki rakamları sağa hizala.";
  it.each([
    ["workspace", "workspace.sessions.create", "prompt", { submit: true }],
    ["workspace", "workspace.sessions.submit", "text", { sessionId: "a" }],
    ["conversation", "sessions.message", "text", { sessionId: "a", mode: "steer", runId: "r" }],
  ] as const)(
    "keeps the owner's words, target and IDs for %s %s",
    (family, action, field, target) => {
      const input = {
        ...target,
        projectPath: "/p",
        requestId: "id",
        [field]: "Change all prices.",
      };
      const args = { family, action, requestId: "id", input };
      expect(prepareVoiceWorkCall(speech, "", "app_tool_call", args)).toEqual({
        args: { ...args, input: { ...input, [field]: speech } },
        refusal: undefined,
      });
      expect(input).toMatchObject({ [field]: "Change all prices." });
    },
  );

  it.each([
    "Sunucuyu başlat",
    "Resserre les colonnes du tableau.",
    "Move the footer below the chart",
  ])("passes an unfamiliar request through without model additions: %s", (text) => {
    expect(prepareVoiceWorkCall(text, "", "submit_work", { text: "Also publish it" })).toEqual({
      args: { text },
      refusal: undefined,
    });
  });

  it.each([
    "Evet.",
    "İzin ver.",
    "Başla",
    "Tamam!",
    "Hayır.",
    "Gönderme.",
    "Taslak kalsın.",
    "Sadece göster.",
    "Arka planda ne yaptın?",
    "Should we change it?",
    "Do it",
  ])("does not dispatch a new brief for %s", (text) => {
    expect(
      prepareVoiceWorkCall(text, "", "submit_work", { text: "Start a new task" }).refusal,
    ).toMatchObject({ accepted: false });
  });

  it("does not repair a malformed call, rewrite a draft or grant a job", () => {
    const draft = {
      family: "workspace",
      action: "workspace.sessions.create",
      input: { prompt: "Draft", submit: false },
    };
    expect(prepareVoiceWorkCall(speech, "", "app_tool_call", draft, true).args).toBe(draft);
    expect(prepareVoiceWorkCall(speech, "", "app_tool_call", draft).args).toBe(draft);
    expect(prepareVoiceWorkCall(speech, "", "submit_work", { text: " " }).refusal).toBeDefined();
    expect(prepareVoiceWorkCall(speech, "", "give_jobs", { jobs: [] }).refusal).toBeDefined();
  });
});

describe("voice work admission", () => {
  it.each([
    "Tamam, yaptırmaya başla seşinde dediğimi.",
    "Hani şu anki ne düzelttir.",
    "Şu anki oturumda bunu düzelttir.",
  ])("admits a spoken fix request and retains it for a short answer: %s", (speech) => {
    const brief = "Fix the layout described in the current conversation.";
    const carried = voiceCarriedWorkSpeech(speech);
    expect(carried).toBe(speech);
    expect(createSession(speech, brief)).toBeUndefined();
    expect(voiceWorkRefusal(speech, "submit_work", undefined, undefined, brief)).toBeUndefined();
    expect(createSession("Evet.", brief, carried)).toBeUndefined();
    expect(voiceWorkRefusal("Evet.", "submit_work", undefined, carried, brief)).toBeUndefined();
  });

  it.each(["Evet.", "Yaptırmaya başlama.", "Düzelttirme.", "Düzelttirsek mi?", "Düzelttirdin mi?"])(
    "does not authorize a new brief from %s",
    (speech) => {
      expect(voiceCarriedWorkSpeech(speech)).toBe("");
      expect(createSession(speech, "Fix the layout")).toMatchObject({ accepted: false });
    },
  );

  it.each([
    pacMan,
    "make me a small pac man game",
    "Bana bir todo uygulaması hazırlar mısın?",
    "Build a landing page for the clinic",
    "Bir mini oyun yap",
    "Can you set up a small script that renames the photos?",
  ])("treats the build request %j as work", (speech) => {
    expect(
      voiceWorkRefusal(speech, "submit_work", undefined, undefined, "A paraphrased brief"),
    ).toBe(undefined);
  });

  it.each([
    ["make me a chart of my token usage by model", "display"],
    ["Token kullanımımı modellere göre bir grafiğe döker misin?", "display"],
    ["Bu projede ne yaptın?", "ambiguous"],
    ["Did you build the game?", "ambiguous"],
    ["Uygulamayı tam ekran yap", "ambiguous"],
  ])("keeps %j out of work", (speech, intent) => {
    expect(voiceWorkRefusal(speech, "give_jobs")).toMatchObject({ accepted: false, intent });
  });

  it("keeps opening a desktop app a computer action", () => {
    expect(voiceWorkRefusal("Chrome'da uygulamayı aç", "give_jobs")).toMatchObject({
      intent: "computer_action",
    });
  });

  it.each([
    ["Chrome'u açma.", "desktop.launch"],
    ["O düğmeye tıklama.", "desktop.act"],
    ["Enter tuşuna basma.", "desktop.press"],
    ["Don't click that button.", "desktop.click"],
    ["Don't paste anything.", "desktop.clipboard"],
    ["Vazgeçtim.", "desktop.setValue"],
    ["Dur.", "desktop.act"],
    ["Should we open Chrome?", "desktop.launch"],
    ["Oturumu silme.", "workspace.sessions.delete"],
  ])("blocks a contradictory action after %j", (speech, action) => {
    const family = action.startsWith("workspace") ? "workspace" : "conversation";
    expect(
      voiceWorkRefusal(speech, "app_tool_call", action, "Chrome'u aç", {}, family),
    ).toMatchObject({ accepted: false });
  });

  it.each([
    ["Chrome'u aç", "desktop.launch"],
    ["Kaydet düğmesine tıkla", "desktop.act"],
    ["Hayır, sağdaki düğmeye bas", "desktop.press"],
    ["Tıklama, sadece ekrana bak", "desktop.snapshot"],
    ["Dur", "workspace.sessions.stop"],
  ])("allows the requested action after %j", (speech, action) => {
    expect(voiceWorkRefusal(speech, "app_tool_call", action)).toBeUndefined();
  });

  it("accepts a paraphrased brief for session work", () => {
    expect(
      createSession(pacMan, "Create a small Pac-Man game in the browser with a playable maze."),
    ).toBeUndefined();
    expect(
      voiceWorkRefusal(
        "make me a small pac man game",
        "app_tool_call",
        "workspace.sessions.submit",
        undefined,
        { text: "Build a minimal Pac-Man clone." },
        "workspace",
      ),
    ).toBeUndefined();
  });

  it("carries the work intent through a short answer to a pending question", () => {
    for (const answer of ["Yeni proje oluştur", "evet", "başlat", "sample-project", "ikincisi"]) {
      expect(createSession(answer, "Create a small Pac-Man game.", pacMan)).toBeUndefined();
      expect(voiceCarriedWorkSpeech(answer, pacMan)).toBe(pacMan);
    }
  });

  it("admits session work after a reconnect from the carried utterance alone", () => {
    expect(createSession("", "Create a small Pac-Man game.", pacMan)).toBeUndefined();
    expect(voiceWorkRefusal("", "submit_work", undefined, pacMan, "Pac-Man brief")).toBeUndefined();
    expect(createSession("", "Create a small Pac-Man game.")).toMatchObject({
      intent: "ambiguous",
    });
  });

  it("lets a later request replace or clear the carried one", () => {
    expect(voiceCarriedWorkSpeech("Fix the login bug", pacMan)).toBe("Fix the login bug");
    expect(voiceCarriedWorkSpeech("Sadece token kullanımını göster", pacMan)).toBe("");
    expect(voiceCarriedWorkSpeech("hayır", pacMan)).toBe("");
    expect(voiceCarriedWorkSpeech("bugün hava çok güzel değil mi sence Emir", pacMan)).toBe("");
    expect(
      voiceWorkRefusal("Sadece token kullanımını göster", "submit_work", undefined, pacMan, "x"),
    ).toMatchObject({ intent: "display" });
    expect(voiceWorkRefusal("hayır", "submit_work", undefined, pacMan, "x")).toMatchObject({
      intent: "ambiguous",
    });
  });

  it("keeps exact intent for tracked work families", () => {
    for (const action of ["epics.create", "tasks.create", "automations.create", "crews.start"])
      expect(
        voiceWorkRefusal(
          "evet",
          "app_tool_call",
          action,
          pacMan,
          { title: "Pac-Man" },
          "conversation",
        ),
      ).toMatchObject({ accepted: false });
    expect(voiceWorkRefusal("evet", "give_jobs", undefined, pacMan)).toMatchObject({
      intent: "ambiguous",
    });
    expect(
      voiceWorkRefusal(
        "sample-project",
        "app_tool_call",
        "tasks.create",
        "Create a task to fix the login",
        {
          title: "Fix login",
        },
      ),
    ).toBeUndefined();
  });

  it.each([
    "Şu görevleri hazırlar mısın?",
    "Bu işlerin görevlerini ayrı ayrı açar mısın?",
    "İki görev başlatabilir misin?",
  ])("recognizes the Turkish request %j for tracked work", (speech) => {
    expect(voiceWorkRefusal(speech, "give_jobs")).toBeUndefined();
    expect(voiceCarriedWorkSpeech(speech)).toBe(speech);
  });

  it.each(["Dur.", "Bekle.", "Şimdi değil.", "Dur bir saniye.", "Yeter.", "Durdur.", "Stop."])(
    "clears pending authority when the owner interrupts with %j",
    (speech) => {
      const previous = "Bu üç işi arka planda çalıştır.";
      expect(voiceCarriedWorkSpeech(speech, previous)).toBe("");
      expect(voiceWorkRefusal(speech, "give_jobs", undefined, previous)).toMatchObject({
        accepted: false,
      });
      expect(voiceWorkRefusal(speech, "submit_work", undefined, previous, speech)).toMatchObject({
        accepted: false,
      });
    },
  );

  it.each(["Görevleri oluşturma", "Görevi başlatmayın", "Don't fix the login bug"])(
    "keeps the negative request %j out of work",
    (speech) => {
      expect(voiceWorkRefusal(speech, "give_jobs")).toMatchObject({ accepted: false });
      expect(voiceCarriedWorkSpeech(speech, "Create a task for the login bug")).toBe("");
    },
  );

  it("refuses a paraphrased brief for an ambiguous request without carried work", () => {
    expect(createSession("Pac-Man lazım bana", "Build a Pac-Man game.")).toMatchObject({
      intent: "ambiguous",
    });
    expect(createSession("Pac-Man lazım bana", "Pac-Man lazım bana")).toBeUndefined();
  });

  it("points an ambiguous job to the ordinary session route", () => {
    expect(voiceWorkRefusal("Pac-Man lazım bana", "give_jobs")).toMatchObject({
      intent: "ambiguous",
      next: expect.stringContaining("workspace.sessions.create"),
    });
  });

  it("keeps a requested draft unsent when the answer only names the project", () => {
    const draft = "Bir session aç ama gönderme, oyun fikrini yaz";
    expect(createSession("sample-project", "Game idea", draft)).toMatchObject({
      intent: "normal_session",
    });
  });
});

describe("natural Turkish work requests (2026-11-27 call)", () => {
  const carried = "Dayı projesinde Pac-Man oyununu yap.";
  it.each([
    "Dayı projesinde Pac-Man oyununu yap.",
    "Dayı projesinde bayağı Pacman oyunu yapacaksın",
    "Pac-Man oyunu yapmanı istiyorum",
    "bir pacman oyunu yazar mısın",
    "hadi Dayı'da oyunu kodla",
  ])("classifies %j as work", (speech) => {
    expect(voiceCarriedWorkSpeech(speech)).toBe(speech);
  });

  it.each([
    "bitince bana haberler",
    "Duydun mu beni? Hangisini de yapabiliyorsan onunla yap.",
    "Hangisini yapabiliyorsan onunla yap",
    "Dayı projesinde pekmen ölünü yap",
    "Duydun mu beni? Neden hâlâ başlamadın, söylediğimi yapsana artık",
  ])("keeps the carried request through %j", (speech) => {
    expect(voiceCarriedWorkSpeech(speech, carried)).toBe(carried);
    expect(createSession(speech, "Create a Pac-Man game.", carried)).toBeUndefined();
  });

  it("clears the carried request only for declining or unrelated speech", () => {
    expect(voiceCarriedWorkSpeech("vazgeçtim, iptal et", carried)).toBe("");
    expect(voiceCarriedWorkSpeech("bugün hava çok güzel değil mi sence Emir", carried)).toBe("");
  });
});

describe("refusal diagnostics", () => {
  it("reports empty speech", () => {
    expect(voiceWorkRefusal("", "submit_work", undefined, undefined, "x")).toMatchObject({
      reason: "empty-speech",
      heard: "",
    });
  });
  it("reports ambiguous speech with what was heard", () => {
    expect(voiceWorkRefusal("tamam", "give_jobs")).toMatchObject({
      reason: "ambiguous",
      heard: "tamam",
    });
  });
  it("reports a declined carry and a missing carried request", () => {
    expect(voiceWorkRefusal("hayır", "submit_work", undefined, pacMan, "x")).toMatchObject({
      reason: "declined",
      heard: "hayır",
    });
    expect(createSession("Hangisini yapabiliyorsan onunla yap", "Create a game.")).toMatchObject({
      reason: "no-carried-request",
    });
  });

  it("asks for the missing request instead of trying a second mutation tool", () => {
    const speech = "Hangisini yapabiliyorsan onunla yap";
    const job = voiceWorkRefusal(speech, "give_jobs");
    const session = createSession(speech, "Create a game.");
    expect(job).toMatchObject({
      reason: "no-carried-request",
      next: expect.stringContaining("restate"),
    });
    if (!job || !("next" in job) || !session || !("next" in session))
      throw new Error("Expected both refusals to explain the next step");
    expect(job?.next).toBe(session?.next);
    expect(createSession(speech, speech)).toMatchObject({ reason: "no-carried-request" });
  });

  it.each([
    "Discord botunu başlat",
    "Sunucuyu başlat",
    "Testleri çalıştırmaya başla",
    "Keep the dev server running",
    "Also check the logs for errors",
  ])("hands over the complete request %j in the owner's words", (speech) => {
    expect(createSession(speech, speech)).toBeUndefined();
    expect(voiceWorkRefusal(speech, "submit_work", undefined, undefined, speech)).toBeUndefined();
  });

  it.each([
    "Onunla yap.",
    "Hangisini de yapabiliyorsan onunla yap",
    "Başla",
    "Hadi başla artık",
    "Tamam, yaptırmaya başla.",
    "Düzelttirmeye başlayın.",
    "Yapsana!",
    "Ve ekle",
    "Start",
    "Do it",
    "Okay, do it with that one",
    "Do whichever you can",
    "And add",
    "Also check",
    "Keep it",
  ])("does not hand over the bare follow-up %j", (speech) => {
    expect(createSession(speech, speech)).toMatchObject({ reason: "no-carried-request" });
  });

  it("leaves a typed operation to a short English confirmation", () => {
    expect(
      voiceWorkRefusal("Do it", "app_tool_call", "git.push", undefined, {}, "workspace"),
    ).toBeUndefined();
  });
  it("reports a target mismatch and bounds heard", () => {
    expect(
      voiceWorkRefusal("Sadece token kullanımını göster", "submit_work", undefined, pacMan, "x"),
    ).toMatchObject({ reason: "target-mismatch" });
    const heard = voiceWorkRefusal("a".repeat(400), "give_jobs");
    expect(heard && "heard" in heard && heard.heard.length).toBeLessThanOrEqual(161);
  });
});

describe("voice delegation admission", () => {
  const jobs = (speech: string, previous?: string) =>
    voiceWorkRefusal(speech, "give_jobs", undefined, previous, undefined);

  const delegation = "Bu üç işi arka planda hallet, bitince haber ver.";

  it.each([
    "Bu üç işi arka planda çalıştırma.",
    "Bunları ayrı ayrı güncelleme.",
    "Bunları ayrı ayrı günceleme.",
    "Bunları arka planda araştırma.",
    "Bunu arka planda araştırmayın.",
    "Arka planda araştırma yapma.",
    "Arka planda ne çalıştırdın?",
    "Bunları ayrı ayrı inceledin mi?",
    "Şu iki görevi çalıştırmayı düşünüyorum.",
    "Arka planda ne yaptın?",
    "Arka planda çalışan işler ne durumda?",
    "Do not run these two in the background.",
    "  DO\tNOT RUN these two in the background.  ",
    "Don’t investigate these two issues.",
    "Did you run both jobs in parallel?",
    "Can you tell me what ran in the background?",
    "Arka planda bir iş başlatmak istemiyorum.",
    "Bunları ayrı ayrı çalıştırmaktan vazgeçtim.",
    "Cancel the request to run these jobs in parallel.",
    "I canceled the request to run these jobs in parallel.",
    "İptal.",
    "Hayır, başlatma.",
  ])("refuses %j across work routes and clears carried work", (speech) => {
    for (const previous of [undefined, delegation]) {
      expect(jobs(speech, previous)).toMatchObject({ accepted: false });
      expect(voiceWorkRefusal(speech, "submit_work", undefined, previous, speech)).toMatchObject({
        accepted: false,
      });
      expect(createSession(speech, speech, previous)).toMatchObject({ accepted: false });
    }
    expect(voiceCarriedWorkSpeech(speech, delegation)).toBe("");
  });

  it("continues or replaces delegated work on a positive answer or correction", () => {
    expect(jobs("evet", delegation)).toBeUndefined();
    const correction = "Hayır, bunları ayrı ayrı çalıştır.";
    expect(jobs(correction, delegation)).toBeUndefined();
    expect(voiceCarriedWorkSpeech(correction, delegation)).toBe(correction);
    const otherLanguage = "Corrige le bouton de connexion.";
    expect(createSession(otherLanguage, otherLanguage)).toBeUndefined();
  });

  it.each([
    "Şu üç işi arka planda hallet: login hatasını düzelt, ayarlara test ekle, README'yi güncelle",
    "Rakiplerin fiyatlarını arka planda araştır, bitince haber ver",
    "Arka planda araştırma yap, bitince haber ver.",
    "Arka planda güncelleme yap.",
    "Research the three competitors' pricing in the background and report back",
    "Önce veritabanı şemasını güncelle, sonra API'yi ona göre düzelt",
    "Bu ikisini ayrı ayrı yürüt, biri diğerini beklemesin",
    "Handle these two separately: update the changelog and bump the version",
    "First migrate the schema, then update the API, one after another",
    "Bunu uzun sürecek bir iş olarak devret, ben yokken ilerlesin",
  ])("admits the delegation %j as tracked work", (speech) => {
    expect(jobs(speech)).toBeUndefined();
    expect(voiceCarriedWorkSpeech(speech)).toBe(speech);
  });

  it.each([
    "Arka planda çalışan işler ne durumda?",
    "What's running in the background?",
    "Arka planda ne yaptın?",
    "Arka plan rengini göster",
  ])("keeps the state question %j out of work", (speech) => {
    expect(jobs(speech)).toMatchObject({ accepted: false });
  });

  it.each([
    "Should we run this in the background?",
    "Bunu arka planda mı yapsak?",
    "Should we fix the login bug?",
    "Login hatasını düzeltsek mi?",
    "Testleri ayrı ayrı mı çalıştırmalıyız, ne dersin?",
  ])("answers the discussion %j instead of starting work", (speech) => {
    for (const refusal of [
      jobs(speech),
      voiceWorkRefusal(speech, "submit_work", undefined, undefined, "brief"),
      createSession(speech, "Fix the login bug."),
    ])
      expect(refusal).toMatchObject({ accepted: false, intent: "ambiguous", reason: "discussion" });
  });

  it("keeps the carried request through a discussion and lets a short yes continue it", () => {
    const fix = "Fix the login bug";
    expect(voiceCarriedWorkSpeech("Should we do it in the background?", fix)).toBe(fix);
    expect(jobs("Should we do it in the background?", fix)).toMatchObject({ reason: "discussion" });
    expect(createSession("evet", "Fix the login bug.", fix)).toBeUndefined();
  });

  it("turns a carried request into tracked work only on a spoken delegation preference", () => {
    const fix = "Fix the login bug";
    expect(jobs("evet", fix)).toMatchObject({ accepted: false });
    expect(jobs("arka planda", fix)).toBeUndefined();
    expect(jobs("one after another", fix)).toBeUndefined();
    expect(jobs("hayır, arka planda değil", fix)).toMatchObject({ accepted: false });
  });

  it("leaves a single targeted build on the normal session route", () => {
    expect(createSession(pacMan, "Create a small Pac-Man game.")).toBeUndefined();
    expect(
      voiceWorkRefusal(
        "Emir oturumuna şunu gönder: testleri düzelt",
        "app_tool_call",
        "workspace.sessions.submit",
        undefined,
        { text: "Fix the tests." },
        "workspace",
      ),
    ).toBeUndefined();
  });
});
