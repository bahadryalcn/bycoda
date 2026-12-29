import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { InlineError } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { Trash2 } from "../../../../shared/ui/icons";
import type { SocialClient } from "../../model/socialClient";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { ContentMedia } from "./contentDraft";
import { libraryInput } from "./contentLibrary";
import { MediaThumb } from "./MediaThumb";
import { kitErrorText, kitKey } from "./useContentKit";

export type MediaAttachmentsProps = {
  client: SocialClient;
  projectId?: string;
  media: ContentMedia[];
  /** Attachments that came from the library, so they are not offered to it again. */
  fromLibrary: readonly string[];
  uploading: boolean;
  /** Why the last file was not attached. */
  problem?: string;
  /** Why the files cannot be changed now. */
  locked?: string;
  /** Longest description the chosen accounts publish; undefined when none of them does. */
  altTextLimit?: number;
  altText: (item: ContentMedia) => string;
  onAltText: (localId: string, text: string) => void;
  onDocumentTitle: (localId: string, title: string) => void;
  onMove: (localId: string, step: -1 | 1) => void;
  onRemove: (item: ContentMedia) => void;
};

/** The attached files as small pictures; each opens its own menu. */
export function MediaAttachments(props: MediaAttachmentsProps) {
  const { client, projectId, media, fromLibrary, uploading, problem } = props;
  const queryClient = useQueryClient();
  const saving = useSocialPending();
  const [saved, setSaved] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const addToLibrary = (item: ContentMedia) =>
    void saving
      .run(item.localId, async () => {
        setError(undefined);
        await client.request("library.add", libraryInput(item, projectId));
        setSaved((ids) => [...ids, item.localId]);
        await queryClient.invalidateQueries({
          queryKey: kitKey(client, "library.list", projectId),
        });
      })
      .catch((caught: unknown) => setError(kitErrorText(caught)));
  if (!media.length && !uploading && !problem) return null;
  return (
    <div className="content-attachments-area">
      {problem ? <InlineError>{problem}</InlineError> : null}
      {media.length || uploading ? (
        <ul className="content-attachments" aria-label={t("Attachments")}>
          {media.map((item, index) => (
            <li key={item.localId}>
              <Attachment
                {...props}
                index={index}
                item={item}
                inLibrary={saved.includes(item.localId) || fromLibrary.includes(item.localId)}
                saving={saving.is(item.localId)}
                onSave={() => addToLibrary(item)}
              />
            </li>
          ))}
          {uploading ? (
            <li>
              <LoadingText delay={false}>{t("Uploading…")}</LoadingText>
            </li>
          ) : null}
        </ul>
      ) : null}
      {error ? (
        <InlineError details={error}>
          {t("The file could not be added to the library.")}
        </InlineError>
      ) : null}
    </div>
  );
}

function Attachment({
  client,
  item,
  index,
  media,
  onMove,
  inLibrary,
  saving,
  locked,
  altTextLimit,
  altText,
  onAltText,
  onDocumentTitle,
  onRemove,
  onSave,
}: MediaAttachmentsProps & {
  item: ContentMedia;
  index: number;
  inLibrary: boolean;
  saving: boolean;
  onSave: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const document = item.media.kind === "document";
  const describes = item.media.kind === "image" && altTextLimit !== undefined;
  const items: DropdownMenuItem[] = [
    {
      kind: "content",
      id: "name",
      node: (
        <Text size="caption" tone="muted" truncate>
          {item.name}
        </Text>
      ),
    },
    ...(document
      ? [
          {
            kind: "content" as const,
            id: "title",
            node: (
              <TextField
                label={t("Document title")}
                required
                maxLength={58}
                value={item.media.title ?? ""}
                onChange={(event) => onDocumentTitle(item.localId, event.target.value)}
              />
            ),
          },
          { kind: "sep" as const },
        ]
      : describes
        ? [
            {
              kind: "content" as const,
              id: "alt",
              node: (
                <TextareaField
                  label={t("Alt text")}
                  minRows={2}
                  maxRows={5}
                  autosize
                  maxLength={altTextLimit}
                  value={altText(item)}
                  onChange={(event) => onAltText(item.localId, event.target.value)}
                />
              ),
            },
            { kind: "sep" as const },
          ]
        : []),
    ...(index > 0 ? [{ kind: "item" as const, id: "left", label: t("Move left") }] : []),
    ...(index + 1 < media.length
      ? [{ kind: "item" as const, id: "right", label: t("Move right") }]
      : []),
    {
      kind: "item",
      id: "library",
      label: inLibrary ? t("In library") : t("Add to library"),
      disabled: inLibrary || saving,
    },
    {
      kind: "item",
      id: "remove",
      label: t("Remove"),
      icon: <Trash2 className="icon-sm" aria-hidden />,
    },
  ];
  return (
    <>
      <Button
        ref={trigger}
        variant="item"
        layout="media"
        size="sm"
        className="content-attachment"
        aria-label={item.name}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!!locked}
        disabledReason={locked}
        data-editor-field={document ? "document" : undefined}
        onClick={() => setOpen(!open)}
      >
        <MediaThumb client={client} media={item.media} />
      </Button>
      {open && !locked ? (
        <DropdownMenu
          anchor={trigger}
          label={item.name}
          align="start"
          size="lg"
          items={items}
          onPick={(id) => {
            if (id === "remove") onRemove(item);
            else if (id === "left" || id === "right") onMove(item.localId, id === "left" ? -1 : 1);
            else if (id === "library") onSave();
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
