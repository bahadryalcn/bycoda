/** Puts a text into an open composer. Returns false when it holds anything already. */
type TakeText = (text: string) => boolean;

const composers = new Map<string, TakeText>();

/** An open composer offers to take back a text. Returns how to withdraw the offer. */
export function offerComposerIntake(sessionId: string, take: TakeText): () => void {
  composers.set(sessionId, take);
  return () => {
    if (composers.get(sessionId) === take) composers.delete(sessionId);
  };
}

/** Whether the chat's open and empty composer took the text. */
export function returnToComposer(sessionId: string, text: string): boolean {
  return composers.get(sessionId)?.(text) ?? false;
}
