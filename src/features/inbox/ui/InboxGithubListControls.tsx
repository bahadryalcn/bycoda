import { useRef, useState, type ReactNode } from "react";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { CircleDot, GitPullRequest, ListBullet } from "../../../shared/ui/icons";

export type InboxListLayout = "compact" | "comfortable";

/** What the GitHub list holds (issues or pull requests), with the list's own actions at the end. */
export function InboxGithubKindRow({
  kind,
  issues,
  pulls,
  onKindChange,
  actions,
}: {
  kind: "issue" | "pr";
  issues?: number;
  pulls?: number;
  onKindChange: (kind: "issue" | "pr") => void;
  /** Mark as read and refresh. */
  actions: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-1">
      <SegmentedControl
        selectionRole="pressed"
        className="min-w-0"
        size="sm"
        label={t("GitHub")}
        value={kind}
        options={[
          {
            value: "issue",
            ariaLabel: t("GitHub: Issues"),
            label: t("Issues"),
            count: issues || undefined,
            icon: <CircleDot className="icon-sm" />,
          },
          {
            value: "pr",
            ariaLabel: t("GitHub: Pull requests"),
            label: t("Pull requests"),
            count: pulls || undefined,
            icon: <GitPullRequest className="icon-sm" />,
          },
        ]}
        onValueChange={(value) => {
          if (value !== kind) onKindChange(value === "pr" ? "pr" : "issue");
        }}
      />
      {actions}
    </div>
  );
}

/** One menu for how the list looks: its order and, on GitHub, row density and the reading pane. */
export function InboxListViewMenu({
  sort,
  onSortChange,
  github,
}: {
  sort: string;
  onSortChange: (sort: string) => void;
  /** Row density and side-by-side reading exist only for the GitHub source. */
  github?: {
    layout: InboxListLayout;
    onLayoutChange: (layout: InboxListLayout) => void;
    splitView: boolean;
    onSplitViewChange: (splitView: boolean) => void;
  };
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const items: DropdownMenuItem[] = [
    {
      kind: "group",
      id: "sort",
      label: t("Sort"),
      items: [
        {
          kind: "item",
          id: "updated",
          label: t("Recently updated"),
          checked: sort !== "title",
          selectionRole: "radio",
        },
        {
          kind: "item",
          id: "title",
          label: t("Title"),
          checked: sort === "title",
          selectionRole: "radio",
        },
      ],
    },
    ...(github
      ? ([
          {
            kind: "group",
            id: "density",
            label: t("Density"),
            items: [
              {
                kind: "item",
                id: "compact",
                label: t("Compact"),
                checked: github.layout === "compact",
                selectionRole: "radio",
              },
              {
                kind: "item",
                id: "comfortable",
                label: t("Comfortable"),
                checked: github.layout === "comfortable",
                selectionRole: "radio",
              },
            ],
          },
          { kind: "sep" },
          {
            kind: "item",
            id: "split-view",
            label: t("Side by side"),
            checked: github.splitView,
            selectionRole: "checkbox",
            closeOnSelect: true,
          },
        ] satisfies DropdownMenuItem[])
      : []),
  ];

  return (
    <>
      <Button
        ref={anchor}
        className="shrink-0"
        iconOnly
        label={t("List view")}
        variant="ghost"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <ListBullet className="icon-sm" />
      </Button>
      {open ? (
        <DropdownMenu
          anchor={anchor}
          returnFocusRef={anchor}
          label={t("List view")}
          align="end"
          onClose={() => setOpen(false)}
          items={items}
          onPick={(id) => {
            if (id === "split-view") github?.onSplitViewChange(!github.splitView);
            else if (id === "compact" || id === "comfortable") github?.onLayoutChange(id);
            else onSortChange(id);
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
