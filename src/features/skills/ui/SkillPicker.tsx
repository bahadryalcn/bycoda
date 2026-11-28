import { PickerListRoot } from "../../../shared/ui/picker/PickerList";
import { isSkillGroupPickerItem } from "../model/skillGroupPicker";
import { Text } from "../../../shared/ui/Text";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ClampText } from "../../../shared/ui/ClampText";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { LiveText } from "../../../shared/ui/LiveText";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { TextField } from "../../../shared/ui/TextField";
import { Button } from "../../../shared/ui/Button";
import { ListRow } from "../../../shared/ui/ListRow";
import { skillPickerDescription, skillScopeLabel } from "../model/skillPickerLabels";
import { t, useLocale } from "../../../shared/i18n";
import { File, SkillGroupIcon, SkillIcon, Terminal } from "../../../shared/ui/icons";
import {
  usePickerWindow,
  type PickerWindowEntry,
} from "../../../shared/ui/picker/usePickerWindow";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { isLocalProject } from "../../projects/model/recents";
import { isValidSkillName, slugSkillName, type Skill } from "../model/skills";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import {
  retainParentInput,
  useParentInputClosure,
  useParentInputsClosed,
  mutateParentInput,
} from "../../sessions/data/parentInputClosure";

type Props = {
  skills: Skill[];
  /** What a row starts with: `/` for commands, `$` for Codex skills. */
  prefix?: "/" | "$";
  query: string;
  active: number;
  compact?: boolean;
  /** Id of the listbox; rows derive their ids from it so an owning field can reference the active row. */
  listId?: string;
  onActive: (index: number) => void;
  onPick: (skill: Skill) => void;
};

/** Lists longer than this mount only the rows near the viewport, so typing stays fast. */
const SKILL_PICKER_WINDOW_THRESHOLD = 40;

/** Stable id of the row at `index`, for `aria-activedescendant` on the owning field. */
export function skillOptionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}

/** Read-only command and skill list; skills are created from the Skills screen, not here. */
export function SkillPicker(props: Props) {
  useLocale();
  return (
    <div data-skill-picker className="flex min-h-0 flex-col">
      <SkillPickerList {...props} prefix={props.prefix ?? "/"} />
    </div>
  );
}

