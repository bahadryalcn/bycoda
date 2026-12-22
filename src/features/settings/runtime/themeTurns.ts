import type { BackgroundLibraryImage } from "../model/backgroundLibrary";
import type { ThemeSuggestion } from "../model/themeSuggestions";
import {
  readGeneratorValue,
  useGeneratorState,
  writeGeneratorValue,
} from "../ui/appearance/controls/themeGeneratorSession";

/**
 * The looks of the studio conversation. Every answer adds its looks to one growing list, so an
 * index names the same look for the whole session, with its image, notes and applied state.
 */
export type ThemeTurn = {
  start: number;
  count: number;
  /** The description behind these looks; empty for looks rolled without a model. */
  prompt: string;
  at: number;
  /** Rolled here without a model, so no Host job stands behind it. */
  local?: boolean;
};
type ThemeTurns = Record<string, ThemeTurn>;

/** The drawn background image of one look. */
export type LookImage = { status: "done"; image: BackgroundLibraryImage };
/** A drawn image shown large. */
export type LookPreview = { image: BackgroundLibraryImage; name: string };

const TURNS = "themeTurns";
const NO_TURNS: ThemeTurns = {};
const NO_LOOKS: ThemeSuggestion[] = [];

export const readLooks = () => readGeneratorValue("suggestions", NO_LOOKS);
export const useLooks = () => useGeneratorState("suggestions", NO_LOOKS)[0];
export const useThemeTurns = () => useGeneratorState(TURNS, NO_TURNS)[0];
export const readLookImages = () => readGeneratorValue<Record<number, LookImage>>("chipImages", {});

export function turnIdOfLook(turns: ThemeTurns, index: number): string | undefined {
  return Object.keys(turns).find(
    (id) => index >= turns[id]!.start && index < turns[id]!.start + turns[id]!.count,
  );
}

/** The description the look at `index` was made for. */
export function lookBrief(index: number): string {
  const turns = readGeneratorValue(TURNS, NO_TURNS);
  const id = turnIdOfLook(turns, index);
  return id === undefined ? "" : turns[id]!.prompt;
}

/** Takes the message of looks rolled without a model out of the conversation. */
export function forgetTurn(id: string) {
  writeGeneratorValue(
    TURNS,
    (turns: ThemeTurns) =>
      Object.fromEntries(Object.entries(turns).filter(([entry]) => entry !== id)),
    NO_TURNS,
  );
}

/** Shows one look on the stage. */
export function showLook(index: number) {
  writeGeneratorValue<number | null>("reviewIndex", index, null);
}

/** Adds an answer and shows its first look. Opening the same answer again only shows it. */
export function presentThemes(
  id: string,
  suggestions: ThemeSuggestion[],
  prompt: string,
  local = false,
): number {
  const turns = readGeneratorValue(TURNS, NO_TURNS);
  const start = turns[id]?.start ?? readLooks().length;
  if (!turns[id]) {
    writeGeneratorValue("suggestions", [...readLooks(), ...suggestions], NO_LOOKS);
    writeGeneratorValue(
      TURNS,
      {
        ...turns,
        [id]: {
          start,
          count: suggestions.length,
          prompt,
          at: Date.now(),
          ...(local ? { local } : {}),
        },
      },
      NO_TURNS,
    );
  }
  showLook(start);
  return start;
}
