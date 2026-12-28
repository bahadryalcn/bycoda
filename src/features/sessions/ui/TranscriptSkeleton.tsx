import { useT } from "../../../shared/i18n";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import styles from "./TranscriptSkeleton.module.css";

/** Line widths per turn: the prompt's bubble, then the reply's paragraphs. Ragged like real text. */
const TURNS = [
  { prompt: ["13rem"], reply: [["96%", "91%", "58%"]] },
  {
    prompt: ["21rem", "12rem"],
    reply: [
      ["93%", "97%", "88%", "41%"],
      ["95%", "67%"],
    ],
  },
  {
    prompt: ["16rem"],
    reply: [
      ["97%", "89%", "94%", "52%"],
      ["90%", "34%"],
    ],
  },
];

function TextLine({ width }: { width: string }) {
  return <SkeletonBar shape="pill" width={width} height="0.625rem" />;
}

/**
 * First load of a conversation, drawn in the transcript's own column, bubble and text rhythm so
 * the messages arrive where their placeholders were. Fills a flex column; older turns that do not
 * fit are clipped at the top and never make the pane scroll.
 */
export function TranscriptSkeleton() {
  const t = useT();
  return (
    // The column marker applies the reader's chosen chat width.
    <div data-chat-column className="mx-auto flex min-h-32 w-full flex-1 flex-col">
      <Skeleton
        label={t("Loading session…")}
        className="relative flex-1"
        placeholder={
          <div className={styles.turns} data-transcript-skeleton>
            {TURNS.map(({ prompt, reply }, turn) => (
              <div key={turn} className="flex shrink-0 flex-col gap-8 px-(--transcript-gutter)">
                <div
                  data-chat-message-surface="user"
                  className="flex max-w-4/5 flex-col items-start gap-3 self-end px-3.5 py-4"
                >
                  {prompt.map((width) => (
                    <TextLine key={width} width={width} />
                  ))}
                </div>
                <div className="flex flex-col gap-6">
                  <div className="flex items-center gap-2">
                    <SkeletonBar shape="square" height="1rem" />
                    <TextLine width="6rem" />
                  </div>
                  {reply.map((lines, paragraph) => (
                    <div key={paragraph} className="flex flex-col gap-4">
                      {lines.map((width) => (
                        <TextLine key={width} width={width} />
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        }
      />
    </div>
  );
}
