import { useRef, useState } from "react";
import type { SocialRequest } from "../../model/aiPermissions";
import type { SocialClient } from "../../model/socialClient";

type Kept<T> = {
  /** The form as it opened; a form that equals it holds nothing to keep. */
  start: T;
  fields: T;
  /** The version of the rule the person is looking at. */
  version?: number;
  /** One write per new record, so a save whose answer was lost is answered and not made twice. */
  creates: Map<string, { requestId: string; input: Record<string, unknown> }>;
  /** Ids for what the form makes, by its content. */
  ids: Map<string, string>;
};

const byHost = new WeakMap<SocialClient, Map<string, Kept<unknown>>>();

function keptOn(client: SocialClient): Map<string, Kept<unknown>> {
  const known = byHost.get(client);
  if (known) return known;
  const drafts = new Map<string, Kept<unknown>>();
  byHost.set(client, drafts);
  return drafts;
}

const isDirty = ({ start, fields }: Kept<unknown>) =>
  JSON.stringify(fields) !== JSON.stringify(start);

/** Makes a record: the same write twice would leave two. */
const creates = (action: string, input: Record<string, unknown> | undefined) =>
  /\.(create|save)$/.test(action) && input?.id === undefined;

export type RuleDraft = {
  /** Something was typed that is not saved. */
  dirty: boolean;
  /** The form opened with what was typed last time. */
  restored: boolean;
  /** The rule moved on since the person opened it, so saving would undo what they did not see. */
  changed: boolean;
  startOver: () => void;
  /** Saves over the newer rule, now that the person knows about it. */
  keepMine: () => void;
  /** Goes on from a version the form's own save made. */
  goOnFrom: (version: number) => void;
  /** The form was saved. */
  forget: () => void;
};

/**
 * What a rule form holds. Like an unsaved post, it stays when the form closes, belongs to one Host,
 * project and rule, and is gone once it is saved or the person starts over.
 */
export function useRuleDraft<T extends object>(
  client: SocialClient,
  /** Project and rule, or project and kind for a new rule. */
  key: string,
  rule: { version?: number } | undefined,
  create: () => T,
): {
  fields: T;
  change: (patch: Partial<T>) => void;
  /** The version to name when saving. */
  version?: number;
  request: SocialRequest;
  /** The same id for the same name, as long as the form is not saved. */
  idFor: (name: string) => string;
  draft: RuleDraft;
} {
  const fresh = (): Kept<T> => {
    const start = create();
    return {
      start,
      fields: start,
      version: rule?.version,
      creates: new Map(),
      ids: new Map(),
    };
  };
  const [first] = useState(() => {
    const stored = keptOn(client).get(key) as Kept<T> | undefined;
    return { kept: stored ?? fresh(), restored: !!stored };
  });
  const [kept, setKept] = useState(first.kept);
  const [restored, setRestored] = useState(first.restored);
  // Two changes in one event must both land, and state lags inside it.
  const latest = useRef(first.kept);
  const store = (next: Kept<T>) => {
    latest.current = next;
    if (isDirty(next)) keptOn(client).set(key, next);
    else keptOn(client).delete(key);
    setKept(next);
  };
  return {
    fields: kept.fields,
    change: (patch) => store({ ...latest.current, fields: { ...latest.current.fields, ...patch } }),
    version: kept.version,
    request: (action, input = {}) => {
      if (!creates(action, input)) return client.request(action, input);
      const { creates: made } = latest.current;
      // A save that worked without an answer also stored these two, so the form no longer asks for
      // them the second time. The Host knows the write again only by its first input.
      const { access: _access, profileFacts: _facts, ...record } = input;
      const key = JSON.stringify([action, record], (name, value: unknown) =>
        // A new answer's fact is a saved one after such a save.
        name === "expectedText" ? undefined : value,
      );
      const write = made.get(key) ?? { requestId: crypto.randomUUID(), input };
      made.set(key, write);
      return client.request(action, write.input, write.requestId);
    },
    idFor: (name) => {
      const { ids } = latest.current;
      const id = ids.get(name) ?? crypto.randomUUID();
      ids.set(name, id);
      return id;
    },
    draft: {
      dirty: isDirty(kept),
      restored,
      changed: kept.version !== rule?.version,
      startOver: () => {
        store(fresh());
        setRestored(false);
      },
      keepMine: () => store({ ...latest.current, version: rule?.version }),
      goOnFrom: (version) => store({ ...latest.current, version }),
      forget: () => keptOn(client).delete(key),
    },
  };
}
