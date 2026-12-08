import { createContext } from "react";

/** Drops a chosen option/action from the transcript or inline visual into the chat composer. */
export const TranscriptChoiceContext = createContext<((text: string) => void) | undefined>(
  undefined,
);
