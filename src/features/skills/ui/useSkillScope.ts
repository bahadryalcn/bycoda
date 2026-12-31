import { useState } from "react";
import { createStoredSetting } from "../../../shared/lib/storedSetting";
import { ALL_SKILLS, parseSkillScope, type SkillScope } from "../model/skillScope";

const preference = createStoredSetting<SkillScope>({
  key: "bycoda.skills.scope.v1",
  serialize: JSON.stringify,
  fallback: ALL_SKILLS,
  parse: (raw) => parseSkillScope(JSON.parse(raw)),
});

/** The library scope the owner last opened, kept across visits. */
export function useSkillScope() {
  const [scope, setScope] = useState(() => preference.load());
  const select = (next: SkillScope) => {
    setScope(next);
    // Presentation preferences must not block working with the library when storage is unavailable.
    try {
      preference.save(next);
    } catch {
      /* Session state remains usable. */
    }
  };
  return [scope, select] as const;
}
