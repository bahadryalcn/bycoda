import { useCallback, useEffect, useRef, useState } from "react";
import type { AudienceFilter, SocialList, SocialPerson } from "../../model/audience";
import type { Capability, SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { PeopleListInput } from "../../model/socialActions";
import { errorMessage, isFilterEmpty, peopleScope } from "./audienceModel";

export const PEOPLE_PAGE_SIZE = 100;
const SEARCH_DELAY_MS = 250;

export type AudienceData = {
  lists: SocialList[];
  accounts: SocialAccount[];
  capabilities: Record<string, Capability[]>;
  people: SocialPerson[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error?: { details: string; searchUnsupported: boolean };
  moreError?: string;
  loadMore: () => void;
  reload: () => void;
  /** Replaces one loaded row after a successful edit, without a round trip. */
  patchPerson: (person: SocialPerson) => void;
  removePeople: (personIds: readonly string[]) => void;
};

type LoadedPeople = {
  client: SocialClient;
  listId: string | null;
  search: string;
  filterKey: string;
  input: PeopleListInput;
  items: SocialPerson[];
  next?: string;
};

/** The people query for a list, quick filters and search text. */
export function audienceQuery(
  list: SocialList | undefined,
  query: string,
  quickFilter?: AudienceFilter,
): PeopleListInput {
  const scope = peopleScope(list);
  const text = query.trim();
  if (list?.kind === "dynamic") {
    if (!text) return scope;
    if (list.filter?.query?.trim()) return { listId: list.id, search: text };
    return { ...scope, filter: { ...scope.filter, query: text } };
  }
  const hasQuick = quickFilter ? !isFilterEmpty(quickFilter) : false;
  if (!text && !hasQuick) return scope;
  const merged: AudienceFilter = {
    ...(hasQuick ? quickFilter : {}),
    ...(text ? { query: text } : {}),
  };
  return { ...scope, filter: merged };
}

/**
 * Lists, accounts and one page at a time of people for the selected list, quick filters and search.
 * Responses that arrive after the selection changed are dropped, so an old list never
 * overwrites the one on screen.
 */
export function useAudienceData(
  client: SocialClient,
  selection: { listId: string | null; query: string; filter?: AudienceFilter },
): AudienceData {
  const { listId, filter } = selection;
  const search = selection.query.trim();
  const filterKey = filter && !isFilterEmpty(filter) ? JSON.stringify(filter) : "";
  const [lists, setLists] = useState<SocialList[]>([]);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [capabilities, setCapabilities] = useState<Record<string, Capability[]>>({});
  const [loaded, setLoaded] = useState<LoadedPeople>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<AudienceData["error"]>();
  const [moreError, setMoreError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const requestRef = useRef(0);
  const current =
    loaded?.client === client &&
    loaded.listId === listId &&
    loaded.search === search &&
    loaded.filterKey === filterKey
      ? loaded
      : undefined;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- load the selected people window and cancel reads when it changes
  useEffect(() => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadingMore(false);
    setError(undefined);
    setMoreError(undefined);
    const parsedFilter: AudienceFilter | undefined = filterKey
      ? (JSON.parse(filterKey) as AudienceFilter)
      : undefined;
    const timer = window.setTimeout(
      () => {
        let segmentSearch = false;
        Promise.all([client.lists.list(), client.snapshot()])
          .then(async ([listResult, snapshot]) => {
            if (request !== requestRef.current) return;
            setLists(listResult.items);
            setAccounts(snapshot.accounts);
            setCapabilities(snapshot.capabilities ?? {});
            const list = listResult.items.find((item) => item.id === listId);
            const input = audienceQuery(list, search, parsedFilter);
            segmentSearch = input.search !== undefined;
            const page = await client.people.list({ ...input, limit: PEOPLE_PAGE_SIZE });
            if (request !== requestRef.current) return;
            setLoaded({
              client,
              listId,
              search,
              filterKey,
              input,
              items: page.items,
              next: page.next,
            });
          })
          .catch((err: unknown) => {
            if (request !== requestRef.current) return;
            const details = errorMessage(err);
            setError({
              details,
              searchUnsupported:
                segmentSearch && details.includes("Unknown or protected social field."),
            });
          })
          .finally(() => {
            if (request === requestRef.current) setLoading(false);
          });
      },
      search ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      window.clearTimeout(timer);
      // eslint-disable-next-line react-hooks/exhaustive-deps -- a request counter, not a DOM node: bumping it invalidates this window's reads and its load-more
      ++requestRef.current;
    };
  }, [client, listId, search, filterKey, revision]);

  const loadMore = useCallback(() => {
    if (!current?.next || loading || loadingMore || error) return;
    const request = requestRef.current;
    setLoadingMore(true);
    client.people
      .list({ ...current.input, cursor: current.next, limit: PEOPLE_PAGE_SIZE })
      .then((page) => {
        if (request !== requestRef.current) return;
        setLoaded(
          (previous) =>
            previous && { ...previous, items: [...previous.items, ...page.items], next: page.next },
        );
        setMoreError(undefined);
      })
      .catch((err: unknown) => {
        if (request === requestRef.current) setMoreError(errorMessage(err));
      })
      .finally(() => {
        if (request === requestRef.current) setLoadingMore(false);
      });
  }, [client, current, error, loading, loadingMore]);

  const reload = useCallback(() => setRevision((value) => value + 1), []);

  const patchPerson = useCallback((person: SocialPerson) => {
    setLoaded(
      (previous) =>
        previous && {
          ...previous,
          items: previous.items.map((row) => (row.id === person.id ? person : row)),
        },
    );
  }, []);

  const removePeople = useCallback((personIds: readonly string[]) => {
    const removed = new Set(personIds);
    setLoaded(
      (previous) =>
        previous && {
          ...previous,
          items: previous.items.filter((row) => !removed.has(row.id)),
        },
    );
  }, []);

  return {
    lists,
    accounts,
    capabilities,
    people: current?.items ?? [],
    hasMore: Boolean(current?.next),
    loading: loading || (!current && !error),
    loadingMore: Boolean(current) && loadingMore,
    error,
    moreError: current ? moreError : undefined,
    loadMore,
    reload,
    patchPerson,
    removePeople,
  };
}
