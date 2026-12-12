import { useState } from "react";
import { LiveText } from "../../../shared/ui/LiveText";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { useT } from "../../../shared/i18n";
import {
  FloatingButtonGroup,
  type FloatingButtonGroupAction,
} from "../../../shared/ui/FloatingButtonGroup";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import {
  BlockQuote,
  ChatCopied,
  ChatCopy,
  ChatRetry,
  Check,
  FilePlusCorner,
  MoreHorizontal,
} from "../../../shared/ui/icons";
import { copyMessage } from "../../../platform/tauri/clipboard";
import { playCue } from "../../settings/public/sounds";

/** How long a confirmed result stays on the action that produced it. */
export const MESSAGE_ACTION_CONFIRM_MS = 2000;

const SAVE_ROW = "save-note";

type Feedback = ReturnType<typeof useCopyFeedback>;

/** Secondary rows of one turn's More menu. The caller owns their state and handles their picks. */
export type TurnOutputMenu = {
  items: () => DropdownMenuItem[];
  onPick: (id: string) => void;
  /** Lets pickers inside the menu probe their providers only while it is open. */
  onOpenChange?: (open: boolean) => void;
};

/**
 * One finished turn's actions under its answer: Copy and Reply stay one click away, and the rest (Save as note and
 * the caller's rows) sit behind More. Copy, Reply and Save keep their own pending, success and failure state here;
 * success is announced only after the clipboard, composer or Notes write actually settled, a failure keeps its reason
 * next to the group, and a running action cannot start twice. The group stays a fixed icon tray, so no state changes
 * the width of the actions or of the row around them.
 */
export function TurnOutputActions({
  getText,
  onSave,
  onReply,
  menu,
  extraItems = [],
}: {
  getText?: () => string;
  onSave?: (text: string) => void | Promise<void>;
  /** Quotes the answer into this pane's draft. Returns false, or throws, when the draft cannot take it. */
  onReply?: () => boolean | void;
  menu?: TurnOutputMenu;
  /** Inline actions after the primary ones, for surfaces without a More menu. */
  extraItems?: FloatingButtonGroupAction[];
}) {
  const t = useT();
  // Every outcome belongs to the text it was raised for: new text clears it and ignores a late result.
  const copy = useCopyFeedback({ resetKeys: [getText], successMs: MESSAGE_ACTION_CONFIRM_MS });
  const save = useCopyFeedback({ resetKeys: [getText], successMs: MESSAGE_ACTION_CONFIRM_MS });
  const reply = useCopyFeedback({ resetKeys: [getText], successMs: MESSAGE_ACTION_CONFIRM_MS });
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreButton, setMoreButton] = useState<HTMLButtonElement | null>(null);

  const run = (feedback: Feedback, task: (text: string) => void | Promise<void>) => {
    if (!getText) return;
    feedback.copy(async () => {
      await task(getText());
      playCue("copy");
    });
  };
  const openMore = (open: boolean) => {
    setMoreOpen(open);
    menu?.onOpenChange?.(open);
  };

  const canSave = !!getText && !!onSave;
  const menuRows = (): DropdownMenuItem[] => {
    const rows = menu?.items() ?? [];
    if (!canSave) return rows;
    return [
      {
        kind: "item",
        id: SAVE_ROW,
        label: save.copied
          ? t("Saved to Notes")
          : save.failed
            ? t("Retry save")
            : t("Save as note"),
        icon: save.copied ? <Check /> : save.failed ? <ChatRetry /> : <FilePlusCorner />,
        disabled: save.pending,
      },
      ...(rows.length ? [{ kind: "sep" as const }, ...rows] : []),
    ];
  };
  const hasMore = canSave || !!menu;

  const items: FloatingButtonGroupAction[] = [
    ...(getText
      ? [
          {
            id: "copy",
            label: copy.copied ? t("Copied") : copy.failed ? t("Retry copy") : t("Copy response"),
            icon: copy.copied ? <ChatCopied /> : copy.failed ? <ChatRetry /> : <ChatCopy />,
            tone: copy.copied ? "success" : copy.failed ? "danger" : undefined,
            loading: copy.pending,
            onSelect: () => run(copy, (text) => copyMessage(text)),
          } satisfies FloatingButtonGroupAction,
        ]
      : []),
    ...(getText && onReply
      ? [
          {
            id: "reply",
            label: t("Reply to this answer"),
            icon: reply.failed ? <ChatRetry /> : <BlockQuote />,
            tone: reply.failed ? "danger" : undefined,
            loading: reply.pending,
            onSelect: () =>
              reply.copy(() => {
                if (onReply() === false) throw new Error("The draft refused the quote.");
              }),
          } satisfies FloatingButtonGroupAction,
        ]
      : []),
    ...extraItems,
    ...(hasMore
      ? [
          {
            id: "more",
            label: t("More actions"),
            icon: <MoreHorizontal />,
            tone: save.copied ? "success" : save.failed ? "danger" : undefined,
            loading: save.pending,
            render: (renderTrigger) => (
              <>
                {renderTrigger({
                  ref: setMoreButton,
                  "aria-haspopup": "menu",
                  "aria-expanded": moreOpen,
                  onSelect: () => openMore(!moreOpen),
                })}
                {moreOpen && moreButton ? (
                  <DropdownMenu
                    anchor={moreButton}
                    label={t("More actions")}
                    items={menuRows()}
                    side="top"
                    align="start"
                    size="sm"
                    onPick={(id) => {
                      openMore(false);
                      if (id === SAVE_ROW) run(save, (text) => onSave!(text));
                      else menu?.onPick(id);
                    }}
                    onClose={() => openMore(false)}
                  />
                ) : null}
              </>
            ),
          } satisfies FloatingButtonGroupAction,
        ]
      : []),
  ];
  if (items.length === 0) return null;

  const failures = [
    copy.failed ? t("Copy failed. {p0}", { p0: copy.error ?? "" }) : null,
    reply.failed ? t("Could not add this answer to your message.") : null,
    save.failed ? t("Could not save note. {p0}", { p0: save.error ?? "" }) : null,
  ].filter((message): message is string => message !== null);

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
      <FloatingButtonGroup
        label={t("Message actions")}
        // Bare icons like the user message actions: no tray surface, border or inset.
        variant="muted"
        padding="none"
        size="sm"
        iconOnly
        items={items}
      />
      {/* Result words are no longer drawn on the icon, so the spoken confirmation lives here. */}
      <LiveText
        className="sr-only"
        text={
          copy.copied
            ? t("Copied")
            : reply.copied
              ? t("Answer added to your message")
              : save.copied
                ? t("Saved to Notes")
                : ""
        }
      />
      {failures.map((message) => (
        <LiveText
          key={message}
          mode="assertive"
          size="caption"
          tone="danger"
          className="min-w-0 max-w-xs break-words"
          text={message}
        />
      ))}
    </div>
  );
}
