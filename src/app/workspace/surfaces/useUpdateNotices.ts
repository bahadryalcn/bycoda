import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

export interface UpdateNotices {
  whatsNewVersion: string | null;
  setWhatsNewVersion: Dispatch<SetStateAction<string | null>>;
  whatsNewVersionRef: MutableRefObject<string | null>;
  onOpenWhatsNew: (version: string) => void;
}

// What's-new dialog version state.
export function useUpdateNotices(): UpdateNotices {
  const [whatsNewVersion, setWhatsNewVersion] = useState<string | null>(null);
  const whatsNewVersionRef = useRef(whatsNewVersion);
  whatsNewVersionRef.current = whatsNewVersion;

  const onOpenWhatsNew = useCallback((version: string) => {
    setWhatsNewVersion(version.trim());
  }, []);

  return {
    whatsNewVersion,
    setWhatsNewVersion,
    whatsNewVersionRef,
    onOpenWhatsNew,
  };
}
