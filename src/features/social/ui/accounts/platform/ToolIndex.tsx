import { Activity, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { ListRow } from "../../../../../shared/ui/ListRow";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import { ChevronLeft, ChevronRight } from "../../../../../shared/ui/icons";
import "./tools.css";

export type ToolTask = {
  id: string;
  group: "reviews" | "content" | "messages" | "profile" | "insights" | "live";
  label: string;
  panel: ReactNode;
  run?: () => void;
  /** Credentials must not remain in a hidden form. */
  transient?: boolean;
};

export function useToolIndex(initial?: string) {
  const [current, setCurrent] = useState(initial);
  const [visited, setVisited] = useState<string[]>(initial ? [initial] : []);
  const open = (id: string) => {
    setVisited((ids) => (ids.includes(id) ? ids : [...ids, id]));
    setCurrent(id);
  };
  return { current, visited, open, back: () => setCurrent(undefined) };
}

/** One list of account tasks. Only visited tools own a mounted draft. */
export function ToolIndex({
  tasks,
  index,
}: {
  tasks: ToolTask[];
  index: ReturnType<typeof useToolIndex>;
}) {
  const t = useT();
  const labels = {
    reviews: t("Reviews"),
    content: t("Content"),
    messages: t("Messages and followers"),
    profile: t("Profile"),
    insights: t("Insights"),
    live: t("Live"),
  };
  const selected = tasks.find((task) => task.id === index.current);
  const selectedId = selected?.id;
  const last = useRef<HTMLButtonElement | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- sync DOM focus and scroll after hiding the invoking row or task.
  useLayoutEffect(() => {
    if (!last.current) return;
    const node = selectedId ? back.current : last.current;
    node?.focus({ preventScroll: true });
    node?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);
  return (
    <div className="social-tool-index">
      <div hidden={!!selected}>
        {Object.entries(labels).map(([group, label]) => {
          const rows = tasks.filter((task) => task.group === group);
          return rows.length ? (
            <section key={group} className="social-tool-group" aria-label={label}>
              <SectionLabel as="h4" variant="inline" wrap>
                {label}
              </SectionLabel>
              <div className="social-tool-list">
                {rows.map((task) => (
                  <ListRow
                    key={task.id}
                    size="md"
                    trailing={<ChevronRight aria-hidden />}
                    onClick={(event) => {
                      if (task.run) return task.run();
                      last.current = event.currentTarget;
                      index.open(task.id);
                    }}
                  >
                    <span>{task.label}</span>
                  </ListRow>
                ))}
              </div>
            </section>
          ) : null;
        })}
      </div>
      {selected ? (
        <div className="social-tool-head">
          <Button
            ref={back}
            size="sm"
            variant="ghost"
            startIcon={<ChevronLeft aria-hidden />}
            onClick={index.back}
          >
            {t("Back")}
          </Button>
          <SectionLabel as="h4" variant="inline" size="secondary" wrap>
            {selected.label}
          </SectionLabel>
        </div>
      ) : null}
      {tasks.map(({ id, panel, transient }) =>
        index.visited.includes(id) && (!transient || id === selected?.id) ? (
          <Activity key={id} mode={id === selected?.id ? "visible" : "hidden"}>
            {panel}
          </Activity>
        ) : null,
      )}
    </div>
  );
}
