import { useState, type ReactNode } from "react";
import { t } from "../../../shared/i18n";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { SEARCH_FROM } from "../model/routingEditor";

/** Filter only the rendered rows. Priority and bulk actions use the full list. */
export function ModelList<T>({
  label,
  items,
  searchText,
  children,
}: {
  label: string;
  items: T[];
  searchText: (item: T) => string;
  children: (item: T) => ReactNode;
}) {
  const [search, setSearch] = useState("");
  const searchable = items.length > SEARCH_FROM || !!search;
  const query = search.trim().toLocaleLowerCase();
  const visible = query
    ? items.filter((item) => searchText(item).toLocaleLowerCase().includes(query))
    : items;
  return (
    <>
      {searchable ? (
        <div className="px-4 py-2">
          <SearchInput
            appearance="field"
            aria-label={label}
            placeholder={t("Search models")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      ) : null}
      {visible.length ? (
        <ul className="decision-model-list" aria-label={label}>
          {visible.map(children)}
        </ul>
      ) : (
        <EmptyState
          size="inline"
          kind="filtered"
          description={t("No results")}
          onReset={() => setSearch("")}
          resetLabel={t("Clear search")}
        />
      )}
    </>
  );
}
