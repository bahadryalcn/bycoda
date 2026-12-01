/** Live states the companion surfaces show; the model owns transitions. */
export type VoiceCompanionStatus =
  | "idle"
  | "connecting"
  | "live"
  | "reconnecting"
  | "sleeping"
  | "ready";

/** One chat bubble: what the owner said, or what the assistant answered. */
export type VoiceChatTurn = {
  id: number;
  role: "owner" | "assistant";
  text: string;
  /** Id of the owner's utterance while its words are still partial. */
  utterance?: string;
  /** Id of the provider response this line shows, which can stream on after the owner speaks. */
  reply?: string;
};
