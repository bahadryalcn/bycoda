import { useEffect, useRef, useState } from "react";
import {
  appearanceCategoriesOf,
  type AppearanceSort,
  type AppearanceVisibility,
  type SharedAppearanceSummary,
} from "@bycoda/account-contracts";
import { t, useLocale } from "../../../../../shared/i18n";
import { copyText } from "../../../../../platform/tauri/clipboard";
import { openExternal } from "../../../../../platform/tauri/openExternal";
import { errorText } from "../../../../../shared/lib/errors";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import { observeVisible } from "../../../../../shared/lib/observeVisible";
import { Badge, type BadgeTone } from "../../../../../shared/ui/Badge";
import { Button } from "../../../../../shared/ui/Button";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { DropdownMenu, type DropdownMenuItem } from "../../../../../shared/ui/DropdownMenu";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { SearchInput } from "../../../../../shared/ui/SearchInput";
import { SegmentedControl } from "../../../../../shared/ui/SegmentedControl";
import { TextField } from "../../../../../shared/ui/TextField";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Link,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Save,
  Share,
  Trash2,
} from "../../../../../shared/ui/icons";
import { Group, Row, SettingsFeedback } from "../../../../../shared/ui/settings";
import {
  AccountSignIn,
  AccountSignInNotice,
  accountApi,
  accountAppearancesUrl,
  accountAppearanceUrl,
  AccountNativeError,
  isSignedIn,
  reportAccountFailure,
  startAccount,
  useAccount,
} from "../../../../account";
import { useSharedAppearanceImageUrl } from "../../../model/appearanceImageTransfer";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import {
  parseShareCodeInput,
  subscribeCommunityAppearancesChanged,
  toSharedAppearancePayload,
} from "../../../model/sharedAppearance";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { AppearanceCard } from "../controls/AppearanceCard";
import { AppearanceCardsSkeleton } from "../controls/AppearanceCardsSkeleton";
import { AppearanceMiniature } from "../community/AppearanceMiniature";
import {
  applySharedAppearance,
  importCategoriesFor,
  saveSharedAppearanceLocally,
} from "../community/ImportAppearanceDialog";
import styles from "../community/CommunitySection.module.css";
import { openImportAppearance, openShareAppearance } from "../community/shareBridge";
import { AppearanceSection } from "./AppearanceSection";

type SchemeFilter = "all" | "dark" | "light";
type Notice = { tone: "success" | "danger"; headline: string; detail?: string };
type LoadFailure = { headline: string; detail?: string; retryable?: boolean };

const GALLERY_PAGE_SIZE = 24;
const SEARCH_DEBOUNCE_MS = 220;

/** Card preview of a shared look with its background thumbnail. */
function SharedAppearancePreview({
  item,
  scheme,
}: {
  item: SharedAppearanceSummary;
  scheme?: "light" | "dark";
}) {
  const imageUrl = useSharedAppearanceImageUrl(item, "thumb");
  return <AppearanceMiniature payload={item.payload} scheme={scheme} imageUrl={imageUrl} />;
}

function formatSaves(count: number): string {
  return count === 1 ? t("1 save") : t("{p0} saves", { p0: count });
}

function cardSubtitle(item: SharedAppearanceSummary): string {
  const saves = formatSaves(item.saveCount);
  return item.showAuthor && item.author?.displayName
    ? `${item.author.displayName}, ${saves}`
    : saves;
}

function visibilityBadge(visibility: AppearanceVisibility): { label: string; tone: BadgeTone } {
  switch (visibility) {
    case "public":
      return { label: t("Public"), tone: "accent" };
    case "link":
      return { label: t("Link only"), tone: "neutral" };
    case "off":
      return { label: t("Off"), tone: "warning" };
  }
}

function CardMenuButton({
  items,
  onPick,
  disabled,
  disabledReason,
}: {
  items: DropdownMenuItem[];
  onPick: (id: string) => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        iconOnly
        size="sm"
        variant="ghost"
        label={t("More actions")}
        title=""
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        disabledReason={disabledReason}
        onClick={() => setOpen((current) => !current)}
      >
        <MoreHorizontal />
      </Button>
      {open ? (
        <DropdownMenu
          anchor={trigger}
          returnFocusRef={trigger}
          label={t("More actions")}
          items={items}
          onClose={() => setOpen(false)}
          onPick={onPick}
        />
      ) : null}
    </>
  );
}

/**
 * Community appearances tab: import by link/code, browse and filter the public gallery, and
 * (when signed in) manage published looks and sync appearances saved to the user's Bycoda account.
 */
