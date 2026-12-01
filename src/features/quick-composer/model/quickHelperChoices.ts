import { decidedHelpers, onlyDecidedHelpers } from "../../../shared/model/helperSettings";

type Settings = Readonly<Record<string, string>>;

/**
 * What Quick Composer keeps after a change. A helper setting stays only when the owner decided it.
 * The others follow the project, also when it changes, and the new chat fills them in itself.
 */
export function keepQuickSettings(input: {
  /** The settings kept so far, those shown, and the changed ones. */
  kept: Settings;
  shown: Settings;
  next: Settings;
  /** What the current project gives; going back to it leaves a helper open again. */
  defaults: Settings;
  repicked?: string;
}): Record<string, string> {
  const { kept, shown, next, defaults, repicked } = input;
  const decided = decidedHelpers(shown, next, repicked).filter(
    (id) => next[id] !== defaults[id] || decidedHelpers({}, {}, repicked).includes(id),
  );
  const before = Object.keys(kept).filter((id) => next[id] === shown[id]);
  return onlyDecidedHelpers(next, [...decided, ...before]);
}

/** What a launch sends: the settings shown, with only the helpers the owner decided. */
export function quickLaunchSettings(shown: Settings, kept: Settings): Record<string, string> {
  return onlyDecidedHelpers(shown, Object.keys(kept));
}
