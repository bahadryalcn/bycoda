import { useRef, useState } from "react";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { t, useLocale } from "../../../shared/i18n";
import { HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
import { Alert } from "../../../shared/ui/Alert";
import { BrandMark } from "../../../shared/ui/BrandMark";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { ClampText } from "../../../shared/ui/ClampText";
import { Divider } from "../../../shared/ui/Divider";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Heading } from "../../../shared/ui/Heading";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { OverflowTooltip, Tooltip } from "../../../shared/ui/Tooltip";
import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import { Folder, MoreHorizontal, Pencil, Trash2, X } from "../../../shared/ui/icons";
import { skillGroupInvocation, type SkillGroup } from "../index";
import { setSkillGroupMembers } from "../model/skillGroups";
import { missingGroupMembers, type MachineSkillList, type SkillEntry } from "../model/skillLibrary";
import type { GroupEdit } from "./SkillGroupDialogs";
import styles from "./SkillsPage.module.css";

type MemberFilter = "all" | "members" | "ungrouped";

function SkillGroupMemberSource({
  source,
  label,
}: {
  source: SkillEntry["primary"]["skill"]["source"];
  label: string;
}) {
  return (
    <Tooltip label={label} asChild>
      <span className="inline-flex shrink-0" aria-hidden="true">
        {source === "agents" ? (
          <Folder className="icon-sm" aria-hidden />
        ) : source === "bycoda" ? (
          <BrandMark variant="smallMark" className="icon-sm" />
        ) : (
          <HarnessIcon harness={source} size="sm" />
        )}
      </span>
    </Tooltip>
  );
}

/**
 * Membership editor for one group: search every installed skill and check or uncheck many at
 * once. Each change is one durable write, so there is no draft to lose when switching groups.
 */
