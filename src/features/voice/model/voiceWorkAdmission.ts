import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { normalizeVoiceSearch } from "../../../shared/model/voice-realtime/voiceFeatureLexicon";
import { voiceDesktopInputAction } from "../../../shared/model/voiceToolScope";
import { isVoiceWorkText } from "./voiceWork";
import {
  voiceDelegationPreference,
  voiceDelegationRequested,
  voiceDeliberation,
  voiceWorkConsideration,
  voiceWorkStateQuestion,
  voiceWorkWithdrawn,
} from "./voiceWorkDelegation";

const usageSubject = /\b(?:tokens?|kullanim\w*|usage|tuketim\w*)\b/;
const usageDimension =
  /\b(?:providers?|saglayici\w*|models?|model\w*|aylik|monthly|30 gun\w*|last month)\b/;
const readRequest =
  /\b(?:goster(?:ir|ebilir|in|iniz)?|listele(?:r|yebilir|yin)?|karsilastir(?:ir|abilir)?|oku(?:r|yabilir|yun)?|ozetle(?:r|yebilir)?|ne kadar|kac|hangi|what is|what are|show|list|read|summarize|plot|compare|breakdown|how many|how much)\b/;
const chartRequest = /\b(?:grafi(?:k|ge|gi)\w*|charts?|graphs?)\b/;
const implementation =
  /\b(?:uygula(?:r|yabilir|yin)?|gelistir(?:ir|ebilir|in)?|duzelt(?:ir|ebilir|in|tir(?:in|ir|ebilir)?)?|(?:yaptirmaya|duzelttirmeye) basla(?:yin)?|implement(?:ing)?|fix|repair|patch|refactor)\b/;
const persistentArtifact =
  /\b(?:bilesen\w*|ozellik\w*|feature\w*|widget\w*|reusable|kalici|kalicilastir\w*|dosya\w*|kod|tests?|script\w*|file\w*)\b/;
const artifactChange = /\b(?:ekle\w*|yaz\w*|olustur\w*|add|create|build|code)\b/;
// Spoken build requests: a creation verb in a request form plus a buildable object. Past
// tenses are left out so "ne yaptın" or "did you build it" stays a question about state.
const creationVerb =
  /\b(?:yap(?:ar|alim|abilir\w*|acak\w*|maya\w*|in|iniz|sana|iver|sin|mani|man)?|yaz(?:ar|arsin|alim|abilir\w*|acak\w*|in|iniz|sana|sin|mani|man)?|kodla(?:r|yalim|yabilir\w*|yacak\w*|yin|sana|sin|mani|man)?|gelistir(?:ir|ebilir\w*|ecek\w*|in|sene|mene|meni)?|yaptir(?:ir|alim|abilir\w*|in|iniz|sana|sin|mani|man)?|hazirla(?:r|yalim|yabilir\w*|yin|yiniz|sana|sin|mani|man)?|kur(?:ar|alim|abilir\w*|un|unuz|sana|sun|mani|man)?|cikar(?:ir|alim|abilir\w*|in|iniz|sana|sin|mani|man)?|olustur(?:ur|alim|abilir\w*|un|unuz|sana|sun|mani|man)?|make|build|create|write|code|develop|set up|put together|spin up|whip up)\b/;
const creationObject =
  /\b(?:oyun\w*|games?|uygulama\w*|apps?|applications?|sayfa\w*|pages?|web ?site\w*|site\w*|arac(?:i|ini)?|tools?|script\w*|betik\w*|program\w*|bots?|eklenti\w*|extensions?|plugins?|servis\w*|services?|api|cli|prototip\w*|prototypes?|demo\w*|landing|bilesen\w*|components?|widget\w*|ozellik\w*|features?)\b/;
const askedAboutPast =
  /\b(?:did|have|has|had) (?:you|it|we|i|they)\b|\bwho (?:made|built|created|wrote)\b/;
const viewChange =
  /\b(?:tam ekran\w*|fullscreen|full screen|kucult\w*|buyut\w*|minimi[sz]e|maximi[sz]e|mini (?:mod\w*|mode|view|gorunum\w*)|sessiz\w*|mute|(?:dark|light) (?:mode|theme)|(?:karanlik|koyu|acik) (?:mod\w*|tema\w*))\b/;
