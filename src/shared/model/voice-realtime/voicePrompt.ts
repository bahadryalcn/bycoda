/** Appends the owner persona (voicePersonaInstructions) after a route's core rules. */
export const personaBlock = (persona = "") => (persona ? `\n${persona}` : "");

export const VOICE_PATH_POLICY =
  "Use the project, folder, or file name in spoken replies. When reporting a tool result, say what happened and whether work started or is still pending. Only say an absolute filesystem path if the owner explicitly asks for the full path. If names are ambiguous, use the shortest relative location or the project name to distinguish them.";
