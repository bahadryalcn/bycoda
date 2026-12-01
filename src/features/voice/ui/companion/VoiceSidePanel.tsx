import { motionAttributes } from "../../../../shared/ui/Motion";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { placeVoiceSidePanel, type VoiceSidePlacement } from "../../model/voiceSidePanel";
import styles from "./VoiceCompanionParts.module.css";

/**
 * Open question, job review or details beside the expanded companion, so the call stays in view.
 * It follows the companion as it moves or resizes and opens on the side with room (above it when
 * neither side fits, inside it in a small window). A question or review scrolls to its actions.
 */
export function VoiceSidePanel({
  panel,
  label,
  openKey,
  children,
}: {
  panel: RefObject<HTMLElement | null>;
  /** Names the panel's content (a question, the job review or the details), for its landmark. */
  label: string;
  /**
   * Changes when a different question or review opens; scrolls the new one to its actions.
   * Without it the panel opens at its start.
   */
  openKey?: string;
  children: ReactNode;
}) {
  const [placement, setPlacement] = useState<VoiceSidePlacement | null>(null);
  const scroller = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = placeVoiceSidePanel(node.getBoundingClientRect(), {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        setPlacement((current) =>
          JSON.stringify(current) === JSON.stringify(next) ? current : next,
        );
      });
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    // Dragging moves the companion through its inline style.
    const moves = new MutationObserver(measure);
    moves.observe(node, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      moves.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [panel]);
  const side = placement?.side;
  useEffect(() => {
    if (!side || openKey === undefined) return;
    // After the card focuses its first option, bring the answer actions into view.
    const frame = requestAnimationFrame(() => {
      const node = scroller.current;
      if (node) node.scrollTop = node.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [openKey, side]);
  if (!placement) return null;
  if (placement.side === "inline")
    return (
      <section
        ref={scroller}
        aria-label={label}
        {...surfaceAttributes({ frame: "pane", edge: "block-start" }, styles.dock)}
      >
        {children}
      </section>
    );
  // The panel is a DOM child of the floating companion, so a floating variant would be stripped
  // by the same-role nesting rule and render without fill. The opaque canvas is page-role, so it
  // keeps its own fill while the frame and floating elevation detach it from the page behind.
  const appearance = surfaceAttributes(
    {
      frame: "pane",
      edge: "all",
      radius: "panel",
      variant: "opaque-canvas",
      elevation: "floating",
    },
    styles.side,
  );
  return (
    <aside
      ref={scroller}
      aria-label={label}
      {...appearance}
      {...motionAttributes(
        {
          enter: placement.side === "left" ? "right" : placement.side === "top" ? "rise" : "left",
          duration: "standard",
        },
        appearance.className,
      )}
      data-side={placement.side}
      style={
        {
          "--voice-side-left": `${placement.x}px`,
          "--voice-side-bottom": `${placement.bottom}px`,
          "--voice-side-width": `${placement.width}px`,
          "--voice-side-max-height": `${placement.maxHeight}px`,
        } as CSSProperties
      }
    >
      {children}
    </aside>
  );
}
