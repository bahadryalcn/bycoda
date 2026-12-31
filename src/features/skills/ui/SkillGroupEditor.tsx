import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { skillSourceLabel } from "./skillSourceLabel";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { ClampText } from "../../../shared/ui/ClampText";
import { Divider } from "../../../shared/ui/Divider";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Surface } from "../../../shared/ui/Surface";
import { TextField } from "../../../shared/ui/TextField";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import type { SkillGroup } from "../index";
import { setSkillGroupMembers } from "../model/skillGroups";
import type { SkillEntry } from "../model/skillLibrary";
import { SkillSourceMark } from "./SkillSourceMark";
import styles from "./SkillsPage.module.css";

type MemberFilter = "all" | "members" | "ungrouped";

/**
 * Chooses one group's skills: search every installed skill and check or uncheck many at once.
 * Each change is one durable write, so Done only closes and there is no draft to lose.
 */
export function SkillGroupEditor({
  group,
  groups,
  entries,
  onClose,
}: {
  group: SkillGroup;
  groups: SkillGroup[];
  entries: SkillEntry[];
  onClose: () => void;
}) {
  useLocale();
  const [query, setQuery] = useState("");
  // The page behind already lists the members, so this opens on everything there is to pick from.
  const [filter, setFilter] = useState<MemberFilter>("all");
  const [error, setError] = useState<string | null>(null);
  const members = new Set(group.skillNames);
  const membership = () => ({
    members: new Set(group.skillNames),
    grouped: new Set(groups.flatMap((entry) => entry.skillNames)),
  });
  // Filters match membership as of the last filter or search change, so a checked row stays in
  // place (and keeps focus) instead of leaving "Ungrouped" or "In group" mid-review.
  const [basis, setBasis] = useState(membership);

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
      setError(errorText(cause));
    }
  };
  const allShown = shown.length > 0 && checkedShown === shown.length;
  return (
    <Modal
      title={t("Choose skills for {p0}", { p0: group.name })}
      size="md"
      height="tall"
      scroll="none"
      initialFocus="input"
      onClose={onClose}
      footer={
        <ModalActions>
          <Button variant="primary" size="sm" onClick={onClose}>
            {t("Done")}
          </Button>
        </ModalActions>
      }
    >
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
          <ErrorNotice variant="banner" title={t("Could not update the group.")} detail={error} />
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
                  const sourceName = skillSourceLabel(source);
                  const sourceLabel = scopeTwins.has(`${source}\n${entry.name}`)
                    ? t("{p0}, {p1}", {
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
                            {source !== "agents" || sourceLabel !== sourceName ? (
                              <SkillSourceMark source={source} label={sourceLabel} />
                            ) : null}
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
    </Modal>
  );
}