// Urging or answering a clarifying question ("onunla yap", "yapsana", "hangisi olursa"): it
// restates the carried request, whatever else the owner said around it.
const urgesCarried =
  /\b(?:onunla yap\w*|yapsana|yapsin|basla\w*|hangisi\w*|soyledigimi yap\w*|hangisini de yap\w*)\b/;
// The whole utterance is a follow-up: handed over on its own it names no work at all.
const bareFollowUp =
  /^(?:(?:duydun mu beni|hadi|haydi|tamam|evet|peki|lutfen|artik|simdi|o zaman|ok|okay|yes|please|now|then|so) )*(?:(?:hangisini (?:de )?\w+ )?onunla yap\w*|(?:hangisini (?:de )?yapabil\w+|soyledigimi|sunu|bunu|onu) yap(?:sana)?|hangisi(?:ni)? (?:olursa(?: olsun)?|istersen)(?: yap)?|yapsana|yapsin|(?:(?:yaptirmaya|duzelttirmeye) )?basla(?:sana|yin|yalim)?|baslat|ve (?:bunu |onu |sunu )?ekle|(?:bunu |onu )?koru(?:yun)?|do (?:it|that|this|that one|this one)(?: with (?:it|that|that one|this one))?|do whichever(?: one)? you can|go ahead|start|get started|begin|(?:and )?add(?: it| that)?|also check(?: it| that)?|(?:keep|preserve|retain)(?: it| that)?)(?: (?:hadi|artik|simdi|lutfen|please|now|then))*$/;
const isBareFollowUp = (speech: string) =>
  bareFollowUp.test(speech.match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "");
const declined =
  /\b(?:hayir|vazgec\w*|iptal\w*|bosver|gerek yok|istemiyorum|durdur\w*|no|nope|cancel\w*|never ?mind|forget it|stop)\b/;

function creationRequested(speech: string) {
  return (
    creationVerb.test(speech) &&
    creationObject.test(speech) &&
    !chartRequest.test(speech) &&
    !desktopTarget.test(speech) &&
    !viewChange.test(speech) &&
    !askedAboutPast.test(speech)
  );
}

const editSurface =
  /\b(?:update|change|modify|edit)\s+(?:the |this |that )?(?:page|screen|component|file|button|dashboard)\b/;
const trackedHandoff =
  /\b(?:(?:is|gorev|hedef|not|oturum)(?:ler|lar)?(?:i|ini|u|unu)? (?:ayri ayri )?(?:ac|ver|kaydet|olustur|baslat|hazirla)(?:[aiu]?r|[aiu]n(?:iz)?|y?[au]bilir|[aiu]m|yalim|yin(?:iz)?)?|(?:create|start|schedule|run|submit|review) (?:an? |the )?(?:\w+ )?(?:job|task|epic|build|automation|session)|(?:save|take|write) (?:a |the )?note|(?:work(?:ing)? on|hand off|delegate|let the agent|finish)|arastirt(?:ir|abilir|in|iniz)?)\b/;
const asksHow =
  /\b(?:how (?:should|do|can|could) (?:i|we)|nasil (?:yaparim|duzeltirim|uygularim|yapilir))\b/;
const amendWork = /\b(?:koru(?:yun)?|ve ekle|keep|preserve|retain|also check)\b/;
const readOnlyCorrection =
  /\b(?:sadece goster\w*|yalnizca goster\w*|gostermen yeter|just show|only show|is acma|gorev acma|kod yazma|don.t create (?:a )?(?:job|task)|don.t write code)\b/;
const noWorkRequested =
  /\b(?:(?:is|gorev|hedef|oturum)(?:ler|lar)?(?:i|ini|u|unu)? (?:ayri ayri )?(?:ac|olustur|baslat|hazirla|ver)m[ae](?:y[ie]n(?:iz)?)?|(?:do not|don.t|never) (?:implement|fix|repair|patch|refactor|build|create|start|schedule|delegate|submit))\b/;
