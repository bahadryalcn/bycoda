import { PickerList, usePickerList, type PickerOption } from "../../../shared/ui/picker";
import { InlineAction } from "../../../shared/ui/ActionHost";
import { Tab, TabList, Tabs } from "../../../shared/ui/Tabs";
import { PopoverSearchHeader } from "../../../shared/ui/PopoverSearchHeader";
import { useLocale, useT } from "../../../shared/i18n";
import { ChevronDown, ChevronRight, Home, Star } from "../../../shared/ui/icons";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Text } from "../../../shared/ui/Text";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ModelFactsHeading, ModelRowFacts } from "../../model-routing/public/modelFacts";
import { type AgentModel, type ModelPickerTab } from "../model/models";
import { harnessUnavailableHint } from "../../../integrations/harness/core/availability";
import { useModelSource } from "./modelSource";
import { HARNESS_TITLE, type HarnessId } from "../model/session";
import { HarnessIcon } from "./HarnessIcon";
import {
  LimitAlertIcon,
  ModelAccountNumber,
  type ModelAccountIdentity,
} from "./ModelAccountIdentity";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { modelGroups } from "../model/modelPickerData";
import {
  modelChoiceBaseName,
  modelChoiceKey,
  type AccountModelChoice,
} from "../model/accountModelChoices";

// Each model row mounts a favorite action; bound that work for medium catalogs too.
const MODEL_WINDOW_THRESHOLD = 24;
/** Value of the row that folds superseded models; model rows use JSON keys, so it never collides. */
const OLDER_ROW = "older-models";

/** Where new conversations start, marked on the rail and the rows. */
export type ModelDefaultMark = {
  harness: HarnessId;
  isDefault: (item: AgentModel) => boolean;
  /** The project pins it, rather than following the global choice. */
  pinned: boolean;
  /** Provider › account › model, for the rail tooltip. */
  path: string;
};

export type ModelBrowserProps = {
  harnesses: HarnessId[];
  tab: ModelPickerTab;
  models: AgentModel[];
  currentId: string;
  active: number;
  query: string;
  favorites: string[];
  searchRef: React.RefObject<HTMLInputElement | null>;
  autoFocusSearch?: boolean;
  onQuery: (query: string) => void;
  onSelectTab: (tab: ModelPickerTab) => void;
  onActive: (index: number) => void;
  onPick: (model: AgentModel) => void;
  modelLimitReason?: (model: AccountModelChoice) => string | undefined;
  /** Exhausted-account reason per provider tab, for the rail icon and single-line list header. */
  railLimitReasons?: Partial<Record<HarnessId, string>>;
  onToggleFavorite: (id: string) => void;
  /** Superseded models at the end of the list, folded behind one row. */
  older?: { count: number; from: number; open: boolean; onToggle: () => void };
  /** Show each model's strength and list price. */
  showFacts?: boolean;
  /** An open control beside the list must survive pointer drift across the rail. */
  holdPreview?: boolean;
  defaultMark?: ModelDefaultMark;
  railAccounts?: Partial<Record<HarnessId, ModelAccountIdentity | undefined>>;
  /** Between the search field and the list, e.g. the provider title and account control. */
  header?: ReactNode;
  /** First row of the list, e.g. an inherit choice. */
  leading?: ReactNode;
  /** Account list shown above the model rows. */
  body?: ReactNode;
  /** Replaces the browser contents while editing a separate selection. */
  editor?: ReactNode;
  footer?: ReactNode;
};

