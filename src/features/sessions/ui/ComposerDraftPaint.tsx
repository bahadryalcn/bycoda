import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type RefObject,
} from "react";
import { ComposerHighlight } from "./ComposerHighlight";
import { ComposerInlineEditor } from "./ComposerInlineEditor";
import { WorkItemMentionCwd } from "./WorkItemMentionChip";
import { leadingModeCommand, MODE_COMMAND_INDENT } from "./modeCommands";
import type { DraftTextStore } from "./composerDraftText";

type EditorProps = ComponentProps<typeof ComposerInlineEditor>;

type Props = Omit<EditorProps, "text" | "references"> & {
  draftText: DraftTextStore;
  references: Omit<EditorProps["references"], "modeEnd">;
  /** False for a draft with nothing to style: the textarea paints it alone. */
  painted: boolean;
  shell: boolean;
  cwd: ComponentProps<typeof WorkItemMentionCwd>["value"];
  highlightRef: RefObject<HTMLDivElement | null>;
  syncHighlightScroll: (field: HTMLTextAreaElement) => void;
  publishDraft: (text: string) => void;
};

/**
 * The only part of the composer that reads the whole draft: the highlight layer, the inline
 * editor and the draft save. A keystroke re-renders this and leaves the toolbars alone.
 */
export function ComposerDraftPaint({
  draftText,
  references,
  painted,
  shell,
  cwd,
  highlightRef,
  syncHighlightScroll,
  publishDraft,
  ...editor
}: Props) {
  const draft = useSyncExternalStore(draftText.subscribe, draftText.get, draftText.get);
  const mode = leadingModeCommand(draft, references.names, { shell: true });
  const field = editor.field;

  const published = useRef(draft);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Saves each later draft to its owner; the composer saves the mounted one.
  useEffect(() => {
    if (published.current === draft) return;
    published.current = draft;
    publishDraft(draft);
  }, [draft, publishDraft]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the overlay's scroll offset equal to the textarea's after the painted text commits.
  useLayoutEffect(() => {
    // The textarea can scroll itself to keep the caret visible before React
    // commits the updated highlight text. Sync again after that commit, when
    // the overlay has enough scrollable content to accept the same offset.
    if (field.current) syncHighlightScroll(field.current);
    const frame = requestAnimationFrame(() => {
      if (field.current) syncHighlightScroll(field.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [draft, painted, field, syncHighlightScroll]);

  return (
    <>
      {painted ? (
        <div
          ref={highlightRef}
          aria-hidden
          style={
            {
              "--composer-highlight-indent": mode ? MODE_COMMAND_INDENT : undefined,
            } as CSSProperties
          }
          className={`composer-highlight pointer-events-none absolute inset-0 max-h-(--composer-draft-max-height) overflow-hidden whitespace-pre-wrap wrap-break-word px-3 ${
            shell ? "py-4" : "py-3"
          }`}
        >
          <WorkItemMentionCwd value={cwd}>
            <ComposerHighlight
              text={draft}
              mode={mode}
              names={references.names}
              skillParts={references.skillParts}
              skillGroups={references.skillGroups}
              skillDetails={references.skillDetails}
              mentions={references.mentions}
              mcpTags={references.mcpTags}
              attachments={references.attachments}
              citations={references.citations}
              citationSources={references.citationSources}
              field={field}
              onOpenFile={references.onOpenFile}
              mailLabel={references.mailLabel}
              allowMailTitles={references.allowMailTitles}
            />
          </WorkItemMentionCwd>
        </div>
      ) : null}
      <ComposerInlineEditor
        {...editor}
        text={draft}
        references={{ ...references, modeEnd: mode?.end ?? 0 }}
      />
    </>
  );
}
