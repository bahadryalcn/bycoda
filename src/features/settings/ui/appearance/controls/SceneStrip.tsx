import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { useColorScheme } from "../../../../../shared/hooks/useColorScheme";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { RadioGroup } from "../../../../../shared/ui/RadioGroup";
import { SearchInput } from "../../../../../shared/ui/SearchInput";
import { useBackgroundPlaybackEnabled } from "../../../model/decorativeMotion";
import {
  LIVE_BACKGROUNDS,
  liveBackgroundLabel,
  useLiveBackgroundColor,
  type LiveBackground,
} from "../../../model/liveBackground";
import { LiveBackgroundCanvas } from "../../LiveBackgroundCanvas";
import { readCachedSceneThumbnail, renderSceneThumbnail } from "./sceneThumbnails";
import styles from "./SceneStrip.module.css";

const PREVIEW_MS = 4000;
const LIVE_SCENES = LIVE_BACKGROUNDS.filter(
  (scene): scene is Exclude<LiveBackground, "none"> => scene !== "none",
);

/**
 * Radio selection with a short, optional preview on pointer or keyboard focus. Only the selected
 * and the previewed tile mount a canvas, so the strip never holds one WebGL context per scene.
 */
export function SceneStrip({
  value,
  onChange,
  label,
}: {
  value: LiveBackground;
  onChange: (value: LiveBackground) => void;
  label: string;
}) {
  useLocale();
  const colorScheme = useColorScheme();
  const color = useLiveBackgroundColor();
  const motionEnabled = useBackgroundPlaybackEnabled();
  const groupRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [playing, setPlaying] = useState<LiveBackground | null>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const [thumbnails, setThumbnails] = useState<Partial<Record<LiveBackground, string>>>({});
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const scenes = needle
    ? LIVE_SCENES.filter((scene) => liveBackgroundLabel(scene).toLocaleLowerCase().includes(needle))
    : LIVE_SCENES;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Renders cached still thumbnails offscreen one scene per frame once visible.
  useEffect(() => {
    if (!visible) return;
    const host = groupRef.current;
    if (!host) return;
    const cached: Partial<Record<LiveBackground, string>> = {};
    const pending: Array<Exclude<LiveBackground, "none">> = [];
    for (const scene of LIVE_SCENES) {
      const hit = readCachedSceneThumbnail(scene, host, color);
      if (hit) cached[scene] = hit;
      else pending.push(scene);
    }
    if (Object.keys(cached).length > 0) {
      setThumbnails((current) => ({ ...current, ...cached }));
    }
    if (pending.length === 0) return;

    let cancelled = false;
    let frame = 0;
    let index = 0;
    const step = () => {
      if (cancelled || index >= pending.length) return;
      const scene = pending[index++]!;
      const url = renderSceneThumbnail(scene, host, color);
      if (url && !cancelled) {
        setThumbnails((current) => ({ ...current, [scene]: url }));
      }
      if (!cancelled && index < pending.length) {
        frame = requestAnimationFrame(step);
      }
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [visible, colorScheme, color]);

  useEffect(() => {
    const element = groupRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setVisible(true);
        observer.disconnect();
      },
      { rootMargin: "160px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (motionEnabled) return;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, [motionEnabled]);
  // Motion turned off while a preview plays: drop it so it does not return when motion does.
  if (!motionEnabled && playing !== null) setPlaying(null);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const preview = (scene: LiveBackground) => {
    if (timer.current !== null) clearTimeout(timer.current);
    if (!motionEnabled || scene === "none") {
      setPlaying(null);
      return;
    }
    setPlaying(scene);
    timer.current = setTimeout(() => {
      setPlaying(null);
      timer.current = null;
    }, PREVIEW_MS);
  };

  return (
    <div ref={groupRef} className={styles.wrap}>
      <SearchInput
        standalone
        aria-label={t("Search scenes")}
        placeholder={t("Search scenes")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {scenes.length === 0 ? (
        <EmptyState
          size="inline"
          kind="filtered"
          description={t("No scenes match your search.")}
          onReset={() => setQuery("")}
        />
      ) : null}
      <RadioGroup
        variant="tiles"
        label={label}
        value={value}
        onValueChange={(scene) => onChange(scene as LiveBackground)}
        onOptionIntent={(scene) => preview(scene as LiveBackground)}
        className={styles.grid}
        tileClassName={styles.tile}
        tile={{ motion: "none", tooltipWhen: "overflow" }}
        options={scenes.map((scene) => {
          const name = liveBackgroundLabel(scene);
          return {
            value: scene,
            ariaLabel: name,
            tooltip: name,
            content: (
              <>
                <span className={styles.thumb}>
                  {thumbnails[scene] ? (
                    <img
                      src={thumbnails[scene]}
                      alt=""
                      className="absolute inset-0 size-full object-cover"
                    />
                  ) : null}
                  {visible && (scene === value || playing === scene) ? (
                    <LiveBackgroundCanvas
                      effect={scene}
                      intensity={1}
                      still={!motionEnabled || playing !== scene}
                      demoSpeech
                      className="absolute inset-0"
                    />
                  ) : null}
                </span>
                <span className="w-full line-clamp-2 whitespace-normal px-0.5 text-ui-caption leading-4">
                  {name}
                </span>
              </>
            ),
          };
        })}
      />
    </div>
  );
}