export function CommunitySection({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  const account = useAccount();
  const signedIn = isSignedIn(account.state);
  const unavailable = account.state.phase === "unavailable";
  const busyReason = t("Updating appearance…");
  const { confirm, dialog } = useConfirm();

  const rootRef = useRef<HTMLDivElement>(null);
  const [activated, setActivated] = useState(false);

  // Group 1: inline import bar
  const [importInput, setImportInput] = useState("");
  const [importValidation, setImportValidation] = useState<string | null>(null);

  // Group 2: community gallery
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [schemeFilter, setSchemeFilter] = useState<SchemeFilter>("all");
  const [sort, setSort] = useState<AppearanceSort>("popular");
  const [galleryItems, setGalleryItems] = useState<SharedAppearanceSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [galleryLoadingMore, setGalleryLoadingMore] = useState(false);
  const [galleryFailure, setGalleryFailure] = useState<LoadFailure | null>(null);
  const [moreFailure, setMoreFailure] = useState<LoadFailure | null>(null);
  const [galleryNotice, setGalleryNotice] = useState<Notice | null>(null);
  const [galleryReloadKey, setGalleryReloadKey] = useState(0);

  // Groups 3 & 4: account-owned published & saved appearances
  const [publishedItems, setPublishedItems] = useState<SharedAppearanceSummary[]>([]);
  const [savedItems, setSavedItems] = useState<SharedAppearanceSummary[]>([]);
  const [mineLoading, setMineLoading] = useState(false);
  const [mineFailure, setMineFailure] = useState<LoadFailure | null>(null);
  const [mineNotice, setMineNotice] = useState<Notice | null>(null);
  const [savedNotice, setSavedNotice] = useState<Notice | null>(null);
  const [mineReloadKey, setMineReloadKey] = useState(0);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const galleryRequestSeq = useRef(0);
  const mineRequestSeq = useRef(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- activates lazy API fetching only once this tab is actually visible (not hidden in Activity or [hidden] search reveal).
  useEffect(() => {
    const node = rootRef.current;
    if (!node || activated) return;
    if (!node.closest("[hidden]")) {
      setActivated(true);
      return;
    }
    return observeVisible(node, (visible) => {
      if (visible && !node.closest("[hidden]")) setActivated(true);
    });
  }, [activated]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- debounces gallery search text so typing does not fire a network call per keystroke.
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setDebouncedSearch("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedSearch(trimmed), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- refreshes community lists when Share or Import dialogs publish or save an appearance.
  useEffect(() => {
    return subscribeCommunityAppearancesChanged(() => {
      setGalleryReloadKey((count) => count + 1);
      setMineReloadKey((count) => count + 1);
    });
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- lazily fetches the public gallery when the Community tab is visible and filters change.
  useEffect(() => {
    if (!activated || unavailable) return;
    const seq = ++galleryRequestSeq.current;
    const controller = new AbortController();
    setGalleryLoading(true);
    setGalleryFailure(null);
    // A page still loading for the old filters is dropped, so it must not stay pending.
    setGalleryLoadingMore(false);
    setMoreFailure(null);
    void (async () => {
      try {
        await startAccount();
        if (controller.signal.aborted || seq !== galleryRequestSeq.current) return;
        const response = await accountApi().listPublicAppearances(
          {
            query: {
              ...(debouncedSearch ? { q: debouncedSearch } : {}),
              scheme: schemeFilter,
              sort,
              limit: GALLERY_PAGE_SIZE,
            },
          },
          { signal: controller.signal },
        );
        if (controller.signal.aborted || seq !== galleryRequestSeq.current) return;
        setGalleryItems(response.items);
        setNextCursor(response.nextCursor);
      } catch (cause) {
        if (controller.signal.aborted || seq !== galleryRequestSeq.current) return;
        if (cause instanceof AccountNativeError && cause.kind === "notConfigured") {
          setGalleryFailure({
            headline: t("Community gallery is not configured in this build."),
            retryable: false,
          });
        } else {
          setGalleryFailure({
            headline: t("Could not load community appearances."),
            detail: errorText(cause),
          });
        }
      } finally {
        if (seq === galleryRequestSeq.current) setGalleryLoading(false);
      }
    })();
    return () => controller.abort();
  }, [activated, unavailable, debouncedSearch, schemeFilter, sort, galleryReloadKey]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- lazily fetches the signed-in user's published and saved appearances once the tab is visible.
  useEffect(() => {
    if (!activated || !signedIn) {
      setPublishedItems([]);
      setSavedItems([]);
      setMineFailure(null);
      return;
    }
    const seq = ++mineRequestSeq.current;
    const controller = new AbortController();
    setMineLoading(true);
    setMineFailure(null);
    void (async () => {
      try {
        await startAccount();
        if (controller.signal.aborted || seq !== mineRequestSeq.current) return;
        const response = await accountApi().listMyAppearances({ signal: controller.signal });
        if (controller.signal.aborted || seq !== mineRequestSeq.current) return;
        setPublishedItems(response.published);
        setSavedItems(response.saved);
      } catch (cause) {
        if (controller.signal.aborted || seq !== mineRequestSeq.current) return;
        await reportAccountFailure(cause).catch(() => undefined);
        setMineFailure({
          headline: t("Could not load your shared and saved appearances."),
          detail: errorText(cause),
        });
      } finally {
        if (seq === mineRequestSeq.current) setMineLoading(false);
      }
    })();
    return () => controller.abort();
  }, [activated, signedIn, mineReloadKey]);

  const savedIdSet = new Set(savedItems.map((item) => item.id));
  const galleryUrl = accountAppearancesUrl();
  const hasFilters = Boolean(debouncedSearch || schemeFilter !== "all");
  // A build without a gallery has nothing to search or filter, however that was learned.
  const notConfigured = unavailable || galleryFailure?.retryable === false;

  const resetFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setSchemeFilter("all");
    setSort("popular");
  };

  const loadMore = async () => {
    if (!nextCursor || galleryLoadingMore) return;
    const seq = galleryRequestSeq.current;
    setGalleryLoadingMore(true);
    setMoreFailure(null);
    try {
      await startAccount();
      if (seq !== galleryRequestSeq.current) return;
      const response = await accountApi().listPublicAppearances({
        query: {
          ...(debouncedSearch ? { q: debouncedSearch } : {}),
          scheme: schemeFilter,
          sort,
          cursor: nextCursor,
          limit: GALLERY_PAGE_SIZE,
        },
      });
      if (seq !== galleryRequestSeq.current) return;
      setGalleryItems((prev) => {
        const seen = new Set(prev.map((entry) => entry.id));
        const additions = response.items.filter((entry) => !seen.has(entry.id));
        return [...prev, ...additions];
      });
      setNextCursor(response.nextCursor);
    } catch (cause) {
      if (seq !== galleryRequestSeq.current) return;
      setMoreFailure({
        headline: t("Could not load more appearances."),
        detail: errorText(cause),
      });
    } finally {
      if (seq === galleryRequestSeq.current) setGalleryLoadingMore(false);
    }
  };

  // Quick actions take the same default categories as the Import dialog, image included.
  const applyShared = async (
    item: SharedAppearanceSummary,
    setNotice: (next: Notice | null) => void,
  ) => {
    try {
      await applySharedAppearance(appearance, item, importCategoriesFor(item, appearance));
      setNotice({ tone: "success", headline: t("Applied “{p0}”.", { p0: item.name }) });
    } catch (cause) {
      setNotice({
        tone: "danger",
        headline: t("Could not apply “{p0}”.", { p0: item.name }),
        detail: errorText(cause),
      });
    }
  };

  const saveLocally = async (
    item: SharedAppearanceSummary,
    setNotice: (next: Notice | null) => void,
  ) => {
    let outcome: Awaited<ReturnType<typeof saveSharedAppearanceLocally>>;
    try {
      outcome = await saveSharedAppearanceLocally(
        item,
        appearance.preferences,
        importCategoriesFor(item, appearance),
      );
    } catch (cause) {
      setNotice({
        tone: "danger",
        headline: t("Could not save to your local themes."),
        detail: errorText(cause),
      });
      return;
    }
    if (outcome === "full") {
      setNotice({ tone: "danger", headline: t("Your saved themes list is full.") });
      return;
    }
    if (outcome === "failed") {
      setNotice({ tone: "danger", headline: t("Could not save to your local themes.") });
      return;
    }
    setNotice({
      tone: "success",
      headline: t("Saved “{p0}” to your themes.", { p0: item.name }),
    });
  };

  const copyShareLink = async (
    item: SharedAppearanceSummary,
    setNotice: (next: Notice | null) => void,
  ) => {
    const shareText = accountAppearanceUrl(item.code) ?? item.code;
    try {
      await copyText(shareText);
      setNotice({
        tone: "success",
        headline: accountAppearanceUrl(item.code)
          ? t("Copied link for “{p0}”.", { p0: item.name })
          : t("Copied share code for “{p0}”.", { p0: item.name }),
      });
    } catch (cause) {
      setNotice({
        tone: "danger",
        headline: t("Could not copy share link."),
        detail: errorText(cause),
      });
    }
  };

  // The outcome is reported in the group whose menu was used.
  const toggleSaveAccount = async (
    item: SharedAppearanceSummary,
    setNotice: (next: Notice | null) => void,
  ) => {
    if (!signedIn || mutatingId) return;
    const alreadySaved = savedIdSet.has(item.id);
    setMutatingId(item.id);
    setGalleryNotice(null);
    setMineNotice(null);
    setSavedNotice(null);
    try {
      await startAccount();
      if (alreadySaved) {
        await accountApi().unsaveAppearance({ params: { code: item.code } });
        setSavedItems((prev) => prev.filter((entry) => entry.id !== item.id));
        setGalleryItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? { ...entry, saveCount: Math.max(0, entry.saveCount - 1) }
              : entry,
          ),
        );
        setNotice({
          tone: "success",
          headline: t("Removed “{p0}” from your account.", { p0: item.name }),
        });
      } else {
        const response = await accountApi().saveAppearance({ params: { code: item.code } });
        setSavedItems((prev) => [
          response.appearance,
          ...prev.filter((entry) => entry.id !== item.id),
        ]);
        setGalleryItems((prev) =>
          prev.map((entry) => (entry.id === item.id ? response.appearance : entry)),
        );
        setNotice({
          tone: "success",
          headline: t("Saved “{p0}” to your account.", { p0: item.name }),
        });
      }
    } catch (cause) {
      await reportAccountFailure(cause).catch(() => undefined);
      setNotice({
        tone: "danger",
        headline: alreadySaved
          ? t("Could not remove “{p0}” from your account.", { p0: item.name })
          : t("Could not save “{p0}” to your account.", { p0: item.name }),
        detail: errorText(cause),
      });
    } finally {
      setMutatingId(null);
    }
  };

  const updatePublished = async (
    item: SharedAppearanceSummary,
    body: Parameters<ReturnType<typeof accountApi>["updateMyAppearance"]>[0]["body"],
    successHeadline: string,
  ) => {
    if (!signedIn || mutatingId) return;
    setMutatingId(item.id);
    setMineNotice(null);
    try {
      await startAccount();
      const response = await accountApi().updateMyAppearance({
        params: { id: item.id },
        body,
      });
      setPublishedItems((prev) =>
        prev.map((entry) => (entry.id === item.id ? response.appearance : entry)),
      );
      setGalleryReloadKey((count) => count + 1);
      setMineNotice({ tone: "success", headline: successHeadline });
    } catch (cause) {
      await reportAccountFailure(cause).catch(() => undefined);
      setMineNotice({
        tone: "danger",
        headline: t("Could not update “{p0}”.", { p0: item.name }),
        detail: errorText(cause),
      });
    } finally {
      setMutatingId(null);
    }
  };

  const deletePublished = (item: SharedAppearanceSummary) => {
    confirm({
      title: t("Delete shared appearance"),
      message: t(
        "Delete “{p0}”? Its share link will stop working immediately. Local saved themes are not affected.",
        { p0: item.name },
      ),
      confirmLabel: t("Delete"),
      pendingLabel: t("Deleting…"),
      onConfirm: async () => {
        await startAccount();
        await accountApi().deleteMyAppearance({ params: { id: item.id } });
        setPublishedItems((prev) => prev.filter((entry) => entry.id !== item.id));
        setGalleryItems((prev) => prev.filter((entry) => entry.id !== item.id));
        setMineNotice({
          tone: "success",
          headline: t("Deleted “{p0}”.", { p0: item.name }),
        });
      },
    }).catch((cause: unknown) => console.error(cause));
  };

  const submitImportPreview = () => {
    const trimmed = importInput.trim();
    if (!trimmed) {
      setImportValidation(t("Paste an appearance link or share code."));
      return;
    }
    if (!parseShareCodeInput(trimmed)) {
      setImportValidation(t("Enter a valid appearance link or share code."));
      return;
    }
    setImportValidation(null);
    openImportAppearance(trimmed);
  };

  const renderNotice = (notice: Notice | null, dismiss: () => void) =>
    notice ? (
      notice.tone === "danger" ? (
        <InlineError details={notice.detail} action={{ label: t("Dismiss"), onClick: dismiss }}>
          {notice.headline}
        </InlineError>
      ) : (
        <InlineMessage tone="success" action={{ label: t("Dismiss"), onClick: dismiss }}>
          {notice.headline}
        </InlineMessage>
      )
    ) : null;

  return (
    <AppearanceSection id="community" title={t("Community")}>
      <div ref={rootRef} className="settings-topics">
        <Group
          id="community-import"
          title={t("Import from link or code")}
          description={t("Preview and apply an appearance shared from Bycoda.")}
          feedback={importValidation ? <InlineError>{importValidation}</InlineError> : undefined}
        >
          <Row label={t("Share link or code")} stacked>
            <div className={styles.importBar}>
              <div className={styles.importField}>
                <TextField
                  hideLabel
                  label={t("Share link or code")}
                  value={importInput}
                  placeholder={t("https://account.bycoda.codes/appearances/… or share code")}
                  onChange={(event) => {
                    setImportInput(event.target.value);
                    if (importValidation) setImportValidation(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) {
                      event.preventDefault();
                      submitImportPreview();
                    }
                  }}
                />
              </div>
              <Button
                variant="secondary"
                disabled={!importInput.trim()}
                disabledReason={t("Paste a share link or code first.")}
                onClick={submitImportPreview}
              >
                {t("Preview")}
              </Button>
            </div>
          </Row>
        </Group>

        <Group
          id="community-gallery"
          title={t("Community gallery")}
          action={
            <div className={styles.headerActions}>
              {galleryUrl ? (
                <Button
                  variant="ghost"
                  size="sm"
                  startIcon={<ExternalLink />}
                  onClick={() => {
                    openExternal(galleryUrl).catch((cause: unknown) =>
                      setGalleryNotice({
                        tone: "danger",
                        headline: t("Could not open the community gallery."),
                        detail: errorText(cause),
                      }),
                    );
                  }}
                >
                  {t("Open gallery")}
                </Button>
              ) : null}
              <Button
                variant="primary"
                size="sm"
                startIcon={<Share />}
                onClick={() => openShareAppearance()}
              >
                {t("Share current look")}
              </Button>
            </div>
          }
          feedback={renderNotice(galleryNotice, () => setGalleryNotice(null))}
        >
          {notConfigured ? (
            <div className={styles.stateWrap}>
              <EmptyState
                size="inline"
                description={t("Community appearances are not configured in this build.")}
              />
            </div>
          ) : (
            <>
              <div className={styles.toolbar}>
                <div className={styles.searchWrap}>
                  <SearchInput
                    standalone
                    aria-label={t("Search community appearances")}
                    placeholder={t("Search appearances…")}
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                  />
                </div>
                <div className={styles.filterGroup}>
                  <SegmentedControl
                    size="sm"
                    label={t("Color scheme")}
                    value={schemeFilter}
                    onValueChange={(value) =>
                      setSchemeFilter(value === "dark" || value === "light" ? value : "all")
                    }
                    options={[
                      { value: "all", label: t("All") },
                      { value: "dark", label: t("Dark") },
                      { value: "light", label: t("Light") },
                    ]}
                  />
                  <SegmentedControl
                    size="sm"
                    label={t("Sort order")}
                    value={sort}
                    onValueChange={(value) => setSort(value === "recent" ? "recent" : "popular")}
                    options={[
                      { value: "popular", label: t("Popular") },
                      { value: "recent", label: t("Newest") },
                    ]}
                  />
                </div>
              </div>

              <div className={styles.gridBody}>
                {galleryLoading && galleryItems.length === 0 ? (
                  <AppearanceCardsSkeleton label={t("Loading community appearances…")} />
                ) : galleryFailure && galleryItems.length === 0 ? (
                  <SettingsFeedback
                    state="error"
                    details={galleryFailure.detail}
                    retry={{
                      onRetry: () => setGalleryReloadKey((count) => count + 1),
                      pending: galleryLoading,
                    }}
                  >
                    {galleryFailure.headline}
                  </SettingsFeedback>
                ) : galleryItems.length === 0 ? (
                  hasFilters ? (
                    <EmptyState
                      size="inline"
                      kind="filtered"
                      description={t("No community appearances match your filters.")}
                      onReset={resetFilters}
                    />
                  ) : (
                    <EmptyState
                      size="inline"
                      kind="empty"
                      description={t("No public appearances have been shared yet.")}
                      action={{
                        label: t("Share current look"),
                        onClick: () => openShareAppearance(),
                      }}
                    />
                  )
                ) : (
                  <>
                    {galleryFailure ? (
                      <InlineError
                        details={galleryFailure.detail}
                        retry={{
                          onRetry: () => setGalleryReloadKey((count) => count + 1),
                          pending: galleryLoading,
                        }}
                      >
                        {galleryFailure.headline}
                      </InlineError>
                    ) : null}
                    <ul className={styles.grid} aria-label={t("Community gallery")}>
                      {galleryItems.map((item) => {
                        const isSaved = savedIdSet.has(item.id);
                        const menuItems: DropdownMenuItem[] = [
                          {
                            kind: "item",
                            id: "apply",
                            label: t("Apply"),
                            icon: <Check />,
                          },
                          {
                            kind: "item",
                            id: "save-local",
                            label: t("Save to my themes"),
                            icon: <Download />,
                          },
                          ...(signedIn
                            ? [
                                {
                                  kind: "item" as const,
                                  id: "save-account",
                                  label: isSaved
                                    ? t("Remove from account")
                                    : t("Save to my account"),
                                  icon: <Save />,
                                  disabled: mutatingId !== null,
                                  disabledReason: busyReason,
                                },
                              ]
                            : []),
                          {
                            kind: "item",
                            id: "copy-link",
                            label: t("Copy link"),
                            icon: <Copy />,
                          },
                        ];
                        return (
                          <AppearanceCard
                            key={item.id}
                            as="li"
                            preview={
                              <SharedAppearancePreview
                                item={item}
                                scheme={
                                  schemeFilter === "dark" || schemeFilter === "light"
                                    ? schemeFilter
                                    : undefined
                                }
                              />
                            }
                            title={item.name}
                            subtitle={cardSubtitle(item)}
                            onSelect={() => openImportAppearance(item.code)}
                            menu={
                              <CardMenuButton
                                items={menuItems}
                                disabled={mutatingId === item.id}
                                disabledReason={busyReason}
                                onPick={(actionId) => {
                                  if (actionId === "apply")
                                    applyShared(item, setGalleryNotice).catch((cause: unknown) =>
                                      console.error(cause),
                                    );
                                  else if (actionId === "save-local")
                                    saveLocally(item, setGalleryNotice).catch((cause: unknown) =>
                                      console.error(cause),
                                    );
                                  else if (actionId === "save-account")
                                    toggleSaveAccount(item, setGalleryNotice).catch(
                                      (cause: unknown) => console.error(cause),
                                    );
                                  else if (actionId === "copy-link")
                                    copyShareLink(item, setGalleryNotice).catch((cause: unknown) =>
                                      console.error(cause),
                                    );
                                }}
                              />
                            }
                          />
                        );
                      })}
                    </ul>
                    {moreFailure ? (
                      <InlineError
                        details={moreFailure.detail}
                        retry={{
                          onRetry: () => {
                            loadMore().catch((cause: unknown) => console.error(cause));
                          },
                          pending: galleryLoadingMore,
                        }}
                      >
                        {moreFailure.headline}
                      </InlineError>
                    ) : null}
                    {nextCursor && !moreFailure ? (
                      <div className={styles.loadMore}>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={galleryLoadingMore}
                          loadingLabel={t("Loading more…")}
                          onClick={() => {
                            loadMore().catch((cause: unknown) => console.error(cause));
                          }}
                        >
                          {t("Load more")}
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </>
          )}
        </Group>

        {signedIn && mineFailure && !publishedItems.length && !savedItems.length ? (
          // One read feeds both lists, so its failure is stated once.
          <Group title={t("Your account appearances")}>
            <div className={styles.stateWrap}>
              {mineLoading ? (
                <AppearanceCardsSkeleton label={t("Loading your shared appearances…")} />
              ) : (
                <SettingsFeedback
                  state="error"
                  details={mineFailure.detail}
                  retry={{ onRetry: () => setMineReloadKey((count) => count + 1) }}
                >
                  {mineFailure.headline}
                </SettingsFeedback>
              )}
            </div>
          </Group>
        ) : signedIn ? (
          <>
            <Group
              title={t("Shared by you")}
              feedback={
                mineFailure ? (
                  <InlineError
                    details={mineFailure.detail}
                    retry={{
                      onRetry: () => setMineReloadKey((count) => count + 1),
                      pending: mineLoading,
                    }}
                  >
                    {mineFailure.headline}
                  </InlineError>
                ) : (
                  renderNotice(mineNotice, () => setMineNotice(null))
                )
              }
            >
              <div className={styles.gridBody}>
                {mineLoading && publishedItems.length === 0 ? (
                  <AppearanceCardsSkeleton label={t("Loading your shared appearances…")} />
                ) : publishedItems.length === 0 ? (
                  <EmptyState
                    size="inline"
                    kind="empty"
                    description={t("You have not shared any appearances yet.")}
                    action={{
                      label: t("Share current look"),
                      onClick: () => openShareAppearance(),
                    }}
                  />
                ) : (
                  <ul className={styles.grid} aria-label={t("Shared by you")}>
                    {publishedItems.map((item) => {
                      const hidden = Boolean(item.hiddenByStaff);
                      const badge = hidden
                        ? { label: t("Hidden by staff"), tone: "danger" as BadgeTone }
                        : visibilityBadge(item.visibility);
                      const unavailable = hidden || item.visibility === "off";
                      const hiddenReasonText = t("Hidden by staff and not visible in Community.");
                      const menuItems: DropdownMenuItem[] = [
                        {
                          kind: "item",
                          id: "copy-link",
                          label: t("Copy link"),
                          icon: <Copy />,
                          disabled: unavailable,
                          disabledReason: hidden
                            ? hiddenReasonText
                            : t("Turn sharing on to copy a link."),
                        },
                        {
                          kind: "item",
                          id: "visibility",
                          label: t("Change visibility"),
                          icon: <Eye />,
                          disabled: hidden || mutatingId !== null,
                          disabledReason: hidden ? hiddenReasonText : busyReason,
                          submenu: [
                            {
                              kind: "item",
                              id: "vis:public",
                              label: t("Public in gallery"),
                              selectionRole: "radio",
                              checked: item.visibility === "public",
                            },
                            {
                              kind: "item",
                              id: "vis:link",
                              label: t("Private link only"),
                              selectionRole: "radio",
                              checked: item.visibility === "link",
                            },
                            {
                              kind: "item",
                              id: "vis:off",
                              label: t("Sharing off"),
                              selectionRole: "radio",
                              checked: item.visibility === "off",
                            },
                          ],
                        },
                        {
                          kind: "item",
                          id: "toggle-author",
                          label: t("Show my display name"),
                          selectionRole: "checkbox",
                          checked: item.showAuthor,
                          disabled: hidden || mutatingId !== null,
                          disabledReason: hidden ? hiddenReasonText : busyReason,
                        },
                        {
                          kind: "item",
                          id: "update-current",
                          label: t("Update from current look"),
                          icon: <RefreshCw />,
                          disabled: hidden || mutatingId !== null,
                          disabledReason: hidden ? hiddenReasonText : busyReason,
                        },
                        {
                          kind: "item",
                          id: "rotate-link",
                          label: t("Rotate link"),
                          icon: <RotateCcw />,
                          disabled: unavailable || mutatingId !== null,
                          disabledReason: hidden
                            ? hiddenReasonText
                            : unavailable
                              ? t("Turn sharing on to copy a link.")
                              : busyReason,
                        },
                        { kind: "sep" },
                        {
                          kind: "item",
                          id: "delete",
                          label: t("Delete"),
                          icon: <Trash2 />,
                          danger: true,
                          disabled: mutatingId !== null,
                          disabledReason: busyReason,
                        },
                      ];
                      return (
                        <AppearanceCard
                          key={item.id}
                          as="li"
                          preview={<SharedAppearancePreview item={item} />}
                          badge={
                            <Badge size="xs" tone={badge.tone}>
                              {badge.label}
                            </Badge>
                          }
                          title={item.name}
                          subtitle={formatSaves(item.saveCount)}
                          onSelect={() => {
                            if (!unavailable) openImportAppearance(item.code);
                          }}
                          disabled={unavailable}
                          disabledReason={
                            hidden
                              ? hiddenReasonText
                              : t("Sharing is turned off for this appearance.")
                          }
                          menu={
                            <CardMenuButton
                              items={menuItems}
                              disabled={mutatingId === item.id}
                              disabledReason={busyReason}
                              onPick={(actionId) => {
                                if (actionId === "copy-link") {
                                  copyShareLink(item, setMineNotice).catch((cause: unknown) =>
                                    console.error(cause),
                                  );
                                } else if (actionId.startsWith("vis:")) {
                                  const nextVisibility = actionId.slice(4) as AppearanceVisibility;
                                  if (nextVisibility === item.visibility) return;
                                  updatePublished(
                                    item,
                                    { visibility: nextVisibility },
                                    t("Updated visibility for “{p0}”.", { p0: item.name }),
                                  ).catch((cause: unknown) => console.error(cause));
                                } else if (actionId === "toggle-author") {
                                  updatePublished(
                                    item,
                                    { showAuthor: !item.showAuthor },
                                    t("Updated “{p0}”.", { p0: item.name }),
                                  ).catch((cause: unknown) => console.error(cause));
                                } else if (actionId === "update-current") {
                                  let freshPayload;
                                  try {
                                    // Keeps the published categories; the uploaded image stays.
                                    freshPayload = toSharedAppearancePayload(
                                      captureAppearanceSnapshot(),
                                      {
                                        categories: appearanceCategoriesOf(
                                          item.payload,
                                          Boolean(item.backgroundImage),
                                        ),
                                        media: item.backgroundImage
                                          ? "image"
                                          : (item.payload.background?.media ?? "omitted"),
                                      },
                                    );
                                  } catch (cause) {
                                    setMineNotice({
                                      tone: "danger",
                                      headline: t("Could not update “{p0}”.", { p0: item.name }),
                                      detail: errorText(cause),
                                    });
                                    return;
                                  }
                                  updatePublished(
                                    item,
                                    { payload: freshPayload },
                                    t("Updated “{p0}” with your current look.", { p0: item.name }),
                                  ).catch((cause: unknown) => console.error(cause));
                                } else if (actionId === "rotate-link") {
                                  updatePublished(
                                    item,
                                    { rotateCode: true },
                                    t(
                                      "Created a new share link for “{p0}”. Previous links stopped working.",
                                      {
                                        p0: item.name,
                                      },
                                    ),
                                  ).catch((cause: unknown) => console.error(cause));
                                } else if (actionId === "delete") {
                                  deletePublished(item);
                                }
                              }}
                            />
                          }
                        />
                      );
                    })}
                  </ul>
                )}
              </div>
            </Group>

            <Group
              title={t("Saved to your account")}
              feedback={renderNotice(savedNotice, () => setSavedNotice(null))}
            >
              <div className={styles.gridBody}>
                {mineLoading && savedItems.length === 0 ? (
                  <AppearanceCardsSkeleton label={t("Loading your saved appearances…")} />
                ) : savedItems.length === 0 ? (
                  <EmptyState
                    size="inline"
                    kind="empty"
                    description={t(
                      "Appearances you save in Bycoda or on account.bycoda.codes will appear here.",
                    )}
                  />
                ) : (
                  <ul className={styles.grid} aria-label={t("Saved to your account")}>
                    {savedItems.map((item) => {
                      const menuItems: DropdownMenuItem[] = [
                        {
                          kind: "item",
                          id: "apply",
                          label: t("Apply"),
                          icon: <Check />,
                        },
                        {
                          kind: "item",
                          id: "preview",
                          label: t("Preview"),
                          icon: <Eye />,
                        },
                        {
                          kind: "item",
                          id: "save-local",
                          label: t("Save to my themes"),
                          icon: <Download />,
                        },
                        {
                          kind: "item",
                          id: "copy-link",
                          label: t("Copy link"),
                          icon: <Link />,
                        },
                        { kind: "sep" },
                        {
                          kind: "item",
                          id: "remove",
                          label: t("Remove"),
                          icon: <Trash2 />,
                          danger: true,
                          disabled: mutatingId !== null,
                          disabledReason: busyReason,
                        },
                      ];
                      return (
                        <AppearanceCard
                          key={item.id}
                          as="li"
                          preview={<SharedAppearancePreview item={item} />}
                          title={item.name}
                          subtitle={cardSubtitle(item)}
                          onSelect={() => openImportAppearance(item.code)}
                          menu={
                            <CardMenuButton
                              items={menuItems}
                              disabled={mutatingId === item.id}
                              disabledReason={busyReason}
                              onPick={(actionId) => {
                                if (actionId === "apply")
                                  applyShared(item, setSavedNotice).catch((cause: unknown) =>
                                    console.error(cause),
                                  );
                                else if (actionId === "preview") openImportAppearance(item.code);
                                else if (actionId === "save-local")
                                  saveLocally(item, setSavedNotice).catch((cause: unknown) =>
                                    console.error(cause),
                                  );
                                else if (actionId === "copy-link")
                                  copyShareLink(item, setSavedNotice).catch((cause: unknown) =>
                                    console.error(cause),
                                  );
                                else if (actionId === "remove")
                                  toggleSaveAccount(item, setSavedNotice).catch((cause: unknown) =>
                                    console.error(cause),
                                  );
                              }}
                            />
                          }
                        />
                      );
                    })}
                  </ul>
                )}
              </div>
            </Group>
          </>
        ) : !unavailable ? (
          account.state.phase === "starting" ? (
            <Group title={t("Your account appearances")}>
              <div className={styles.stateWrap}>
                {/* The session is still being read; a sign-in offer would be a guess. */}
                <AppearanceCardsSkeleton label={t("Checking account…")} />
              </div>
            </Group>
          ) : account.authProvider === "supabase" &&
            (account.state.phase === "signed-out" || account.state.phase === "signing-in") ? (
            <AccountSignIn
              title={t("Your account appearances")}
              description={t(
                "Sign in with your Bycoda account to publish looks and sync saved appearances from account.bycoda.codes.",
              )}
              showOptionalInfo={false}
              showDetails={false}
              state={account.state}
              authProvider={account.authProvider}
              onSignIn={() => {
                account.signIn().catch((cause: unknown) => console.error(cause));
              }}
              onSignInWithProvider={account.signInWithProvider}
              onCancel={() => {
                account.cancelSignIn().catch((cause: unknown) => console.error(cause));
              }}
              onRequestEmailCode={account.requestEmailCode}
              onVerifyEmailCode={account.verifyEmailCode}
              onSignInWithPassword={account.signInWithPassword}
            />
          ) : (
            <Group
              title={t("Your account appearances")}
              feedback={
                account.state.phase === "signed-out" && account.state.notice ? (
                  <AccountSignInNotice
                    notice={account.state.notice}
                    message={account.state.message}
                    showDetails={false}
                  />
                ) : undefined
              }
            >
              <div className={styles.stateWrap}>
                <EmptyState
                  context="panel"
                  illustration={false}
                  title={t("Sign in to share and sync")}
                  description={t(
                    "Sign in with your Bycoda account to publish looks and sync saved appearances from account.bycoda.codes.",
                  )}
                  action={{
                    label: t("Sign in"),
                    pending: account.state.phase === "signing-in",
                    onClick: () => {
                      account.signIn().catch((cause: unknown) => console.error(cause));
                    },
                  }}
                  secondaryAction={
                    account.state.phase === "signing-in"
                      ? {
                          label: t("Cancel"),
                          onClick: () => {
                            account.cancelSignIn().catch((cause: unknown) => console.error(cause));
                          },
                        }
                      : undefined
                  }
                />
              </div>
            </Group>
          )
        ) : null}
      </div>
      {dialog}
    </AppearanceSection>
  );
}
