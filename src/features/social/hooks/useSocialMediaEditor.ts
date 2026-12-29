import { useEffect, useMemo } from "react";
import type { SocialClient } from "../model/socialClient";
import { SocialMediaEditor } from "../model/socialMediaEditor";

export function useSocialMediaEditor(client: SocialClient): SocialMediaEditor {
  const editor = useMemo(() => new SocialMediaEditor(client), [client]);
  useEffect(() => {
    editor.open();
    return () => editor.close(false);
  }, [editor]);
  return editor;
}
