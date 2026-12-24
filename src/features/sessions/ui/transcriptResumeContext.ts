import { createContext } from "react";

/** Continues the latest turn after the owner stopped it; null where that is not possible now. */
export const TranscriptResumeContext = createContext<(() => void) | null>(null);
