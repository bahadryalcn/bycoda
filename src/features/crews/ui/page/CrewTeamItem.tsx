import { CrewsRunList } from "./CrewsRunList";
import { Text } from "../../../../shared/ui/Text";
import { useMemo, useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { DropdownMenu } from "../../../../shared/ui/DropdownMenu";
import { Heading } from "../../../../shared/ui/Heading";
import {
  ChevronRight,
  ListBullet,
  MoreHorizontal,
  Pencil,
  Play,
} from "../../../../shared/ui/icons";
import { openWorkBoardAt } from "../../../tasks/public/workBoard";
import { StatusText } from "../../../../shared/ui/StatusText";
import { Surface } from "../../../../shared/ui/Surface";
import type { CrewDefinition } from "../../model/crew";
import type { CrewRunView } from "../../model/crewClient";
import { crewAttentionLabel, crewWorkStatusLabel } from "../../model/crewPresentation";
import { crewRunTitle } from "../../model/crewRoster";
import { crewSignal } from "../../model/crewSignal";
import { activeMemberIds, crewTableState } from "../../model/crewTableLayout";
import { CrewFaces } from "../CrewFaces";
import { CrewTablePortrait } from "../CrewTablePortrait";
import { crewMenuItems } from "../crewMenuItems";

const LIST_FACE_SIZE = 28;

/** One crew as a card or a list row: identity, size, ongoing work and its direct actions. */
export function CrewTeamItem({
  crew,
  runs,
  layout,
  deleteSupported,
  canOpenCoordinator,
  onStart,
  onOpenRun,
  startDisabledReason,
  onPick,
}: {
  crew: CrewDefinition;
  /** The crew's ongoing work. */
  runs: readonly CrewRunView[];
  layout: "cards" | "list";
  deleteSupported?: boolean;
  canOpenCoordinator: boolean;
  onStart: () => void;
  onOpenRun: (run: CrewRunView) => void;
  /** Set when the host cannot start work; New work is then disabled with this reason. */
  startDisabledReason?: string;
  /** A "…" menu pick, with the crew's single ongoing run for the coordinator item. */
  onPick: (id: string, single?: CrewRunView) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const { attention, execution } = crewSignal(runs);
  const single = runs.length === 1 ? runs[0] : undefined;
  const activeIds = useMemo(() => activeMemberIds(runs, crew.agents), [runs, crew.agents]);
  const tableState = crewTableState(attention, execution);
  const stateLabel = attention
    ? crewAttentionLabel(attention)
    : execution
      ? crewWorkStatusLabel(execution)
      : t("Idle");
  const stateTone =
    attention === "blocked"
      ? "failed"
      : attention
        ? "needs-you"
        : execution === "working"
          ? "running"
          : "idle";
  const scope = crew.projectId ? t("This project") : t("All projects on this host");
  const activity = single ? (
    <Button
      align="start"
      variant="item"
      size="sm"
      truncate
      trailing={<ChevronRight className="icon-sm" />}
      onClick={() => onOpenRun(single)}
    >
      {crewRunTitle(single)}
    </Button>
  ) : runs.length > 1 ? (
    <CrewsRunList runs={runs} onOpenRun={onOpenRun} />
  ) : null;
  return (
    <Surface
      as="li"
      variant={layout === "cards" ? "canvas" : "page"}
      frame={layout === "cards" ? "card" : undefined}
      radius={layout === "cards" ? "card" : "none"}
      padding="md"
      className={
        layout === "list"
          ? "flex min-w-0 flex-wrap items-center justify-between gap-3"
          : "flex min-w-0 flex-col gap-2"
      }
    >
      <div className={layout === "list" ? "flex min-w-0 basis-60 flex-1 items-center gap-3" : ""}>
        {layout === "list" ? (
          <CrewFaces
            members={crew.agents}
            size={LIST_FACE_SIZE}
            label={crew.name}
            activeIds={activeIds}
          />
        ) : null}
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Heading size="section" truncate className="min-w-0">
              {crew.name}
            </Heading>
            <StatusText tone={stateTone} wrap>
              {stateLabel}
            </StatusText>
          </div>
          <Text as="p" size="caption" tone="muted" wrap="anywhere">
            {[
              scope,
              crew.agents.length === 1
                ? t("{p0} member", { p0: 1 })
                : t("{p0} members", { p0: crew.agents.length }),
            ].join(" · ")}
          </Text>
          {layout === "list" ? activity : null}
        </div>
      </div>
      {layout === "cards" ? (
        <>
          <CrewTablePortrait
            name={crew.name}
            members={crew.agents}
            state={tableState}
            activeIds={activeIds}
          />
          {activity}
        </>
      ) : null}
      <div
        className={
          layout === "cards"
            ? "mt-auto flex flex-wrap items-center gap-1"
            : "flex min-w-0 flex-wrap items-center gap-1"
        }
      >
        <Button
          variant="secondary"
          startIcon={<Play className="icon-sm" />}
          disabled={!!startDisabledReason}
          disabledReason={startDisabledReason}
          onClick={onStart}
        >
          {t("New work")}
        </Button>
        <Button
          variant="ghost"
          startIcon={<ListBullet className="icon-sm" />}
          onClick={() => openWorkBoardAt({ crewId: crew.id })}
        >
          {t("Crew work")}
        </Button>
        <Button
          variant="ghost"
          iconOnly
          label={t("Edit crew")}
          tooltip={t("Edit crew")}
          onClick={() => onPick("edit")}
        >
          <Pencil className="icon-sm" />
        </Button>
        <Button
          ref={trigger}
          variant="ghost"
          iconOnly
          label={t("{p0} options", { p0: crew.name })}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(true)}
        >
          <MoreHorizontal className="icon-sm" />
        </Button>
      </div>
      {menuOpen ? (
        <DropdownMenu
          anchor={trigger}
          label={t("{p0} options", { p0: crew.name })}
          size="sm"
          items={crewMenuItems(crew, {
            single,
            canOpenCoordinator,
            deleteSupported,
            includeEdit: false,
          })}
          onPick={(id) => onPick(id, single)}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
    </Surface>
  );
}
