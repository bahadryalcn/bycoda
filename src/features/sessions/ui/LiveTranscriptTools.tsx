import type { ComponentProps } from "react";
import type { Block } from "../model/session";
import { usePaneSessionBlocks } from "../model/sessionsStore";
import { PromptOutline } from "./PromptOutline";
import { TranscriptFind } from "./TranscriptFind";

type Live = {
  sessionId: string;
  visible: boolean;
  /** Reads the live text from the session store instead of `blocks`. */
  follow: boolean;
  blocks: Block[];
};

/** Find in the chat. Its own component, so a pane that renders with each streamed frame can skip it. */
export function LiveTranscriptFind({
  follow,
  blocks,
  remoteHistory,
  ...find
}: Live &
  Omit<ComponentProps<typeof TranscriptFind>, "historyPage"> & {
    /** The Host holds earlier history; the first loaded block names the page. */
    remoteHistory: boolean;
  }) {
  const shown = usePaneSessionBlocks(find.sessionId, find.visible, follow) ?? blocks;
  return (
    <TranscriptFind
      {...find}
      blocks={shown}
      historyPage={remoteHistory ? `remote:${shown[0]?.id ?? ""}` : undefined}
    />
  );
}

/** The prompt outline, skipped like `LiveTranscriptFind`. */
export function LivePromptOutline({
  sessionId,
  follow,
  blocks,
  ...outline
}: Live & ComponentProps<typeof PromptOutline>) {
  const shown = usePaneSessionBlocks(sessionId, outline.visible, follow) ?? blocks;
  return <PromptOutline {...outline} blocks={shown} />;
}
