import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "../../../../shared/hooks/useStableCallback";
import { DesktopTalkerWork, type DesktopTalkerPorts } from "../../model/desktopTalkerWork";
import type { VoiceNotice, VoiceTelling } from "../../model/voiceTalkerReply";
import { ASK_ASSISTANT_TOOL } from "../../../../shared/model/voice-realtime/voiceRelay";
import type { WorkStage, WorkState } from "../../../../shared/model/voice-realtime/talkerWork";
import {
  recordPerformanceInterval,
  type PerformanceStage,
} from "../../../../shared/lib/performanceTrace";

const STAGES: Record<WorkStage, PerformanceStage> = {
  firstStep: "voice-first-step",
  step: "voice-step",
  work: "voice-work",
  tell: "voice-tell",
};
/** How long the companion shows that it heard words which were not for it. */
const LEFT_ALONE_MS = 5_000;

/** The local voice has no model that says a notice, so the window says it. */
export type LocalNoticeVoice = {
  /** A local voice is live and nobody speaks or waits for a reply. */
  quiet: boolean;
  say(notice: VoiceNotice, telling: VoiceTelling): void;
};

/**
 * The work this window's voice handed to the assistant, for as long as the window lives. The speech
 * engines ask it for tools and notices; the companion shows its state.
 */
export function useVoiceTalker(
  ports: Omit<DesktopTalkerPorts, "changed" | "leftAlone" | "timing"> & {
    leftAlone(): void;
    local: LocalNoticeVoice;
  },
) {
  const [work, setWork] = useState<WorkState>();
  const [leftAlone, setLeftAlone] = useState(0);
  /** Counts the moments at which something became ready to tell. */
  const [readyAt, setReadyAt] = useState(0);
  const port = useStableCallback(() => ports);
  const [talker] = useState(
    () =>
      new DesktopTalkerWork({
        turn: () => port().turn(),
        dialogue: (binding) => port().dialogue(binding),
        awaitsOwner: () => port().awaitsOwner(),
        lastReply: () => port().lastReply(),
        visible: (answers) => port().visible(answers),
        beforeTelling: () => port().beforeTelling(),
        window: {
          tools: () => port().window.tools(),
          run: (name, input, call) => port().window.run(name, input, call),
        },
        leftAlone: () => {
          setLeftAlone((count) => count + 1);
          port().leftAlone();
        },
        ready: () => {
          port().ready();
          setReadyAt((count) => count + 1);
        },
        changed: setWork,
        timing: (stage, milliseconds) =>
          recordPerformanceInterval(STAGES[stage], performance.now() - milliseconds, milliseconds),
      }),
  );
  /** The notice the local voice says now; its end is only known when it was heard. */
  const saying = useRef<VoiceTelling | undefined>(undefined);
  const taking = useRef(false);
  const tellLocally = useStableCallback(() => {
    if (!port().local.quiet || taking.current) return;
    // It is quiet again and the voice did not confirm the last one, so the owner missed it.
    const missed = saying.current;
    saying.current = undefined;
    missed?.unheard();
    if (!talker.notices.pending()) return;
    taking.current = true;
    void talker.notices
      .next()
      .then((notice) => {
        if (!notice) return;
        // The companion shows the step already; without a model it is not worth words.
        if (notice.kind === "step") return notice.telling.heard();
        if (!port().local.quiet) return notice.telling.unheard(false);
        const telling: VoiceTelling = {
          heard: () => {
            if (saying.current === telling) saying.current = undefined;
            notice.telling.heard();
          },
          unheard: (tried) => notice.telling.unheard(tried),
        };
        saying.current = telling;
        port().local.say(notice, telling);
      })
      .catch(() => {
        /* The conversation keeps the result as text. */
      })
      .finally(() => {
        taking.current = false;
      });
  });
  const { quiet } = ports.local;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tells finished work through the local speech engine once that engine is quiet and there is something to tell.
  useEffect(() => {
    if (quiet) tellLocally();
  }, [quiet, readyAt, tellLocally]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Ends the "heard, not answered" note with a timer.
  useEffect(() => {
    if (!leftAlone) return;
    const timer = setTimeout(() => setLeftAlone(0), LEFT_ALONE_MS);
    return () => clearTimeout(timer);
  }, [leftAlone]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- This window stops serving the Host's assistant when the companion unmounts.
  useEffect(() => () => talker.end(), [talker]);
  /** When the owner stopped speaking, until the voice makes its first sound. */
  const speechEnd = useRef<number | undefined>(undefined);
  return {
    talker,
    work,
    leftAlone: leftAlone > 0,
    clearLeftAlone: () => setLeftAlone(0),
    speechEnded(at = performance.now()) {
      speechEnd.current = at;
    },
    firstAudio(at = performance.now()) {
      const from = speechEnd.current;
      speechEnd.current = undefined;
      if (from !== undefined) recordPerformanceInterval("voice-first-audio", from, at - from);
    },
    call(name: string, args: Record<string, unknown>) {
      const from = speechEnd.current;
      if (name === ASK_ASSISTANT_TOOL.name && from !== undefined)
        recordPerformanceInterval("voice-ask", from, performance.now() - from);
      return talker.call(name, args);
    },
  };
}
