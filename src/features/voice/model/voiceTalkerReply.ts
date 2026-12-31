/** What the owner has to hear about delegated work, until a sound of it reached them. */
export type VoiceTelling = {
  heard(): void;
  /** `tried`: the voice did start to say it. */
  unheard(tried?: boolean): void;
};
/** A result without a model's wording. `details`: the call itself failed, and `text` says why. */
export type PlainResult = {
  status: string;
  text: string;
  details?: Record<string, string>;
  /** `text` is data for a model: this voice may not tell the answer, or none came. */
  gap?: "hidden" | "no_reply";
};
/** A result or progress of delegated work that waits for a quiet moment. */
export type VoiceNotice = {
  kind: "result" | "owner" | "step" | "stop";
  /** For a model that says it in its own words; data, never an instruction of the owner. */
  text: string;
  /** The plain result, for a voice without a model between. */
  plain?: PlainResult;
  telling: VoiceTelling;
};
export type VoiceNotices = { pending(): boolean; next(): Promise<VoiceNotice | undefined> };

/** A tool result that the voice engine also has to act on. */
export class TalkerReply {
  constructor(
    readonly output: Record<string, unknown>,
    readonly options: {
      /** The turn ends here without a word, and the microphone stays open. */
      quiet?: true;
      /** The next reply tells this. */
      telling?: VoiceTelling;
      plain?: PlainResult;
    } = {},
  ) {}
}
