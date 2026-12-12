import { useEffect, useRef, useState } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Check, Copy, Mic, Square, X } from "../../../shared/ui/icons";
import { Spinner } from "../../../shared/ui/Spinner";
import { Text } from "../../../shared/ui/Text";
import type { IslandAction, IslandView } from "../model/dictationIsland";
import { motionAttributes } from "../../../shared/ui/Motion";
import { Surface } from "../../../shared/ui/Surface";
import styles from "./DictationButton.module.css";

export function DictationIsland({
  view,
  action,
  subscribeLevel,
}: {
  view: IslandView;
  action: (action: IslandAction) => void;
  subscribeLevel?: (listener: (level: number) => void) => () => void;
}) {
  const t = useT();
  const format = useFormat();
  const wave = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const listening = view.state === "listening";
  const busy = view.state === "starting" || view.state === "finishing";
  const running = busy || listening;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Synchronize elapsed time with the indicator clock while the workspace is minimized.
  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [listening]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe the meter to native microphone level events while listening.
  useEffect(() => {
    if (listening)
      return subscribeLevel?.((level) => {
        wave.current?.style.setProperty(
          "--dictation-level",
          String(Math.max(0, Math.min(1, level))),
        );
      });
  }, [listening, subscribeLevel]);
  const detail =
    view.detail ??
    (listening
      ? t("Listening")
      : view.state === "starting"
        ? t("Getting ready…")
        : view.state === "finishing"
          ? t("Finishing…")
          : "");
  return (
    <Surface
      variant="floating"
      frame="card"
      radius="pill"
      elevation="floating"
      padding="none"
      {...motionAttributes(
        { enter: "scale", duration: "standard" },
        "mx-auto my-1 flex h-14 w-full max-w-80 items-center gap-1 ps-3 pe-2",
      )}
      data-dictation-island={view.state}
    >
      <Text as="div" tone="accent" className="me-1 grid w-8 place-items-center" aria-hidden="true">
        {listening ? (
          <div ref={wave} className={styles.wave}>
            {[0, 1, 2, 3, 4].map((index) => (
              <i key={index} {...motionAttributes({ duration: "instant" })} />
            ))}
          </div>
        ) : busy ? (
          <Spinner size="sm" />
        ) : view.state === "done" ? (
          <Check tone="success" className="icon-md" />
        ) : (
          <Mic className="icon-md" />
        )}
      </Text>
      <div className="flex min-w-0 flex-1 flex-col">
        <Text as="div" tone="primary" size="secondary" weight="medium" truncate>
          {view.title}
        </Text>
        {detail && (
          <div className="flex min-w-0 items-center gap-2">
            <Text tone={view.state === "error" ? "danger" : "secondary"} truncate>
              {detail}
            </Text>
            {listening && (
              <Text className="shrink-0 tabular-nums">
                {format.formatMediaDuration(Math.max(0.01, (now - view.started) / 1000))}
              </Text>
            )}
          </div>
        )}
      </div>
      {view.canCopy && (
        <Button variant="ghost" size="xs" onClick={() => action("copy")}>
          <Copy className="icon-xs" />
          {t("Copy")}
        </Button>
      )}
      {running && view.state !== "finishing" && (
        <Button
          iconOnly
          variant="ghost"
          shape="pill"
          tone="danger"
          label={t("Stop dictation")}
          onClick={() => action("stop")}
        >
          <Square className="icon-sm" fill="currentColor" />
        </Button>
      )}
      {(!running || view.canCancel) && (
        <Button
          iconOnly
          variant="ghost"
          shape="pill"
          label={running ? t("Cancel") : t("Dismiss")}
          onClick={() => action(running ? "cancel" : "dismiss")}
        >
          <X className="icon-sm" />
        </Button>
      )}
    </Surface>
  );
}
