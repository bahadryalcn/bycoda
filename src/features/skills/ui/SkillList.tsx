import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { pathKey } from "../../../shared/lib/paths";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Surface } from "../../../shared/ui/Surface";
import type { SkillEntry } from "../model/skillLibrary";
import { SkillMachineColumns } from "./SkillRow";
import styles from "./SkillsPage.module.css";

type SkillGroup = { scope: "project" | "user" | "builtin"; entries: SkillEntry[] };

/** One scroll owner for every scope; headings remain in the same scrolling flow as rows. */
export function SkillList({
  cwd,
  groups,
  machineNames,
  renderRow,
  loading,
  children,
}: {
  cwd: string;
  groups: SkillGroup[];
  machineNames: string[];
  renderRow: (entry: SkillEntry) => ReactNode;
  loading: boolean;
  children?: ReactNode;
}) {
  useLocale();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const [position, setPosition] = useRetainedState(
    `skills:${pathKey(cwd)}:list-scroll`,
    () => ({ top: 0 }),
    "view",
  );
  const scroll = useRef({ top: position.top });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Retain the DOM scroll position across navigation without rerendering rows on every scroll.
  useEffect(() => {
    const current = scroll.current;
    return () => setPosition({ top: current.top });
  }, [setPosition]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <ScrollArea
        className={`${styles.list} min-h-0`}
        gutter="stable"
        aria-label={t("Skills")}
        aria-busy={loading}
        data-skill-list=""
        ref={(element) => {
          lockOverscroll(element);
          if (element) element.scrollTop = scroll.current.top;
        }}
        onScroll={(event) => {
          scroll.current.top = event.currentTarget.scrollTop;
        }}
      >
        <div className={styles.listContent}>
          {children}
          {machineNames.length && groups.length ? (
            <SkillMachineColumns names={machineNames} />
          ) : null}
          {/* One kind of skill needs no heading: the page title already says what is listed. */}
          {groups.length === 1
            ? groups[0].entries.map((entry) => <div key={entry.key}>{renderRow(entry)}</div>)
            : groups.map((group) => (
                <SkillListGroup key={group.scope} group={group} renderRow={renderRow} />
              ))}
        </div>
      </ScrollArea>
    </div>
  );
}

function SkillListGroup({
  group,
  renderRow,
}: {
  group: SkillGroup;
  renderRow: (entry: SkillEntry) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const id = useId();
  const label =
    group.scope === "project"
      ? t("Project")
      : group.scope === "user"
        ? t("All projects")
        : t("Managed");
  return (
    <section>
      <Surface
        variant="canvas"
        padding="none"
        frame="none"
        radius="none"
        className={styles.groupHeader}
      >
        <SectionLabel
          collapsible
          expanded={expanded}
          onExpandedChange={setExpanded}
          controls={id}
          count={group.entries.length}
        >
          {label}
        </SectionLabel>
      </Surface>
      {/* Collapsed groups keep the region for aria-controls but mount no rows; the
          parent owns selection, preview and actions state, so they survive a collapse. */}
      <div id={id} hidden={!expanded}>
        {expanded
          ? group.entries.map((entry) => <div key={entry.key}>{renderRow(entry)}</div>)
          : null}
      </div>
    </section>
  );
}