function SkillPickerList({
  skills,
  prefix,
  query,
  active,
  compact,
  listId,
  onActive,
  onPick,
}: {
  skills: Skill[];
  prefix: "/" | "$";
  query: string;
  active: number;
  compact?: boolean;
  listId?: string;
  onActive: (index: number) => void;
  onPick: (skill: Skill) => void;
}) {
  useLocale();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const pointer = useRef({ x: Number.NaN, y: Number.NaN, allow: false });
  const fromPointer = useRef(false);

  // Headings and options in display order; a long list mounts only the entries near the viewport.
  const browsing = !query.trim();
  const entries: PickerWindowEntry[] = [];
  const entryOf: number[] = [];
  skills.forEach((skill, index) => {
    const section = sectionOf(skill);
    if (browsing && section !== (index > 0 ? sectionOf(skills[index - 1]) : "commands"))
      entries.push({ kind: "heading", key: `heading:${section}`, group: section, groupKey: section });
    entryOf[index] = entries.length;
    entries.push({ kind: "option", key: skillKey(skill), index });
  });
  const windowed = entries.length > SKILL_PICKER_WINDOW_THRESHOLD;
  const win = usePickerWindow(entries, () => listRef.current, windowed);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Re-arms pointer hover only after the pointer moves over a new result list.
  useEffect(() => {
    pointer.current.allow = false;
  }, [skills]);

  const revealActive = useEffectEvent(() => {
    if (windowed) win.scrollToEntry(entryOf[active] ?? 0);
    else activeRef.current?.scrollIntoView({ block: "nearest" });
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the keyboard-selected row visible in the scrolled list when ranking or the active index changes.
  useEffect(() => {
    if (fromPointer.current) {
      fromPointer.current = false;
      return;
    }
    pointer.current.allow = false;
    revealActive();
  }, [active, skills]);

  const onListMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.clientX === pointer.current.x && e.clientY === pointer.current.y) {
      return;
    }
    pointer.current = { x: e.clientX, y: e.clientY, allow: true };
  };

  const onRowEnter = (index: number) => {
    if (!pointer.current.allow) return;
    fromPointer.current = true;
    onActive(index);
  };

  // The source badge only tells rows apart when more than one source is listed.
  const showSource = new Set(skills.map((skill) => skillScopeLabel(skill))).size > 1;

  if (skills.length === 0) {
    return (
      <EmptyState
        size="inline"
        kind={query.trim() ? "filtered" : "empty"}
        description={query.trim() ? t("No matching commands or skills") : t("No commands yet")}
        inset="row"
      />
    );
  }

  // A windowed entry sits in a measured wrapper so the window learns its real height.
  const renderEntry = (entry: PickerWindowEntry, position: number, measured: boolean) => {
    const content = entryContent(entry);
    return measured ? (
      <div key={entry.key} ref={win.measureElement} data-index={position}>
        {content}
      </div>
    ) : (
      <Fragment key={entry.key}>{content}</Fragment>
    );
  };

  const entryContent = (entry: PickerWindowEntry) => {
    if (entry.kind === "heading")
      return (
        <Text as="p" size="caption" tone="secondary" weight="medium" className="px-2 pb-0.5 pt-1.5">
          {SECTION_HEADINGS[entry.group as PickerSection]()}
        </Text>
      );
    const index = entry.index;
    const skill = skills[index]!;
    const group = isSkillGroupPickerItem(skill) ? skill : null;
    const highlighted = index === active;
    const description = group ? group.members.join(", ") : skillPickerDescription(skill);
    return (
            <ListRow
              data-has-description={!compact && description ? "" : undefined}
              ref={highlighted ? activeRef : undefined}
              id={listId ? skillOptionId(listId, index) : undefined}
              role="option"
              aria-selected={highlighted}
              aria-setsize={windowed ? skills.length : undefined}
              aria-posinset={windowed ? index + 1 : undefined}
              active={highlighted}
              icon={
                group ? (
                  <SkillGroupIcon />
                ) : skill.kind === "file" ||
                  (skill.kind === "native" && skill.origin === "skill") ? (
                  <SkillIcon />
                ) : skill.kind === "template" ? (
                  <File />
                ) : (
                  <Terminal />
                )
              }
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onRowEnter(index)}
              onClick={() => onPick(skill)}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-baseline justify-between gap-2">
                  <Text size="secondary" tone="inherit" weight="medium" truncate>
                    {prefix}
                    {skill.invocation}
                  </Text>
                  {showSource || group ? (
                    <Text size="caption" tone="secondary" className="shrink-0">
                      {group ? t("{p0} skills", { p0: group.memberCount }) : skillScopeLabel(skill)}
                    </Text>
                  ) : null}
                </span>
                {!compact && description ? (
                  <ClampText
                    as="span"
                    lines={group ? 1 : 2}
                    expandable={false}
                    size="caption"
                    tone="secondary"
                  >
                    {description}
                  </ClampText>
                ) : null}
                {!compact &&
                skill.kind === "native" &&
                (skill.inputHint || skill.subcommands?.length) ? (
                  <ClampText
                    as="span"
                    lines={2}
                    expandable={false}
                    size="caption"
                    tone="secondary"
                    leading="inherit"
                  >
                    {skill.inputHint ||
                      skill.subcommands?.map((sub) => sub.usage || sub.name).join(" · ")}
                  </ClampText>
                ) : null}
              </span>
            </ListRow>
    );
  };

  const rows = windowed
    ? win.items.map((item) => {
        const entry = entries[item.index];
        return entry ? renderEntry(entry, item.index, true) : null;
      })
    : entries.map((entry, position) => renderEntry(entry, position, false));
  const lead = windowed ? (win.items[0]?.start ?? 0) : 0;
  const tail =
    windowed && win.items.length ? win.totalSize - win.items[win.items.length - 1]!.end : 0;

  return (
    <PickerListRoot
      ref={(element: HTMLDivElement | null) => {
        listRef.current = element;
        lockOverscroll(element);
      }}
      id={listId}
      label={t("Commands and skills")}
      onMouseMove={onListMouseMove}
      className={`${compact ? "max-h-48" : "max-h-[min(240px,40vh)]"} min-h-0 overflow-y-auto overscroll-none px-1 py-1`}
    >
      {lead > 0 ? (
        <div
          aria-hidden
          className="[block-size:var(--skill-picker-spacer)]"
          style={{ "--skill-picker-spacer": `${lead}px` } as CSSProperties}
        />
      ) : null}
      {rows}
      {tail > 0 ? (
        <div
          aria-hidden
          className="[block-size:var(--skill-picker-spacer)]"
          style={{ "--skill-picker-spacer": `${tail}px` } as CSSProperties}
        />
      ) : null}
    </PickerListRoot>
  );
}

function skillKey(skill: Skill): string {
  return isSkillGroupPickerItem(skill)
    ? `group:${skill.groupId}`
    : `${skill.kind}:${skill.source}:${skill.invocation}`;
}

