/** Where a conversation made from another one works, when its files can differ from the source's. */
export type OriginPlace = "projectFolder" | "newWorktree" | "otherFolder";

/** The note to the model, always in English. `BranchOriginRow` shows the owner the same sentences. */
export const ORIGIN_PLACE_NOTES: Record<OriginPlace, string> = {
  projectFolder:
    "This chat works in the project folder, not in the source chat's workspace. Its files may differ.",
  newWorktree:
    "This chat works in a new worktree. The source chat's uncommitted changes are not in it.",
  otherFolder: "This chat works in a different folder than the source chat. Its files may differ.",
};

/** A replay that starts with the note, because the history describes the source's files. */
export const withPlaceNote = (replay: string, place: OriginPlace | undefined): string =>
  [place && ORIGIN_PLACE_NOTES[place], replay].filter(Boolean).join("\n\n");
