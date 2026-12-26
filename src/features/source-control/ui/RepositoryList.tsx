import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n/git";
import { pathKey } from "../../../shared/lib/paths";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { FolderGit2 } from "../../../shared/ui/icons";
import { CheckoutIdentity, CheckoutStatus } from "./CheckoutIdentity";

export type RepositoryListItem = {
  path: string;
  label: string;
  /** Where the repository is, in words a person can read. */
  hint: string;
  branch?: string;
  changes: number;
  ahead: number;
  behind: number;
  hasPointer?: boolean;
};

/** Up to this many repositories are all listed; more fold behind one row with a search. */
const LISTED_REPOSITORIES = 4;

const waits = (item: RepositoryListItem) => item.changes > 0 || item.ahead > 0 || !!item.hasPointer;

/**
 * The repositories of a workspace or checkout, one row each, above the shown repository's own
 * panel. With many of them only the shown one stays, next to how many others wait for a commit
 * or push; opening that row lists and searches them all, waiting ones first.
 */
export function RepositoryList({
  items,
  selectedPath,
  onSelect,
}: {
  items: readonly RepositoryListItem[];
  selectedPath: string;
  onSelect: (path: string) => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const isSelected = (item: RepositoryListItem) => pathKey(item.path) === pathKey(selectedPath);
  const folded = items.length > LISTED_REPOSITORIES;
  const others = items.filter((item) => !isSelected(item));
  const waiting = others.filter(waits);
  const needle = query.trim().toLocaleLowerCase();
  const found = [...waiting, ...others.filter((item) => !waits(item))].filter((item) =>
    `${item.label}\n${item.branch ?? ""}\n${item.path}`.toLocaleLowerCase().includes(needle),
  );
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const choose = (path: string) => {
    onSelect(path);
    close();
  };
  const rows = (listed: readonly RepositoryListItem[]) =>
    listed.map((item) => (
      <li key={item.path}>
        <RepositoryRow item={item} selected={isSelected(item)} onSelect={() => choose(item.path)} />
      </li>
    ));

  return (
    <div
      {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "shrink-0 px-1 py-1")}
      data-repository-list=""
    >
      <ul aria-label={t("Repositories")}>{rows(folded ? items.filter(isSelected) : items)}</ul>
      {folded ? (
        <Button
          variant="item"
          size="sm"
          motion="none"
          type="button"
          textTone="secondary"
          expanded={open}
          chevron="start"
          className="w-full min-w-0"
          data-repository-more=""
          onClick={() => (open ? close() : setOpen(true))}
        >
          {waiting.length > 0
            ? t("{p0} more to commit or push", { p0: waiting.length })
            : t("All repositories")}
        </Button>
      ) : null}
      {folded && open ? (
        <>
          <SearchInput
            appearance="field"
            autoFocus
            value={query}
            aria-label={t("Search repositories…")}
            placeholder={t("Search repositories…")}
            containerClassName="my-1 w-full"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && found[0])
                choose(found[0].path);
              else if (event.key === "Escape") {
                event.preventDefault();
                close();
              }
            }}
          />
          {found.length > 0 ? (
            <ul aria-label={t("All repositories")} className="max-h-[40vh] overflow-y-auto">
              {rows(found)}
            </ul>
          ) : (
            <EmptyState
              size="inline"
              kind="filtered"
              inset="row"
              description={t("No matching repositories")}
            />
          )}
        </>
      ) : null}
    </div>
  );
}

function RepositoryRow({
  item,
  selected,
  onSelect,
}: {
  item: RepositoryListItem;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <Button
      variant="item"
      size="sm"
      motion="none"
      type="button"
      selected={selected}
      aria-current={selected ? "true" : undefined}
      tooltip={item.hint}
      className="w-full min-w-0 justify-start gap-2"
      data-repository-switch={item.path}
      onClick={onSelect}
    >
      <FolderGit2 aria-hidden className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />
      <CheckoutIdentity icon={false} title={item.label} detail={item.branch} />
      {item.hasPointer ? (
        <Badge size="xs" tone="warning" appearance="subtle">
          {t("Pointer changed")}
        </Badge>
      ) : null}
      <CheckoutStatus changes={item.changes} ahead={item.ahead} behind={item.behind} />
    </Button>
  );
}