/**
 * Shared starter-skill form. `inline` sits in the composer picker (padded, monospace name);
 * `dialog` fills a modal body that already pads its content.
 */
export function CreateSkillForm({
  parentSessionId,
  query,
  cwd,
  variant = "inline",
  error,
  busy,
  onCancel,
  onCreate,
}: {
  parentSessionId?: string;
  query: string;
  cwd: string;
  variant?: "inline" | "dialog";
  error?: string | null;
  busy?: boolean;
  onCancel: () => void;
  onCreate: (name: string, scope: "project" | "user") => void;
}): ReactNode {
  useLocale();
  const input = useRef<HTMLInputElement>(null);
  const project = isLocalProject(cwd);
  const [name, setName] = useState(() => slugSkillName(query));
  const [scope, setScope] = useState<"project" | "user">(project ? "project" : "user");
  const form = useRef<HTMLFormElement>(null);
  const parentClosed = useParentInputsClosed(parentSessionId);
  const parentInput = useParentInputClosure(
    {
      kind: "composer-parent",
      sessionId: parentSessionId,
      snapshot: () => ({
        source: "create-skill-form",
        rawName: input.current?.value ?? name,
        name,
        scope,
        query,
        cwd,
        project,
        busy,
        error,
      }),
    },
    form,
  );

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const slug = slugSkillName(name);
  const valid = isValidSkillName(slug);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy || !parentInput.canMutate()) return;
    mutateParentInput(parentInput, () => {
      const data = {
        source: "create-skill-intent",
        rawName: input.current?.value ?? name,
        name,
        slug,
        scope: project ? scope : "user",
        cwd,
      };
      const retained = retainParentInput({
        kind: "composer-parent",
        sessionId: parentSessionId,
        snapshot: () => data,
      });
      onCreate(slug, project ? scope : "user");
      retained.update({ ...data, disposition: "accepted-unknown" });
    });
  };

  return (
    <form
      ref={form}
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        parentInput();
        onCancel();
      }}
      className={variant === "inline" ? "px-2.5 py-2" : undefined}
    >
      <TextField
        monospace={variant === "inline"}
        label={t("Skill name")}
        ref={input}
        value={name}
        spellCheck={false}
        placeholder={t("skill-name")}
        error={
          !error && name.trim() && !valid
            ? t("Use lowercase letters, numbers, and hyphens.")
            : undefined
        }
        disabled={busy}
        readOnly={parentClosed}
        onChange={(e) => {
          if (parentInput.canMutate()) setName(e.target.value);
        }}
      />
      {parentClosed ? (
        <LiveText
          size="micro"
          tone="secondary"
          className="mb-2 block"
          text={t("Preparing session checkpoint. Your draft is kept.")}
        />
      ) : null}
      {/* Without a local project the skill can only go to all projects, so there is nothing to choose. */}
      {project ? (
        <SegmentedControl
          label={t("Scope")}
          value={scope}
          onValueChange={(value) => {
            if (busy || parentClosed || !parentInput.canMutate()) return;
            setScope(value as "project" | "user");
          }}
          options={[
            { value: "project", label: t("Project") },
            { value: "user", label: t("All projects") },
          ]}
        />
      ) : null}
      {error ? (
        <Alert
          tone="danger"
          extra={<ErrorDetails detail={error} title={t("Could not create the skill.")} />}
        >
          {t("Could not create the skill.")}
        </Alert>
      ) : null}
      <div className="flex items-center justify-end gap-1">
        <Button
          variant="ghost"
          size="sm"
          type="button"
          disabled={busy}
          onClick={() => {
            parentInput();
            onCancel();
          }}
        >
          {t("Cancel")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          type="submit"
          loading={busy}
          loadingLabel={t("Creating…")}
          disabled={!valid || busy || parentClosed}
          disabledReason={
            parentClosed
              ? t("Preparing session checkpoint. Your draft is kept.")
              : !valid
                ? t("Enter a valid skill name first.")
                : undefined
          }
        >
          {t("Create")}
        </Button>
      </div>
    </form>
  );
}

type PickerSection = "commands" | "groups" | "templates";

const SECTION_HEADINGS: Record<PickerSection, () => string> = {
  commands: () => t("Commands and skills"),
  groups: () => t("Skill groups"),
  templates: () => t("Templates"),
};

function sectionOf(skill: Skill): PickerSection {
  if (skill.kind !== "template") return "commands";
  return isSkillGroupPickerItem(skill) ? "groups" : "templates";
}