/** Provider rail, model search and model list, shared by the model flyout and panel. */
export function ModelBrowser({
  harnesses,
  tab,
  models,
  currentId,
  active,
  query,
  favorites,
  railAccounts,
  searchRef,
  autoFocusSearch = false,
  editor,
  onQuery,
  onSelectTab,
  onActive,
  onPick,
  modelLimitReason,
  railLimitReasons,
  onToggleFavorite,
  older,
  showFacts = false,
  holdPreview = false,
  defaultMark,
  header,
  leading,
  body,
  footer,
}: ModelBrowserProps) {
  const t = useT();
  const listId = useId();
  const source = useModelSource();
  const searching = query.trim().length > 0;
  const [olderActive, setOlderActive] = useState(false);
  // A passing pointer previews a provider only while it cannot discard anything: a typed
  // search or the open account list must survive pointer drift across the rail. Click and
  // keyboard activation still switch providers on purpose.
  const previewOnHover = query.length === 0 && body == null && !holdPreview;

  // Popover measures its initially hidden frame during layout. Focus only
  // after that measurement, when the browser can focus the visible input.
  useEffect(() => {
    if (!autoFocusSearch) return;
    const frame = requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocusSearch, searchRef]);

  const keys = models.map(modelChoiceKey);
  const indexByKey = new Map(keys.map((key, index) => [key, index]));
  const favoriteIds = new Set(favorites);
  // On a single provider tab, show the limit status once in a quiet header instead of repeating it on every row.
  const tabLimitReason = tab !== "favorites" && !searching ? railLimitReasons?.[tab] : undefined;
  const mixedProviders = tab === "favorites" || searching;
  const groupName = (group: { id: string; name?: string }) =>
    group.id === "favorites"
      ? t("Favorites")
      : group.id === "recent"
        ? t("Recently used")
        : group.name;
  const rows = (from: number, to: number): PickerOption[] =>
    modelGroups(tab, models.slice(from, to), { searching, favorites }).flatMap((group) =>
      group.models.map(({ item, index: position }) => {
        const index = from + position;
        const account = item as AccountModelChoice;
        const reason = modelLimitReason?.(account);
        const available = source.available(item.harness);
        const inlineReason = tabLimitReason && reason === tabLimitReason ? undefined : reason;
        const description = [
          account.accountNumber !== undefined ? account.accountLabel : undefined,
          inlineReason,
        ]
          .filter(Boolean)
          .join(" · ");
        return {
          value: keys[index]!,
          title: modelChoiceBaseName(item as AccountModelChoice),
          accessibleLabel:
            mixedProviders || (item as AccountModelChoice).accountNumber !== undefined || reason
              ? [
                  modelChoiceBaseName(item as AccountModelChoice),
                  item.provider?.name ?? HARNESS_TITLE[item.harness],
                  (item as AccountModelChoice).accountNumber !== undefined
                    ? (item as AccountModelChoice).accountLabel
                    : undefined,
                  reason,
                ]
                  .filter(Boolean)
                  .join(", ")
              : modelChoiceBaseName(item as AccountModelChoice),
          icon: <HarnessIcon harness={item.harness} className="icon-sm" />,
          description: description ? (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1">
              <ModelAccountNumber account={account} />
              <Text size="inherit" tone="inherit" wrap="anywhere">
                {description}
              </Text>
            </span>
          ) : undefined,
          trailing:
            showFacts || defaultMark?.isDefault(item) ? (
              <span className="flex items-center gap-2">
                {defaultMark?.isDefault(item) ? (
                  <Home
                    className="icon-sm"
                    data-model-default
                    aria-label={t("Default for this project")}
                  />
                ) : null}
                {showFacts ? (
                  // Beside the rail of a phone-wide panel the facts would leave no room for names.
                  <span className="contents @max-[26rem]/model-panel:hidden">
                    <ModelRowFacts harness={item.harness} model={item.aliasTarget ?? item.id} />
                  </span>
                ) : null}
              </span>
            ) : undefined,
          group: groupName(group),
          disabled: !available || !!reason,
          disabledReason: !available && !reason ? harnessUnavailableHint(item.harness) : undefined,
        };
      }),
    );
  const options: PickerOption[] = older
    ? [
        ...rows(0, older.from),
        {
          value: OLDER_ROW,
          title: t("Older models ({p0})", { p0: older.count }),
          icon: older.open ? (
            <ChevronDown className="icon-sm" />
          ) : (
            <ChevronRight className="icon-sm rtl:rotate-180" />
          ),
          onAction: older.onToggle,
        },
        ...rows(older.from, models.length),
      ]
    : rows(0, models.length);
  const list = usePickerList({
    id: listId,
    options,
    value: currentId,
    activeValue: older && olderActive ? OLDER_ROW : (keys[active] ?? null),
    onActiveValueChange: (value) => {
      setOlderActive(value === OLDER_ROW);
      if (value !== OLDER_ROW) onActive(value == null ? -1 : (indexByKey.get(value) ?? -1));
    },
    onChange: (value) => {
      const index = indexByKey.get(value);
      if (index !== undefined) onPick(models[index]!);
    },
    inputRef: searchRef,
  });

  return (
    <div className="flex min-h-0 min-w-0 flex-[1.15] @max-[32rem]/model-panel:min-h-60 @max-[32rem]/model-panel:shrink-0">
      <Tabs
        value={tab}
        onValueChange={onSelectTab}
        orientation="vertical"
        variant="tab"
        panels="none"
      >
        <TabList
          label={t("Providers")}
          // Width follows the tab button size (density-aware) plus padding and the 1px
          // divider, so the rail is never narrower than its buttons. Horizontal overflow is
          // clipped, never scrolled; only the vertical axis scrolls.
          className="flex w-[max(2.75rem,calc(var(--ui-control-height-compact)+0.75rem+1px))] shrink-0 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto overscroll-none"
        >
          <ProviderTabButton
            value="favorites"
            title={t("Favorites and recent")}
            onSelect={() => onSelectTab("favorites")}
            selected={tab === "favorites"}
            previewOnHover={previewOnHover}
          >
            <Star
              className="icon-md"
              strokeWidth={1.5}
              fill={tab === "favorites" ? "currentColor" : "none"}
            />
          </ProviderTabButton>
          {harnesses.map((harness) => {
            const account = railAccounts?.[harness];
            const limit = railLimitReasons?.[harness];
            const name =
              account?.accountNumber === undefined
                ? HARNESS_TITLE[harness]
                : `${HARNESS_TITLE[harness]} · ${account.accountLabel}`;
            const tooltip = [
              name,
              limit,
              defaultMark?.harness === harness
                ? t("Default: {p0}", { p0: defaultMark.path })
                : undefined,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <ProviderTabButton
                key={harness}
                value={harness}
                title={tooltip}
                selected={tab === harness}
                onSelect={() => onSelectTab(harness)}
                previewOnHover={previewOnHover}
              >
                <span className="relative block">
                  <HarnessIcon harness={harness} className="icon-md" />
                  {limit ? (
                    <LimitAlertIcon size="xs" className="absolute -end-2 -inset-bs-1.5" />
                  ) : (
                    <ModelAccountNumber
                      compact
                      account={account}
                      className="absolute -end-2 -inset-bs-1.5"
                    />
                  )}
                  {defaultMark?.harness === harness &&
                  !limit &&
                  account?.accountNumber === undefined ? (
                    <StatusDot
                      data-model-default-provider
                      className="absolute -inset-bs-0.5 -end-1.5"
                    />
                  ) : null}
                </span>
              </ProviderTabButton>
            );
          })}
        </TabList>
      </Tabs>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {editor ?? (
          <>
            <PopoverSearchHeader
              {...list.searchProps}
              size="md"
              label={t("Search models")}
              value={query}
              autoFocus={false}
              onValueChange={onQuery}
            />
            {header}
            {tabLimitReason && !body ? (
              <div
                data-model-provider-limit
                {...surfaceAttributes(
                  { frame: "pane", edge: "bottom" },
                  "flex shrink-0 items-center gap-1.5 px-3 py-1.5",
                )}
              >
                <LimitAlertIcon size="sm" />
                <Text size="caption" tone="secondary" truncate className="min-w-0">
                  {tabLimitReason}
                </Text>
              </div>
            ) : null}
            <PickerList
              scrollHeader={
                <>
                  {body}
                  {leading}
                  {showFacts && models.length > 0 && !body ? (
                    <div className="flex justify-end ps-3 pe-12 pt-1.5 @max-[26rem]/model-panel:hidden">
                      <ModelFactsHeading />
                    </div>
                  ) : null}
                </>
              }
              label={t("Models")}
              controller={list}
              query={query}
              windowed={models.length > MODEL_WINDOW_THRESHOLD}
              selectionIndicator="start"
              emptyLabel={
                searching
                  ? t("No matching models")
                  : tab === "favorites"
                    ? t("No favorite or recent models")
                    : !source.available(tab)
                      ? harnessUnavailableHint(tab)
                      : tab === "codex"
                        ? t("Loading Codex models…")
                        : t("No matching models")
              }
              renderOptionActions={(option) => {
                const item = models[indexByKey.get(option.value) ?? -1];
                if (!item) return null;
                const favorited = favoriteIds.has(item.id);
                return (
                  <InlineAction
                    className="shrink-0"
                    reveal={favorited ? "always" : "interaction"}
                    label={favorited ? t("Remove from favorites") : t("Add to favorites")}
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onToggleFavorite(item.id)}
                  >
                    <Star
                      className="icon-sm"
                      strokeWidth={1.5}
                      fill={favorited ? "currentColor" : "none"}
                    />
                  </InlineAction>
                );
              }}
            />
            {footer}
          </>
        )}
      </div>
    </div>
  );
}

function ProviderTabButton({
  value,
  title,
  selected,
  onSelect,
  previewOnHover,
  children,
}: {
  value: string;
  title: string;
  selected: boolean;
  onSelect: () => void;
  /** Whether a moving pointer may select this tab; false keeps the search and account list. */
  previewOnHover: boolean;
  children: ReactNode;
}) {
  useLocale();
  return (
    <Tab
      // max-w-full: if a vertical scrollbar takes width from the rail, the tab narrows with
      // it instead of overflowing, so its selected/hover fill stays inside the rail.
      className="max-w-full shrink-0"
      value={value}
      iconOnly
      label={title}
      type="button"
      tooltip={title}
      onMouseDown={(event) => event.preventDefault()}
      // Only a moving pointer previews a provider: a flyout that opens under a
      // resting pointer must keep its initial tab.
      onMouseMove={
        selected || !previewOnHover
          ? undefined
          : (event) => {
              if (event.movementX || event.movementY) onSelect();
            }
      }
    >
      <span className="shrink-0">{children}</span>
    </Tab>
  );
}