export function SkillGroupEditor({
  group,
  groups,
  entries,
  lists,
  onEdit,
  onClose,
}: {
  group: SkillGroup;
  groups: SkillGroup[];
  entries: SkillEntry[];
  /** Per-machine lists: a member is missing only once every list has loaded and lacks it. */
  lists: MachineSkillList[];
  onEdit: (edit: GroupEdit) => void;
  /** Back to the group list; on narrow widths the editor replaces it. */
  onClose: () => void;
}) {
  useLocale();
  const [query, setQuery] = useState("");
  // A group with members opens on them; an empty group opens on every skill to pick from.
  const [filter, setFilter] = useState<MemberFilter>(() =>
    group.skillNames.length ? "members" : "all",
  );
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const members = new Set(group.skillNames);
  const membership = () => ({
    members: new Set(group.skillNames),
    grouped: new Set(groups.flatMap((entry) => entry.skillNames)),
  });
  // Filters match membership as of the last filter or search change, so a checked row stays in
  // place (and keeps focus) instead of leaving "Ungrouped" or "In group" mid-review.
  const [basis, setBasis] = useState(membership);
  const missing = missingGroupMembers(group.skillNames, lists);
  const needle = query.trim().toLocaleLowerCase();
  const shown = entries.filter(
    (entry) =>
      (filter === "all" ||
        (filter === "members" ? basis.members.has(entry.name) : !basis.grouped.has(entry.name))) &&
      (!needle ||
        entry.name.toLocaleLowerCase().includes(needle) ||
        entry.primary.skill.description.toLocaleLowerCase().includes(needle)),
  );
  const checkedShown = shown.filter((entry) => members.has(entry.name)).length;
  // Same name and source in two scopes (project and personal copies) need the scope to tell them apart.
  const sourceKeys = shown.map((entry) => `${entry.primary.skill.source}\n${entry.name}`);
  const scopeTwins = new Set(sourceKeys.filter((key, index) => sourceKeys.indexOf(key) !== index));
  const apply = (add: string[], remove: string[]) => {
    try {
      setSkillGroupMembers(group.id, add, remove);
      setError(null);
    } catch (cause) {
      setError(String(cause));
    }
  };
  const allShown = shown.length > 0 && checkedShown === shown.length;
  return (
    <section aria-label={t("Edit {p0}", { p0: group.name })} className={styles.detail}>
      <header className={styles.detailHeader}>
        <div className={styles.headingRow}>
          <Heading size="page" level={2}>
            {group.name}
          </Heading>
          <Button
            ref={moreTrigger}
            variant="ghost"
            size="sm"
            iconOnly
            label={t("More")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <MoreHorizontal className="icon-sm" aria-hidden />
          </Button>
          {menuOpen ? (
            <DropdownMenu
              anchor={moreTrigger}
              label={t("More")}
              returnFocusRef={moreTrigger}
              align="end"
              onClose={() => setMenuOpen(false)}
              onPick={(id) => onEdit({ kind: id === "rename" ? "rename" : "delete", group })}
              items={[
                {
                  kind: "item",
                  id: "rename",
                  label: t("Rename"),
                  icon: <Pencil className="icon-sm" />,
                },
                {
                  kind: "item",
                  id: "delete",
                  label: t("Delete group"),
                  danger: true,
                  icon: <Trash2 className="icon-sm" />,
                },
              ]}
            />
          ) : null}
          <Button variant="ghost" size="sm" iconOnly label={t("Close group")} onClick={onClose}>
            <X className="icon-sm" aria-hidden />
          </Button>
        </div>
        <Text size="caption" tone="secondary">
          {t("/{p0} runs {p1} skills", {
            p0: skillGroupInvocation(group),
            p1: group.skillNames.length,
          })}
        </Text>
      </header>
      <div className={styles.groupEditorToolbar}>
        <TextField
          type="search"
          label={t("Filter skills to add")}
          hideLabel
          value={query}
          placeholder={t("Search skills")}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value);
            setBasis(membership());
          }}
        />
        <SegmentedControl
          label={t("Show")}
          size="sm"
          value={filter}
          onValueChange={(value) => {
            setFilter(value as MemberFilter);
            setBasis(membership());
          }}
          options={[
            { value: "all", label: t("All") },
            { value: "members", label: t("In group") },
            { value: "ungrouped", label: t("Ungrouped") },
          ]}
        />
      </div>
      {error ? (
        <div className={styles.groupEditorNote}>
          <Alert
            tone="danger"
            extra={<ErrorDetails detail={error} title={t("Could not update the group.")} />}
          >
            {t("Could not update the group.")}
          </Alert>
        </div>
      ) : null}
      {missing.length ? (
        <div className={styles.groupEditorNote}>
          <ClampText as="p" lines={1} expandable={false} size="caption" tone="secondary">
            {t("{p0} missing skills stay in the group: {p1}", {
              p0: missing.length,
              p1: missing.join(", "),
            })}
          </ClampText>
          <Button variant="ghost" size="sm" onClick={() => apply([], missing)}>
            {t("Remove missing")}
          </Button>
        </div>
      ) : null}
      {shown.length ? (
        <>
          <div className={styles.groupEditorBulk}>
            <Checkbox
              size="secondary"
              label={t("Select all {p0} shown", { p0: shown.length })}
              checked={allShown}
              indeterminate={checkedShown > 0 && !allShown}
              onChange={() =>
                allShown
                  ? apply(
                      [],
                      shown.map((entry) => entry.name),
                    )
                  : apply(
                      shown.filter((entry) => !members.has(entry.name)).map((entry) => entry.name),
                      [],
                    )
              }
            />
          </div>
          <Divider decorative />
          <ScrollArea
            className={`${styles.groupEditorList} min-h-0`}
            gutter="stable"
            aria-label={t("Skills")}
          >
            <div className={styles.groupEditorContent}>
              <Surface as="ul" dividers="pane" padding="none" className="m-0 list-none">
                {shown.map((entry) => {
                  const { description, source } = entry.primary.skill;
                  const sourceName =
                    source === "agents"
                      ? ".agents/skills"
                      : source === "bycoda"
                        ? "bycoda"
                        : HARNESS_TITLE[source];
                  const sourceLabel = scopeTwins.has(`${source}\n${entry.name}`)
                    ? t("{p0} · {p1}", {
                        p0: sourceName,
                        p1:
                          entry.primary.skill.scope === "project"
                            ? t("Project")
                            : entry.primary.skill.scope === "user"
                              ? t("All projects")
                              : t("Managed"),
                      })
                    : sourceName;
                  return (
                    <li key={entry.key}>
                      <Checkbox
                        appearance="row"
                        padding={{ block: "xs" }}
                        size="secondary"
                        aria-label={t("{p0}, {p1}", { p0: entry.name, p1: sourceLabel })}
                        label={
                          <span className="flex min-w-0 items-center gap-2">
                            <OverflowTooltip label={entry.name}>
                              <ClampText
                                as="span"
                                lines={1}
                                expandable={false}
                                size="secondary"
                                tone="primary"
                                weight="medium"
                                wrap="anywhere"
                              >
                                {entry.name}
                              </ClampText>
                            </OverflowTooltip>
                            <SkillGroupMemberSource source={source} label={sourceLabel} />
                          </span>
                        }
                        description={
                          description ? (
                            <OverflowTooltip label={description}>
                              <ClampText
                                as="span"
                                lines={1}
                                expandable={false}
                                size="caption"
                                tone="secondary"
                                wrap="anywhere"
                              >
                                {description}
                              </ClampText>
                            </OverflowTooltip>
                          ) : undefined
                        }
                        checked={members.has(entry.name)}
                        onChange={(event) =>
                          event.currentTarget.checked
                            ? apply([entry.name], [])
                            : apply([], [entry.name])
                        }
                      />
                    </li>
                  );
                })}
              </Surface>
            </div>
          </ScrollArea>
        </>
      ) : (
        <EmptyState
          context="list"
          kind="filtered"
          icon={null}
          description={t("No matching skills")}
          onReset={() => {
            setQuery("");
            setFilter("all");
          }}
          resetLabel={t("Clear filters")}
        />
      )}
    </section>
  );
}
