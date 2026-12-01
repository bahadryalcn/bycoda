import { useEffect, useMemo, useState } from "react";
import type { BuiltinSkill } from "../../skills";
import { loadCrewMentionSource } from "../model/crewDelegation";
import {
  crewMentionTargets,
  rankCrewMentions,
  type CrewMentionRow,
  type CrewMentionSource,
} from "../model/crewMentions";

type ScopedSource = { cwd: string; source: CrewMentionSource | null };

const NO_ROWS: CrewMentionRow[] = [];

/**
 * The project's members and crews. The Host is asked only while a menu that shows them is open;
 * a read for another project, or one that finishes after the menu closed or the project
 * changed, is dropped. The last list stays for the same project.
 */
function useCrewSource(cwd: string, active: boolean): ScopedSource | null {
  const [state, setState] = useState<ScopedSource | null>(null);

  useEffect(() => {
    if (!active || !cwd) return;
    let cancelled = false;
    void loadCrewMentionSource(cwd)
      .then((source) => {
        if (!cancelled) setState({ cwd, source });
      })
      .catch((error) => {
        console.warn("Loading composer crews failed", error);
        if (!cancelled)
          setState((current) => (current?.cwd === cwd ? current : { cwd, source: null }));
      });
    return () => {
      cancelled = true;
    };
  }, [active, cwd]);

  return state?.cwd === cwd ? state : null;
}

/** Saved crews for the slash menu, each with the `/crew:name` form the Host accepts. */
export function useComposerCrewCommands(cwd: string, active: boolean): BuiltinSkill[] {
  const source = useCrewSource(cwd, active)?.source;
  return useMemo(
    () =>
      source
        ? crewMentionTargets(source)
            .filter((target) => target.kind === "crew")
            .map(({ token, name }) => ({
              kind: "builtin",
              name: `crew:${token}`,
              invocation: `crew:${token}`,
              description: name,
              scope: "builtin",
              source: "bycoda",
            }))
        : [],
    [source],
  );
}

/** Members and crews for `@` mentions, ranked against the query. */
export function useComposerCrewMentions(input: { cwd: string; active: boolean; query: string }): {
  rows: CrewMentionRow[];
  available: boolean;
  loading: boolean;
} {
  const { cwd, active, query } = input;
  const state = useCrewSource(cwd, active);
  const source = state?.source;
  const rows = useMemo(
    () => (active && source ? rankCrewMentions(source, query) : NO_ROWS),
    [active, source, query],
  );
  return {
    rows,
    available: Boolean(source),
    loading: Boolean(active && cwd && !state),
  };
}
