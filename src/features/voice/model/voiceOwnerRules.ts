import type {
  AssistantMemory,
  AssistantRequest,
  AssistantResponse,
} from "../../../shared/model/host-contracts/assistant";
import { loadVoiceMemory } from "./voiceMemory";
import { loadVoiceSettings, saveVoiceSettings } from "./voiceSettings";
type Request = (input: AssistantRequest) => Promise<AssistantResponse>;
type Save = Extract<AssistantRequest, { op: "memory.save" }>;
export type VoiceOwnerRule = {
  readonly text: string;
  readonly quote: string;
  readonly scope: AssistantMemory["scope"];
  readonly forbiddenTerms: readonly string[];
  readonly manualTurnEnd: false;
  readonly waitLonger?: boolean;
};
const captured = new WeakSet<object>();
const KEY = "bycoda.voice.owner-rule-pending.v1";
type Pending = { intent: VoiceOwnerRule; request?: Save; manualRevision: number };
const plain = (text: string) => text.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
/**
 * A rule the operator picked out of what the owner said. It keeps only the owner's own words: text
 * that they did not say cannot become a rule of theirs.
 */
export function spokenVoiceOwnerRule(
  text: unknown,
  words: string,
  forbiddenTerms: unknown = [],
  waitLonger: unknown = false,
  scope: unknown = "all",
): VoiceOwnerRule | undefined {
  if (typeof text !== "string" || !text.trim() || text.length > 1000 || words.length > 4000) return;
  if (!plain(words).includes(plain(text))) return;
  if (scope !== "all" && scope !== "voice" && scope !== "sessions") return;
  if (!Array.isArray(forbiddenTerms) || typeof waitLonger !== "boolean") return;
  const terms = forbiddenTerms;
  if (
    terms.length > 10 ||
    terms.some(
      (term) =>
        typeof term !== "string" ||
        !term.trim() ||
        term.length > 80 ||
        !plain(text).includes(plain(term)),
    )
  )
    return;
  const intent = Object.freeze({
    text: text.trim(),
    quote: words,
    scope,
    forbiddenTerms: Object.freeze([...(terms as string[])]),
    manualTurnEnd: false as const,
    waitLonger,
  });
  captured.add(intent);
  return intent;
}
type SaveResult = { saved: boolean; id?: string; manualTurnEnd?: boolean; error?: string };
/** The original owner quote/payload survives uncertain Host saves and renderer reloads. */
export class VoiceOwnerRuleWrites {
  private pending: Pending[] = [];
  private saving?: Promise<{
    saved: boolean;
    id?: string;
    manualTurnEnd?: boolean;
    error?: string;
  }>;
  constructor(private request: Request) {
    try {
      const values: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
      if (Array.isArray(values))
        for (const raw of values.slice(0, 10)) {
          if (!raw || typeof raw !== "object" || typeof raw.quote !== "string") continue;
          const intent = spokenVoiceOwnerRule(
            raw.text,
            raw.quote,
            raw.forbiddenTerms,
            raw.waitLonger,
            raw.scope,
          );
          if (!intent) continue;
          const value: Pending = {
            intent,
            manualRevision: Number.isSafeInteger(raw.manualRevision) ? raw.manualRevision : 0,
          };
          const prior = raw.request;
          if (
            prior?.op === "memory.save" &&
            prior.kind === "rule" &&
            prior.source === "spoken" &&
            prior.text === intent.text &&
            prior.quote === intent.quote &&
            prior.scope === intent.scope &&
            prior.active === true
          )
            value.request = {
              op: "memory.save",
              kind: "rule",
              source: "spoken",
              text: intent.text,
              quote: intent.quote,
              scope: intent.scope,
              active: true,
              forbiddenTerms: [...intent.forbiddenTerms],
              ...(typeof prior.id === "string" && Number.isSafeInteger(prior.expectedVersion)
                ? { id: prior.id, expectedVersion: prior.expectedVersion }
                : {}),
            };
          this.pending.push(value);
        }
    } catch {
      /* Damaged local draft grants no owner authority. */
    }
  }
  get hasPending() {
    return this.pending.length > 0;
  }
  private persist() {
    localStorage.setItem(
      KEY,
      JSON.stringify(
        this.pending.map((value) => ({
          quote: value.intent.quote,
          scope: value.intent.scope,
          text: value.intent.text,
          forbiddenTerms: value.intent.forbiddenTerms,
          waitLonger: value.intent.waitLonger,
          request: value.request,
          manualRevision: value.manualRevision,
        })),
      ),
    );
  }
  capture(intent: VoiceOwnerRule): SaveResult | Promise<SaveResult> {
    if (!captured.has(intent)) throw new Error("Only accepted owner speech can create a rule.");
    if (!loadVoiceMemory().enabled)
      return { saved: false, error: "Memory is turned off in Settings." };
    if (
      !this.pending.some(
        ({ intent: prior }) =>
          prior.quote === intent.quote &&
          prior.text === intent.text &&
          prior.scope === intent.scope,
      )
    ) {
      if (this.pending.length >= 10)
        return {
          saved: false,
          error: "Rule saves are pending. Retry them before adding another rule.",
        };
      this.pending.push({ intent, manualRevision: loadVoiceSettings().manualTurnEndRevision ?? 0 });
      this.persist();
    }
    return this.retry();
  }
  retry(): Promise<{ saved: boolean; id?: string; manualTurnEnd?: boolean; error?: string }> {
    if (this.saving) return this.saving;
    this.saving = (async () => {
      if (!loadVoiceMemory().enabled)
        return { saved: false, error: "Memory is turned off in Settings." };
      let result: { saved: boolean; id?: string; manualTurnEnd?: boolean; error?: string } = {
        saved: false,
      };
      while (this.pending.length) {
        const value = this.pending[0],
          intent = value.intent;
        const response = await this.request({
          op: "memory.search",
          query: intent.text.slice(0, 200),
          limit: 100,
        });
        const existing = response.entries?.find(
          (entry) =>
            entry.kind === "rule" && entry.scope === intent.scope && entry.text === intent.text,
        );
        const matches = (memory: AssistantMemory | undefined) =>
          memory?.active === true &&
          memory.kind === "rule" &&
          memory.scope === intent.scope &&
          memory.source === "spoken" &&
          memory.text === intent.text &&
          memory.quote === intent.quote &&
          JSON.stringify(memory.forbiddenTerms ?? []) === JSON.stringify(intent.forbiddenTerms);
        let memory = matches(existing) ? existing : undefined;
        if (!memory) {
          if (
            value.request?.id &&
            (!existing ||
              existing.id !== value.request.id ||
              existing.version !== value.request.expectedVersion)
          )
            throw new Error("The saved rule changed. Review it in Memory before retrying.");
          value.request ??= {
            op: "memory.save",
            kind: "rule",
            source: "spoken",
            text: intent.text,
            quote: intent.quote,
            scope: intent.scope,
            active: true,
            forbiddenTerms: [...intent.forbiddenTerms],
            ...(existing ? { id: existing.id, expectedVersion: existing.version } : {}),
          };
          this.persist();
          memory = (await this.request(structuredClone(value.request))).memory;
        }
        if (!matches(memory))
          throw new Error("The rule save could not be verified. Review Memory and retry.");
        // Behavioral settings change only after an authoritative acknowledgement/readback.
        // "Don't interrupt me" waits longer for the end of a turn; it never switches to manual turns.
        const settings = loadVoiceSettings();
        if (
          intent.waitLonger &&
          intent.scope !== "sessions" &&
          loadVoiceMemory().enabled &&
          (settings.manualTurnEndRevision ?? 0) === value.manualRevision
        ) {
          saveVoiceSettings({
            ...settings,
            holdAnnouncements: true,
            turnEndSilence: Math.max(settings.turnEndSilence ?? 0, 2),
          });
        }
        this.pending.shift();
        this.persist();
        result = {
          saved: true,
          id: memory!.id,
          manualTurnEnd: loadVoiceSettings().manualTurnEnd === true,
        };
      }
      return result;
    })().finally(() => {
      this.saving = undefined;
    });
    return this.saving;
  }
}
