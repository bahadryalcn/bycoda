import { createContext } from "react";

/**
 * Opens a branch's pull request (its URL) in the app's pull request panel. The shell provides it
 * around Source Control; without it the section opens the pull request on its host.
 */
export const PullRequestOpenContext = createContext<((url: string) => void) | null>(null);
