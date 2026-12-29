import { useCallback, useState, type ReactNode } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { Modal, ModalActions } from "../../../../../shared/ui/Modal";
import { Text } from "../../../../../shared/ui/Text";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { youtubeFiles } from "../../../model/publishPayload";
import type { SocialClient } from "../../../model/socialClient";
import type { YouTubeDraft } from "./youtubeForms";
import { ReviewAttachment } from "../../content/ReviewAttachment";
import { asYoutubeRecord, YouTubeFacts } from "./YouTubeResult";

export type ApprovalInput = {
  id: string;
  accountId: string;
  action: string;
  input: Record<string, unknown>;
};
type Props = {
  client: SocialClient;
  operation: ApprovalInput;
  accountName: string;
  busy: boolean;
  onCancel: () => void;
  onApprove: () => void;
  error?: ReactNode;
  local?: YouTubeDraft;
  confirmLabel?: string;
};

function fileLabel(field: string, index: number) {
  switch (field) {
    case "bannerUploadId":
      return t("Banner");
    case "avatarUploadId":
      return t("Avatar");
    case "uploadId":
      return t("Thumbnail");
    case "videoUploadId":
      return t("Video");
    default:
      return t("Image {p0}", { p0: index + 1 });
  }
}
function LocalImage({
  file,
  label,
  inspect,
}: {
  file?: File;
  label: string;
  inspect: (ok: boolean) => void;
}) {
  const [failed, setFailed] = useState(false);
  const bind = useCallback(
    (image: HTMLImageElement | null) => {
      if (!file || !image) return;
      const src = URL.createObjectURL(file);
      image.src = src;
      return () => URL.revokeObjectURL(src);
    },
    [file],
  );
  return !file || failed ? (
    <InlineError>{t("Cancel and choose another file.")}</InlineError>
  ) : (
    <div className="flex flex-col gap-1">
      <Text size="secondary">
        {label} · {file.name}
      </Text>
      <img
        ref={bind}
        className="max-h-52 max-w-full object-contain"
        alt={label}
        onLoad={() => inspect(true)}
        onError={() => {
          setFailed(true);
          inspect(false);
        }}
      />
    </div>
  );
}

export function YouTubeApproval({
  operation,
  client,
  accountName,
  busy,
  onCancel,
  onApprove,
  error,
  local,
  confirmLabel,
}: Props) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const { accountId, id, action, input } = operation;
  const uploads = youtubeFiles(input);
  const fields = new Set(uploads.map((file) => file.field));
  const facts = { ...input };
  const patch = asYoutubeRecord(input.patch);
  if (patch)
    facts.patch = Object.fromEntries(Object.entries(patch).filter(([field]) => !fields.has(field)));
  if (patch && !Object.keys(asYoutubeRecord(facts.patch) ?? {}).length) delete facts.patch;
  for (const field of fields) delete facts[field];
  const files = uploads.map(({ field, item }, index) => {
    const key = JSON.stringify([id, accountId, action, field, index, item.uploadId]);
    const inspect = (ok: boolean) =>
      setChecked((old) => {
        if (old.has(key) === ok) return old;
        const next = new Set(old);
        if (ok) next.add(key);
        else next.delete(key);
        return next;
      });
    const label = fileLabel(field, index);
    const selected = local?.[field];
    return {
      key,
      body: local ? (
        <LocalImage
          key={key}
          file={
            Array.isArray(selected) ? selected[field === "imageUploadIds" ? index : 0] : undefined
          }
          label={label}
          inspect={inspect}
        />
      ) : (
        <ReviewAttachment
          key={key}
          scope={{ accountId, youtubeOperationId: id }}
          item={{ ...item, title: label }}
          index={index}
          inspect={inspect}
          client={client}
        />
      ),
    };
  });
  const blocked = files.some(({ key }) => !checked.has(key));
  const deletes = action.endsWith(".delete");
  return (
    <Modal
      title={accountName}
      onClose={onCancel}
      closeDisabled={busy}
      footer={
        <ModalActions>
          <Button
            variant="ghost"
            onClick={onCancel}
            disabled={busy}
            disabledReason={busy ? t("Working…") : undefined}
          >
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            tone={deletes ? "danger" : undefined}
            loading={busy}
            disabled={blocked}
            disabledReason={blocked ? t("Check each attachment before approving.") : undefined}
            onClick={() => {
              if (!blocked && !busy) onApprove();
            }}
          >
            {confirmLabel ??
              (deletes ? t("Approve deletion on YouTube") : t("Approve YouTube operation"))}
          </Button>
        </ModalActions>
      }
    >
      <div className="flex min-w-0 flex-col gap-3 whitespace-pre-wrap wrap-anywhere">
        <YouTubeFacts data={{ action, ...facts }} />
        {files.map((file) => file.body)}
        {blocked ? (
          <Text size="secondary">
            {t("Check each file before approving. If a file cannot open, cancel this review.")}
          </Text>
        ) : null}
        {deletes ? <Text>{t("This action cannot be undone.")}</Text> : null}
        {error}
      </div>
    </Modal>
  );
}
