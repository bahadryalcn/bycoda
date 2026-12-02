import { createContext } from "react";
import type { ChatIntegrationTarget } from "../../../shared/model/integrationLinks";

/** Opens an item beside the conversation that rendered the link. */
export const ChatIntegrationOpenContext = createContext<
  ((target: ChatIntegrationTarget, cwd?: string) => void) | null
>(null);
