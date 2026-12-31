import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { useContext, useId, useState, type ReactNode } from "react";
import { Button } from "../../../../../shared/ui/Button";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import {
  LayerEditorHeadings,
  RevealedSetting,
  settingDomId,
  Toggle,
} from "../../../../../shared/ui/settings";
import styles from "./LayerStack.module.css";

export type BackgroundLayer = {
  id: string;
  name: string;
  enabled: boolean;
  /** Dims the row and its thumbnail; the switch keeps showing `enabled`. Defaults to `!enabled`. */
  dimmed?: boolean;
  /** Without a handler the switch shows the state and is disabled. */
  onToggle?: () => void;
  /** A layer with nothing to switch keeps the column but shows no control. */
  noSwitch?: boolean;
  toggleLabel?: string;
  thumbnail?: ReactNode;
  strength?: ReactNode;
  settingIds?: readonly string[];
  /** IDs not already provided by an editor; these remain on the visible row. */
  anchorIds?: readonly string[];
  content: ReactNode;
};

/** One open editor at a time; editors stay mounted to preserve drafts and operations. */
export function LayerStack({
  layers,
  label,
  description,
  action,
}: {
  layers: readonly BackgroundLayer[];
  label: string;
  description: string;
  action?: ReactNode;
}) {
  const headingId = useId();
  const descriptionId = useId();
  const revealed = useContext(RevealedSetting);
  const target = layers.find(
    (layer) => layer.id === revealed || layer.settingIds?.includes(revealed ?? ""),
  );
  const [open, setOpen] = useState<string | null>(target?.id ?? null);
  const [lastReveal, setLastReveal] = useState(revealed);
  if (lastReveal !== revealed) {
    setLastReveal(revealed);
    if (target) setOpen(target.id);
  }
  return (
    <div className={styles.editor}>
      <SectionLabel labelId={headingId} actions={action}>
        {label}
      </SectionLabel>
      {description ? (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      ) : null}
      <ul
        className={styles.stack}
        aria-labelledby={headingId}
        aria-describedby={description ? descriptionId : undefined}
      >
        {[...layers].reverse().map((layer) => (
          <LayerRow
            key={layer.id}
            layer={layer}
            open={open === layer.id}
            onOpen={() => setOpen(open === layer.id ? null : layer.id)}
          />
        ))}
      </ul>
    </div>
  );
}

/** A card per layer: the row body toggles the editor, the switch only switches the layer. */
function LayerRow({
  layer,
  open,
  onOpen,
}: {
  layer: BackgroundLayer;
  open: boolean;
  onOpen: () => void;
}) {
  const contentId = useId();
  const dimmed = layer.dimmed ?? !layer.enabled;
  return (
    <li
      {...surfaceAttributes({ radius: "panel", variant: "canvas", frame: "card" }, styles.layer)}
      data-disabled={dimmed || undefined}
      data-open={open || undefined}
    >
      {layer.anchorIds?.map((id) => (
        <span key={id} id={settingDomId(id)} data-setting-id={id} tabIndex={-1} />
      ))}
      <div className={styles.row}>
        <Button
          variant="ghost"
          size="sm"
          align="start"
          fullWidth
          motion="none"
          className={styles.disclosure}
          expanded={open}
          aria-controls={contentId}
          onClick={onOpen}
        >
          <span className={styles.disclosureContent}>
            <span className={styles.thumbnail} aria-hidden>
              {layer.thumbnail}
            </span>
            <span className={styles.text}>
              <Text
                as="span"
                size="inherit"
                tone={dimmed ? "secondary" : "primary"}
                truncate
                className={styles.name}
              >
                {layer.name}
              </Text>
            </span>
            {layer.strength ? (
              <Text
                size="inherit"
                tone="secondary"
                leading="inherit"
                truncate
                className={`${styles.strength} tabular-nums`}
              >
                {layer.strength}
              </Text>
            ) : null}
          </span>
        </Button>
        <span className={styles.toggle}>
          {layer.noSwitch ? null : (
            <Toggle
              label={layer.toggleLabel ?? layer.name}
              on={layer.enabled}
              disabled={!layer.onToggle}
              onChange={() => layer.onToggle?.()}
            />
          )}
        </span>
      </div>
      <div
        id={contentId}
        {...surfaceAttributes({ frame: "card", edge: "top" }, styles.content)}
        hidden={!open}
        inert={!open}
      >
        <LayerEditorHeadings.Provider value>{layer.content}</LayerEditorHeadings.Provider>
      </div>
    </li>
  );
}