const navigation =
  /\b(?:ayarlar\w*|kullanim\w*|dashboard\w*|logs?|loglar\w*|kayitlar\w*|sunucu\w*|cihaz\w*|panel\w*|ekran\w*|usage|settings|servers?|devices?|work tab|tools tab|sidebar)\b/;
const navigationVerb = /\b(?:ac|acar|acabilir\w*|git|gec|open|switch|navigate)\b/;
const panelPresentation =
  /\b(?:sagdaki|soldaki|right|left|side)\b.*\b(?:panel\w*|pane\w*)\b|\b(?:yan panel\w*|side panel)\b/;
const desktopTarget = /\b(?:chrome|localhost|youtube music|youtube muzik\w*|browser|tarayici\w*)\b/;
const desktopAction =
  /\b(?:ac|acabilir\w*|cal|caldir\w*|oynat\w*|gec|tikla\w*|open|switch|play|click|navigate)\b/;
const normalSession =
  /\b(?:normal|regular|standard|dogrudan) (?:bir |a )?(?:session|oturum|sohbet)\w*\b/;
const sessionAction =
  /\b(?:ac(?:ar|abilir\w*|in|iniz)?|open|create|yaz\w*|write|send|gonder\w*|arastirt\w*)\b/;
const sessionOpen =
  /\b(?:open|create) (?:a |an |the |new )?(?:new )?(?:session|coding conversation)\b|\b(?:session|oturum)\w* (?:ac(?:ar|abilir\w*|in|iniz)?|olustur\w*)\b/;
