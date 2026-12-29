import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** The end of the Posts tab row, for the tab on screen. Null outside Posts, for example in a test. */
export const PostsActionsSlot = createContext<HTMLElement | null>(null);

/**
 * Puts a Posts tab's controls and its one primary action at the end of the tab row, so the tab
 * needs no toolbar of its own. Outside Posts the controls stay where they are written.
 */
export function PostsActions({ children }: { children: ReactNode }) {
  const slot = useContext(PostsActionsSlot);
  // ui-drift-ignore: portal-outside-shared -- Not a floating surface: it fills a slot in the tab row of the same screen.
  return slot ? createPortal(children, slot) : <>{children}</>;
}
