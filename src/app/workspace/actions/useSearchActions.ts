import {
  useCallback,
  useState,
  useTransition,
  startTransition,
  type Dispatch,
  type SetStateAction,
} from "react";
import { usePendingDialogDismiss } from "../../../shared/hooks/usePendingDialogDismiss";
import type { SearchRequest } from "../../../features/search/model/appSearch";

export interface SearchActionDeps {
  activeTabId: string | null | undefined;
  onCloseTab: (tabId: string) => unknown;
  setFilePickerOpen: Dispatch<SetStateAction<boolean>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setInboxViewOpen: Dispatch<SetStateAction<boolean>>;
  setNotesViewOpen: Dispatch<SetStateAction<boolean>>;
  setAutomationsViewOpen: Dispatch<SetStateAction<boolean>>;
  setServersViewOpen?: Dispatch<SetStateAction<boolean>>;
  setSearchViewOpen: Dispatch<SetStateAction<boolean>>;
  setSearchViewFocusToken: Dispatch<SetStateAction<number>>;
}

/** Search surface open/close and closing the focused tab. */
export function useSearchActions(deps: SearchActionDeps): {
  onCloseCurrentTab: () => unknown;
  onOpenSearch: () => void;
  onSearchConversations: (query?: string) => void;
  searchRequest: SearchRequest | undefined;
  onLeaveSearch: () => void;
  searchDialogOpen: boolean;
  searchPending: boolean;
  onExpandSearch: () => void;
} {
  const [searchDialogOpen, setSearchDialogOpen] = useState(false);
  const [searchPending, startSearch] = useTransition();
  usePendingDialogDismiss(searchPending, () => setSearchDialogOpen(false));
  const [searchRequest, setSearchRequest] = useState<SearchRequest>();
  const {
    activeTabId,
    onCloseTab,
    setFilePickerOpen,
    setSettingsOpen,
    setInboxViewOpen,
    setNotesViewOpen,
    setAutomationsViewOpen,
    setServersViewOpen,
    setSearchViewOpen,
    setSearchViewFocusToken,
  } = deps;

  const onCloseCurrentTab = useCallback(
    () => (activeTabId ? onCloseTab(activeTabId) : undefined),
    [activeTabId, onCloseTab],
  );

  const onOpenSearch = useCallback(() => {
    startSearch(() => {
      setSearchRequest(undefined);
      setFilePickerOpen(false);
      setSearchViewOpen(false);
      setSearchDialogOpen(true);
      setSearchViewFocusToken((token) => token + 1);
    });
  }, [setSearchViewOpen, setSearchViewFocusToken, setFilePickerOpen]);

  const onSearchConversations = useCallback(
    (query?: string) => {
      startSearch(() => {
        setSearchRequest({ scope: "conversations", conversationScope: "project", query });
        setFilePickerOpen(false);
        setSearchViewOpen(false);
        setSearchDialogOpen(true);
        setSearchViewFocusToken((token) => token + 1);
      });
    },
    [setSearchViewOpen, setSearchViewFocusToken, setFilePickerOpen],
  );

  const onExpandSearch = useCallback(() => {
    startTransition(() => {
      setSearchDialogOpen(false);
      setSettingsOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setServersViewOpen?.(false);
      setSearchViewOpen(true);
      setSearchViewFocusToken((token) => token + 1);
    });
  }, [
    setServersViewOpen,
    setSearchViewOpen,
    setInboxViewOpen,
    setNotesViewOpen,
    setSearchViewFocusToken,
    setSettingsOpen,
    setAutomationsViewOpen,
  ]);

  const onLeaveSearch = useCallback(() => {
    setSearchDialogOpen(false);
    setSearchViewOpen(false);
  }, [setSearchViewOpen]);

  return {
    onCloseCurrentTab,
    onOpenSearch,
    onSearchConversations,
    searchRequest,
    onLeaveSearch,
    searchDialogOpen,
    searchPending,
    onExpandSearch,
  };
}