const sessionHandoff =
  /\b(?:session|oturum)\w*(?:['’]d[ae])?\b.{0,200}\b(?:arastirt\w*|(?:send|submit|run) (?:it|this|the prompt))\b/;
const sendSessionWork =
  /\b(?:send|submit|start|run|execute|investigate|research|arastir\w*|gonder\w*|calistir\w*|baslat\w*)\b/;
const keepDraft = /\b(?:draft|unsent|taslak\w*|gonderme|(?:do not|don.t|without) send\w*)\b/;
const doNotOpen = /\b(?:acma|acmayin|do not open|don.t open)\b/;
const declinedInput =
  /\b(?:ac|tikla|bas|sil|kapat|yapistir|kopyala|gonder|calistir|yaz)m[ae](?:y[ai]n(?:iz)?)?\b|\b(?:do not|don['’]?t|never) (?:open|launch|click|press|type|paste|copy|close|delete|send|run)\b|^(?:lutfen )?(?:dur|durdur|vazgec|stop)[.!?]*$/;
const voiceDrawerRequest =
  /\b(?:(?:voice|assistant\w*|asistan\w*|sesli asistan\w*)\b.{0,35}\b(?:drawer|panel\w*|right|side)|(?:drawer|right panel|sag panel\w*) beside (?:the )?(?:call|voice))\b/;
const usageViewRequest =
  /\b(?:(?:open|switch to|go to|navigate to) (?:the )?usage|kullanim\w*(?:['’][aei])? (?:ac|gec)|(?:usage|kullanim\w*|verbrauch|nutzung|utilizacion|utilisation|consumo|uso) (?:dashboard|page|screen|tab|panel|ekran\w*|sekme\w*|sayfa\w*|seite|fenster|pagina|ecran|aba))\b|使用量(?:画面|ページ|を開)|(?:用量|使用量)(?:页面|面板)|打开(?:用量|使用量)/u;

function sessionRequested(speech: string) {
  return (
    !readOnlyCorrection.test(speech) &&
    !noWorkRequested.test(speech) &&
    !asksHow.test(speech) &&
    !doNotOpen.test(speech) &&
    !voiceWorkWithdrawn(speech) &&
    !askedAboutPast.test(speech) &&
    !voiceWorkStateQuestion.test(speech) &&
    !voiceWorkConsideration.test(speech) &&
    ((normalSession.test(speech) && sessionAction.test(speech)) ||
      sessionOpen.test(speech) ||
      sessionHandoff.test(speech))
  );
}

export function voiceSessionNeedsProject(utterance: string) {
  return sessionRequested(spokenText(utterance));
}

export function voiceSessionOpenSurface(utterance: string, requested: unknown) {
  const speech = spokenText(utterance);
  return sessionRequested(speech) && !voiceDrawerRequest.test(speech) ? "project" : requested;
}

// Match requests and their objects. An app name or noun alone confers no work authority.
// "discussion" asks whether to do work; it never authorizes work and never continues a carried
// request, but it keeps that request for the owner's answer.
function acceptedIntent(speech: string) {
  if (readOnlyCorrection.test(speech) || noWorkRequested.test(speech) || asksHow.test(speech))
    return "display";
  if (voiceWorkWithdrawn(speech) || /^(?:hayir|no|nope)(?:[, ]+thanks)?[.!?\s]*$/.test(speech))
    return "declined";
  if (
    askedAboutPast.test(speech) ||
    voiceWorkStateQuestion.test(speech) ||
    voiceWorkConsideration.test(speech)
  )
    return "non_work";
  if (voiceDeliberation.test(speech) && !declined.test(speech)) return "discussion";
  const read =
    readRequest.test(speech) ||
    (usageSubject.test(speech) && usageDimension.test(speech) && chartRequest.test(speech));
  const explicitWork =
    (implementation.test(speech) && !isBareFollowUp(speech)) ||
    editSurface.test(speech) ||
    sessionRequested(speech) ||
    trackedHandoff.test(speech) ||
    creationRequested(speech) ||
    voiceDelegationRequested(speech) ||
    (persistentArtifact.test(speech) && artifactChange.test(speech));
  // An explicit implementation request can include instructions to show a result afterward.
  if (explicitWork) return "work";
  if (desktopTarget.test(speech) && desktopAction.test(speech)) return "computer_action";
  if (
    read ||
    (navigation.test(speech) && navigationVerb.test(speech)) ||
    (panelPresentation.test(speech) && chartRequest.test(speech))
  )
    return "display";
  return "ambiguous";
}

const workActions = new Set([
  "workspace.sessions.create",
  "workspace.sessions.submit",
  "sessions.message",
  "epics.create",
  "tasks.create",
  "tasks.start",
  "tasks.update",
  "automations.create",
  "automations.update",
  "automations.runNow",
  "automations.resume",
  "crews.start",
  "crews.save",
  "commands.run",
  "files.write",
  "files.create",
  "files.move",
  "files.rename",
  "files.delete",
  "files.mkdir",
  "git.stage",
  "git.unstage",
  "git.commit",
  "git.stash",
  "git.pull",
  "git.push",
  "git.merge",
]);

const startsTrackedWork = new Set([
  "epics.create",
  "tasks.create",
  "automations.create",
  "crews.start",
]);

const handoffTextFields = new Map([
  ["workspace.sessions.submit", "text"],
  ["workspace.sessions.create", "prompt"],
  ["sessions.message", "text"],
]);

function handoffText(tool: string, action: unknown, input: unknown) {
  if (tool === "submit_work") return input;
  if (typeof action !== "string") return undefined;
  const field = handoffTextFields.get(action);
  if (!field) return undefined;
  if (!input || typeof input !== "object") return null;
  const args = input as Record<string, unknown>;
  if (action === "workspace.sessions.create" && args.prompt === undefined && args.submit !== true)
    return undefined;
  return args[field] ?? null;
}

function sameSpokenContent(utterance: string, brief: unknown): boolean {
  if (typeof brief !== "string") return false;
  const words = (text: string) =>
    normalizeVoiceSearch(text)
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ");
  const spoken = words(utterance);
  return Boolean(spoken && spoken === words(brief));
}

const spokenText = (utterance: string) =>
  normalizeVoiceSearch(utterance)
    .replace(/"[^"]*"|“[^”]*”/g, " ")
    .replace(/\s+/gu, " ")
    .trim();

// A short answer to a pending question or choice: a project name, "yeni proje oluştur",
// "evet", "başlat" or an ordinal. It continues the request it answers.
function answersPendingQuestion(speech: string) {
  const words = speech.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return words > 0 && words <= 6 && !declined.test(speech);
}

function continuesWork(speech: string, intent: string, carried: string) {
  return (
    intent === "ambiguous" &&
    Boolean(carried) &&
    acceptedIntent(carried) === "work" &&
    !declined.test(speech) &&
    (!speech.trim() ||
      amendWork.test(speech) ||
      urgesCarried.test(speech) ||
      answersPendingQuestion(speech))
  );
}

/**
 * The owner utterance whose work intent later turns may continue. Call it with every accepted
 * owner transcript and keep the result across reconnects: a new work request replaces the
 * carried one, a short answer, amendment or empty speech keeps it, and anything else clears it.
 */
export function voiceCarriedWorkSpeech(utterance: string, carried = "") {
  const speech = spokenText(utterance);
  const intent = acceptedIntent(speech);
  if (intent === "work") return utterance;
  if (intent === "discussion") return carried;
  return continuesWork(speech, intent, spokenText(carried)) ? carried : "";
}

function sessionSubmitUnrequested(speech: string) {
  return (
    keepDraft.test(speech) ||
    (!sendSessionWork.test(speech) && !implementation.test(speech) && !creationRequested(speech))
  );
}

/**
 * Prevent a display request from becoming a job through another dispatch path. `previous` is
 * the carried work utterance from `voiceCarriedWorkSpeech`; the current utterance continues it
 * when it is empty (after a reconnect), a short answer or an amendment.
 */
export function voiceWorkRefusal(
  utterance: string,
  tool: string,
  action?: unknown,
  previous?: string,
  input?: unknown,
  family?: unknown,
  ownerPressedView = false,
) {
  const speech = spokenText(utterance);
  const carried = previous ? spokenText(previous) : "";
  const accepted = acceptedIntent(speech);
  // Deliberation is refused like an unclear request, with its own reason and next step.
  const intent =
    accepted === "discussion" || accepted === "declined" || accepted === "non_work"
      ? "ambiguous"
      : accepted;
  const continues = continuesWork(speech, accepted, carried);
  const sessionSpeech = sessionRequested(speech)
    ? speech
    : continues && sessionRequested(carried)
      ? carried
      : undefined;
  const heard = truncateGraphemes(utterance, 160);
  const refused = <T extends object>(reason: VoiceRefusalReason, body: T) =>
    ({ accepted: false, status: "refused", ...body, reason, heard }) as const;
  const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  // An earlier command cannot authorize a desktop gesture after a withdrawal.
  // Observation and explicit stop tools remain available.
  if (
    !ownerPressedView &&
    tool === "app_tool_call" &&
    typeof action === "string" &&
    (voiceDesktopInputAction(action) || action === "workspace.sessions.delete") &&
    (accepted === "declined" ||
      accepted === "discussion" ||
      accepted === "non_work" ||
      declinedInput.test(speech))
  )
    return refused(accepted === "discussion" ? "discussion" : "declined", {
      intent: "ambiguous" as const,
      error: "The current speech does not authorize this action. Nothing was dispatched.",
    });
  const usageView = args.view === "usage" || (args.view === "settings" && args.section === "usage");
  const openingUsage =
    tool === "app_tool_call" &&
    ((family === "workspace" &&
      (action === "workspace.usage.open" || (action === "workspace.views.open" && usageView))) ||
      (family === "conversation" && action === "ui.workspace.open" && usageView));
  // A current panel press can create a draft from the owner's edited fields.
  // Submitted work still follows the ordinary handoff admission below.
  if (
    ownerPressedView &&
    tool === "app_tool_call" &&
    family === "workspace" &&
    action === "workspace.sessions.create" &&
    (args.submit === false || args.submit === undefined)
  )
    return undefined;
  if (
    !ownerPressedView &&
    openingUsage &&
    (!usageViewRequest.test(speech) || doNotOpen.test(speech))
  )
    return refused("target-mismatch", {
      intent: "display",
      error:
        "The current request does not ask to open the Usage screen. The workspace did not navigate.",
      next: "Follow the latest request. Use a Usage report only when the owner asks for usage data.",
    } as const);
  const steering =
    tool === "app_tool_call" && family === "conversation" && action === "sessions.message";
  if (
    steering &&
    (args.mode !== "steer" ||
      typeof args.runId !== "string" ||
      !args.runId.trim() ||
      keepDraft.test(speech) ||
      (sessionSpeech && keepDraft.test(sessionSpeech)))
  )
    return refused("target-mismatch", {
      intent: "normal_session",
      error:
        "Voice corrections require a running session and its exact runId. No message was sent.",
    } as const);
  if (
    sessionSpeech &&
    !steering &&
    (tool === "give_jobs" ||
      tool === "submit_work" ||
      (tool === "app_tool_call" &&
        family === "conversation" &&
        typeof action === "string" &&
        (workActions.has(action) ||
          ["sessions.create", "sessions.submit", "workspace.sessions.open"].includes(action))))
  )
    return refused("target-mismatch", {
      intent: "normal_session",
      error:
        "The owner requested a normal conversation in the project workspace. No operation was dispatched.",
      next: "Resolve the visible project. Use the workspace family's create, open or submit tool for the exact normal session. For open, use surface project.",
    } as const);
  if (
    sessionSpeech &&
    tool === "app_tool_call" &&
    family === "workspace" &&
    (action === "workspace.sessions.submit" ||
      (action === "workspace.sessions.create" && args.submit === true)) &&
    sessionSubmitUnrequested(sessionSpeech)
  )
    return refused("target-mismatch", {
      intent: "normal_session",
      error: "The current request does not ask to send the prompt. No work was submitted.",
      next: "Keep text unsent. When opening a new session, pass prompt with submit false.",
    } as const);
  const work =
    tool === "submit_work" ||
    tool === "give_jobs" ||
    (tool === "app_tool_call" && typeof action === "string" && workActions.has(action));
  if (!work) return undefined;
  if (intent === "work") return undefined;
  const tracked =
    tool === "give_jobs" || (typeof action === "string" && startsTrackedWork.has(action));
  // A continuation keeps the carried request's authority, never more: tracked work still needs
  // an utterance that asked for it.
  // A spoken delegation preference ("arka planda", "one after another") answering a question
  // about the carried request lets that request become tracked work.
  if (
    continues &&
    (amendWork.test(speech) ||
      !tracked ||
      trackedHandoff.test(carried) ||
      voiceDelegationRequested(carried) ||
      voiceDelegationPreference(speech))
  )
    return undefined;
  const bare = !carried && intent === "ambiguous" && isBareFollowUp(speech);
  const typed = tool !== "submit_work" && handoffText(tool, action, input) === undefined;
  const missing = bare && (!typed || urgesCarried.test(speech) || amendWork.test(speech));
  if (accepted === "discussion")
    return refused("discussion", { intent: "ambiguous" as const, ...discussionDetails });
  if (accepted === "declined")
    return refused("declined", {
      intent: "ambiguous" as const,
      error: "The owner declined or withdrew work. No work was submitted.",
    });
  if (accepted === "non_work")
    return refused("ambiguous", { intent: "ambiguous" as const, ...refusalDetails.ambiguous });
  if (intent === "ambiguous" && speech.trim() && !tracked && !missing) {
    // Unrecognized phrasing can use existing typed operation admission. A free-text
    // handoff may carry the owner's words, but cannot expand them without review.
    if (typed || sameSpokenContent(utterance, handoffText(tool, action, input))) return undefined;
  }
  const reason = bare ? "no-carried-request" : ambiguousReason(speech, intent, carried);
  const details = bare
    ? missingRequestDetails
    : intent === "ambiguous" && tool === "give_jobs"
      ? ambiguousJobDetails
      : refusalDetails[intent];
  return refused(reason, { intent, ...details });
}

/** Before dispatch, try the actual utterance when only the model's rewrite was refused.
 * Preserve the target and request identity. Never turn a draft, button press or job into a send. */
export function prepareVoiceWorkCall(
  utterance: string,
  previous: string,
  tool: string,
  args: Record<string, unknown>,
  ownerPressedView = false,
) {
  const bound = tool === "submit_work";
  const input = bound ? args.text : args.input;
  const check = (value: unknown) =>
    voiceWorkRefusal(utterance, tool, args.action, previous, value, args.family, ownerPressedView);
  const refusal = check(input);
  const original = { args, refusal };
  if (
    !refusal ||
    (refusal.reason !== "ambiguous" && refusal.reason !== "no-carried-request") ||
    ownerPressedView ||
    !isVoiceWorkText(utterance)
  )
    return original;
  const field = bound
    ? "text"
    : typeof args.action === "string" && handoffTextFields.get(args.action);
  if (!field || (!bound && tool !== "app_tool_call")) return original;
  const fields = bound ? args : (input as Record<string, unknown> | undefined);
  const speech = spokenText(utterance);
  if (
    !isVoiceWorkText(fields?.[field]) ||
    (field === "prompt" && fields?.submit !== true) ||
    keepDraft.test(speech) ||
    declinedInput.test(speech) ||
    /^(?:evet|tamam|olur|peki|yes|ok|okay|sure|izin ver|onayliyorum|i approve)[.!?,\s]*$/.test(
      speech,
    )
  )
    return original;
  const exact = { ...fields, [field]: utterance };
  if (check(bound ? utterance : exact)) return original;
  return { args: bound ? exact : { ...args, input: exact }, refusal: undefined };
}

/**
 * Logs one intent-gate refusal on the same sink as the "[voice.connection]" lines, so refused
 * work is visible in the desktop log. The transcript itself stays out of the log (length only).
 */
export function logVoiceRefusal(
  refusal: { reason: VoiceRefusalReason; heard: string },
  tool: string,
  action: unknown,
  carried: boolean,
) {
  console.warn("[voice.intent] refused", {
    tool,
    action: typeof action === "string" ? action : undefined,
    reason: refusal.reason,
    heardChars: refusal.heard.length,
    carried,
  });
}

export type VoiceRefusalReason =
  | "ambiguous"
  | "declined"
  | "empty-speech"
  | "discussion"
  | "no-carried-request"
  | "target-mismatch";

function ambiguousReason(speech: string, intent: string, carried: string): VoiceRefusalReason {
  if (intent !== "ambiguous") return "target-mismatch";
  if (!speech.trim()) return "empty-speech";
  if (declined.test(speech)) return "declined";
  // A follow-up ("onunla yap", "ve ekle") with no request to follow.
  if (!carried && (urgesCarried.test(speech) || amendWork.test(speech)))
    return "no-carried-request";
  return "ambiguous";
}

const refusalDetails = {
  display: {
    error: "The latest accepted request asks to see existing data. No work was submitted.",
    next: "Discover the requested read or presentation. For usage data, use the Usage report. Open the Usage screen only when the owner asks for that screen. Explain any missing scope or data.",
  },
  computer_action: {
    error:
      "The latest accepted request asks for an immediate computer action. No work was submitted.",
    next: "Discover the desktop tools and read the current computer state. Perform the requested action and verify its result, or report the precise capability or permission limitation.",
  },
  ambiguous: {
    error:
      "The latest accepted request does not identify a change or handoff. No work was submitted.",
    next: "Ask one short question to establish what the owner wants changed or whether they want to see information. Wait for the owner's answer before submitting any work.",
  },
};

const discussionDetails = {
  error:
    "The owner is asking whether or how to do this work, not asking for it. No work was submitted.",
  next: "Answer the question conversationally and give your recommendation. Start work only after the owner asks for it; a short yes to your proposal continues the request it answers.",
};

const ambiguousJobDetails = {
  error:
    "The latest accepted request does not ask for tracked, followed-up, background or scheduled work. No job was saved.",
  next: "For an ordinary build or fix, call app_tool_call with family workspace and workspace.sessions.create in the matching project, with the owner's own words as prompt and submit true. Use give_jobs when the owner asks for several separate pieces of work, background, long-running, followed-up or scheduled work. If it is unclear whether they want a change at all, ask one short question.",
};

const missingRequestDetails = {
  error: "The previous work request is unavailable. No work was submitted.",
  next: "Ask the owner to restate what they want done. Wait for their answer before calling a tool that changes anything.",
};
