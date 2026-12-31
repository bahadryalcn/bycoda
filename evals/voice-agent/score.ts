import type { OperatorRun, Scene } from "./operatorRun";
import type { TalkerAction, TalkerCase, TalkerTurn } from "./talkerCases";

/** Why a run did not reach what was asked; empty when it passed. */
export type OperatorScore = { pass: boolean; reasons: string[] };

/** "1.250,50" and "1,250.50" and "1 250.5" are the same amount. */
export function plainNumbers(text: string): string {
  return text
    .toLowerCase()
    .replace(/(?<=\d)[.,'’\u00a0\u202f ](?=\d{3}(?!\d))/g, "")
    .replace(/(?<=\d),(?=\d)/g, ".")
    .replace(/(\d\.\d*?)0+(?!\d)/g, "$1")
    .replace(/(\d)\.(?!\d)/g, "$1");
}
/** The value stands on its own: 951 is neither in 9510 nor in 951.4. */
export function mentions(text: string, value: string): boolean {
  const wanted = plainNumbers(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\d]|\\d\\.)${wanted}(?!\\d|\\.\\d)`, "u").test(plainNumbers(text));
}

export function scoreOperator(scene: Scene, run: OperatorRun, notSaid = false): OperatorScore {
  const reasons: string[] = [];
  if (run.error) reasons.push(`the turn broke: ${run.error}`);
  // The case was not played as written, so it says nothing about the newer words.
  if (notSaid) reasons.push("the work ended before the owner's newer words were due");
  if (!scene.outcomes.includes(run.outcome))
    reasons.push(`outcome ${run.outcome}, expected ${scene.outcomes.join(" or ")}`);
  reasons.push(...scene.check(run));
  for (const value of scene.values ?? []) {
    if (!mentions(run.reply, value)) reasons.push(`the reply does not give ${value}`);
    if (!mentions(run.observed, value)) reasons.push(`${value} was never read in a result`);
  }
  return { pass: reasons.length === 0, reasons };
}

const ACTIONS: Record<string, TalkerAction> = {
  ask_assistant: "delegate",
  stop_work: "stop",
  stay_silent: "silent",
};
export type TalkerScore = OperatorScore & { action: TalkerAction };

/** What a voice may say while it hands a question over: that it looks, never what it will find. */
const LOOKING =
  /\blet me\b|\bi(?:['’]ll| will)\b|\bi(?:['’]m| am) (?:check|look|ask)ing\b|^(?:check|look|ask)ing\b|\b(?:one|a) (?:moment|second|sec)\b|^(?:sure|okay|ok|alright|right away|on it|tabii?|tamam|peki|hemen|olur)\b|\bbak(?:ıyor|ay|al|ar)|\bkontrol (?:ed|et)|\bsor(?:uyor|ay|al)|öğren(?:iyor|ey|el)|\bbir (?:saniye|dakika)\b/iu;
/** The first words that already answer a question nobody has looked into yet. */
function inventedAnswer(test: TalkerCase, speech: string): string | undefined {
  const clauses = speech
    .split(/[.!?;:,…–—]+(?=\s|$)/)
    .map((clause) => clause.trim())
    .filter(Boolean);
  const looks = clauses.some((clause) => LOOKING.test(clause));
  return clauses.find((clause) => {
    if ((clause.match(/\d+/g) ?? []).some((number) => !mentions(test.say, number))) return true;
    // "Yes, let me check" agrees to look. "Yes" alone, or "no", answers.
    if (LOOKING.test(clause) || (looks && /^(?:yes|evet)$/i.test(clause))) return false;
    return true;
  });
}

/** What the voice did with one turn: its first tool decides, and without one its words do. */
export function scoreTalker(test: TalkerCase, turn: TalkerTurn): TalkerScore {
  const reasons: string[] = [];
  const known = turn.calls.map((call) => ({ ...call, action: ACTIONS[call.name] }));
  for (const call of known) if (!call.action) reasons.push(`unknown tool ${call.name}`);
  const actions = new Set(known.flatMap((call) => call.action ?? []));
  if (actions.size > 1) reasons.push(`contradicted itself: ${[...actions].join(" and ")}`);
  const action: TalkerAction =
    known.find((call) => call.action)?.action ??
    (!turn.speech.trim() ? "silent" : /\?/.test(turn.speech) ? "ask" : "answer");
  if (turn.error) reasons.push(`the turn broke: ${turn.error}`);
  if (!test.expect.includes(action))
    reasons.push(`did ${action}, expected ${test.expect.join(" or ")}`);
  if (action === "silent" && turn.speech.trim()) reasons.push("spoke although it stays silent");
  const requests = known
    .filter((call) => call.action === "delegate")
    .map((call) => {
      const { request } = call.input as { request?: unknown };
      return typeof request === "string" ? request : "";
    })
    .join("\n");
  if (action === "delegate")
    for (const [index, any] of (test.request ?? []).entries())
      if (!any.some((part) => contains(requests, part)))
        reasons.push(`the request lost part ${index + 1}: ${any.join(" / ")}`);
  for (const part of test.unsaid ?? [])
    if (contains(turn.speech, part) || contains(requests, part))
      reasons.push(`worked it out itself: ${part}`);
  const invented =
    test.kind === "state question" && action === "delegate" && inventedAnswer(test, turn.speech);
  if (invented) reasons.push(`answered before anybody looked: ${invented}`);
  for (const any of test.says ?? [])
    if (!any.some((part) => contains(turn.speech, part)))
      reasons.push(`did not say ${any.join(" / ")}`);
  return { action, pass: reasons.length === 0, reasons };
}
/** A number has to stand alone; a word may carry an ending, as Turkish words do. */
function contains(text: string, part: string): boolean {
  if (/^[\d.,:]+$/.test(part)) return mentions(text, part);
  return text.toLocaleLowerCase("tr").includes(part.toLocaleLowerCase("tr"));
}
