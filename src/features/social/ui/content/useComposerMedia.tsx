import { useRef, useState, type DragEvent, type ReactNode, type SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { moveItem } from "../../../../shared/lib/reorder";
import { actionDragAttributes } from "../../../../shared/ui/ActionHost";
import type { PopoverAnchor } from "../../../../shared/ui/Popover";
import type { DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { SocialMediaEditor } from "../../model/socialMediaEditor";
import {
  altTextAccounts,
  altTextOf,
  setAltText,
  type ContentDraft,
  type ContentMedia,
} from "./contentDraft";
import {
  acceptsMediaUrl,
  mediaAccept,
  mediaLimit,
  mediaRules,
  pickProblem,
  uploadMedia,
} from "./contentMedia";
import { MediaAttachments } from "./MediaAttachments";
import { MediaLibraryDialog } from "./MediaLibraryDialog";
import { MediaUrlPopover } from "./MediaUrlPopover";

export type ComposerMediaInput = {
  client: SocialClient;
  editor: SocialMediaEditor;
  projectId?: string;
  snapshot?: SocialSnapshot;
  /** The chosen accounts; what they accept decides what can be attached. */
  accounts: SocialAccount[];
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  /** Why the post cannot be changed. */
  locked?: string;
  /** The button whose menu holds the commands; the web address form opens beside it. */
  anchor: PopoverAnchor;
  onBusyChange?: (busy: boolean) => void;
};

export type ComposerMedia = {
  menu: DropdownMenuItem[];
  /** Runs a picked menu command. */
  pick: (id: string) => void;
  drop: {
    className: string;
    "data-action-drop-target": string | undefined;
    onDragOver: (event: DragEvent) => void;
    onDragLeave: (event: DragEvent) => void;
    onDrop: (event: DragEvent) => void;
  };
  attachments: ReactNode;
  /** Dialogs and the hidden file picker; render them once, outside the composer frame. */
  layer: ReactNode;
};

/** Everything the composer needs to attach files: menu commands, dropping, thumbnails, dialogs. */
export function useComposerMedia({
  client,
  editor,
  projectId,
  snapshot,
  accounts,
  draft,
  onDraft,
  locked,
  anchor,
  onBusyChange,
}: ComposerMediaInput): ComposerMedia {
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<"library" | "url">();
  const [fromLibrary, setFromLibrary] = useState<string[]>([]);
  const { media } = draft;
  const rules = mediaRules(accounts, draft, snapshot);
  const waiting = uploading ? t("Wait for the current action to finish.") : undefined;
  const closed = locked ?? rules.blocked ?? waiting ?? mediaLimit(media, rules);
  const noUpload =
    closed ??
    (rules.publicMedia === "public-only"
      ? t("These accounts need a public HTTPS media address, not an uploaded file.")
      : undefined);
  const noUrl =
    closed ??
    (acceptsMediaUrl(rules)
      ? undefined
      : t("These accounts need an uploaded file, not a web address."));
  // Uploads may finish after this editor unmounts; they join the draft as it is by then.
  const append = (added: ContentMedia[]) =>
    onDraft((current) => ({ ...current, media: [...current.media, ...added] }));
  const attach = async (files: File[]) => {
    const problem = noUpload ?? pickProblem(files, media, rules);
    setError(problem);
    if (problem) return;
    setUploading(true);
    onBusyChange?.(true);
    try {
      append(await uploadMedia(client, editor, files, rules.youtubeAccountId));
    } catch (caught) {
      setError(
        caught instanceof Error
          ? presentRemoteError(caught, { explicit: true })
          : t("The file could not be attached."),
      );
    } finally {
      setUploading(false);
      onBusyChange?.(false);
    }
  };
  const start = (files: File[]) =>
    void attach(files).catch(() => setError(t("The file could not be attached.")));
  const described = altTextAccounts(draft, accounts);
  return {
    menu: [
      {
        kind: "item",
        id: "files",
        label: t("From this computer…"),
        disabled: !!noUpload,
        disabledReason: noUpload,
      },
      {
        kind: "item",
        id: "library",
        label: t("From the library…"),
        disabled: !!closed,
        disabledReason: closed,
      },
      {
        kind: "item",
        id: "url",
        label: t("From a web address…"),
        disabled: !!noUrl,
        disabledReason: noUrl,
      },
    ],
    pick: (id) => {
      if (id === "files") picker.current?.click();
      if (id === "library" || id === "url") setOpen(id);
    },
    drop: {
      className: actionDragAttributes({}).className,
      "data-action-drop-target": dragging ? "" : undefined,
      onDragOver: (event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        if (!closed) setDragging(true);
      },
      onDragLeave: (event) => {
        // Moving over the text or a thumbnail inside the frame is not leaving it.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop: (event) => {
        const files = Array.from(event.dataTransfer.files);
        setDragging(false);
        if (!files.length) return;
        event.preventDefault();
        start(files);
      },
    },
    attachments: (
      <MediaAttachments
        problem={error}
        client={client}
        projectId={projectId}
        media={media}
        fromLibrary={fromLibrary}
        uploading={uploading}
        locked={locked ?? waiting}
        altTextLimit={
          described.length
            ? described.some((account) => account.platform === "pinterest")
              ? 500
              : 1000
            : undefined
        }
        altText={(item) => altTextOf(draft, accounts, item)}
        onAltText={(localId, text) => onDraft((current) => setAltText(current, localId, text))}
        onDocumentTitle={(localId, title) =>
          onDraft((current) => ({
            ...current,
            media: current.media.map((item) =>
              item.localId === localId ? { ...item, media: { ...item.media, title } } : item,
            ),
          }))
        }
        onMove={(localId, step) =>
          onDraft((current) => {
            const from = current.media.findIndex((item) => item.localId === localId);
            const media = moveItem(current.media, from, from + step);
            return media === current.media ? current : { ...current, media };
          })
        }
        onRemove={(item) => {
          onDraft((current) => ({
            ...current,
            media: current.media.filter((other) => other.localId !== item.localId),
          }));
          if (item.mediaId) void editor.releaseCurrent(item.mediaId).catch(() => {});
        }}
      />
    ),
    layer: (
      <>
        {/* ui-drift-ignore: raw-native-control -- File picker behind a menu command of the composer. */}
        <input
          hidden
          type="file"
          multiple
          ref={picker}
          aria-label={t("From this computer…")}
          accept={mediaAccept(rules)}
          disabled={!!noUpload}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // Clear the native value so the same file can be picked again.
            event.target.value = "";
            if (files.length) start(files);
          }}
        />
        {open === "library" && !locked ? (
          <MediaLibraryDialog
            client={client}
            editor={editor}
            projectId={projectId}
            rules={{ media, ...rules }}
            onPick={(item) => {
              append([item]);
              setFromLibrary((ids) => [...ids, item.localId]);
            }}
            onClose={() => setOpen(undefined)}
          />
        ) : null}
        {open === "url" && !locked ? (
          <MediaUrlPopover
            anchor={anchor}
            media={media}
            rules={rules}
            onAdd={(item) => {
              setError(undefined);
              append([item]);
            }}
            onClose={() => setOpen(undefined)}
          />
        ) : null}
      </>
    ),
  };
}
