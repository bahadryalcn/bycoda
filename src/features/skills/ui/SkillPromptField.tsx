import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import type { HarnessId } from "../../sessions/model/session";
import {
  hasNativeCommands,
  rankSkills,
  replaceSlashToken,
  skillTextParts,
  slashTokenAt,
  type Skill,
  type SlashToken,
} from "../model/skills";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { useKeyedActiveIndex } from "../../../shared/hooks/useKeyedActiveIndex";
import { SkillPicker, skillOptionId } from "./SkillPicker";
import { Popover } from "../../../shared/ui/Popover";
import { PromptField } from "../../../shared/ui/PromptField";
import { DraftToken } from "../../../shared/ui/DraftToken";
import { SkillIcon } from "../../../shared/ui/icons";
import { useComposerSkills } from "../../sessions/ui/useComposerSkills";
import { useSkillGroups } from "../model/skillGroups";
import {
  isSkillGroupPickerItem,
  skillGroupExpansion,
  skillGroupPickerItems,
} from "../model/skillGroupPicker";
import { cachedSkillPolicy } from "../model/skillPreferences";

type Props = {
  value: string;
  harness: HarnessId;
  cwd: string;
  onChange: (value: string) => void;
  /** Accessible name; the caller words it for its own surface. */
  label: string;
  placeholder: string;
  /** Smallest height in lines (default 4). */
  minRows?: number;
  maxRows?: number;
  /** Tallest height in pixels before the editor scrolls. */
  maxHeight?: number;
  surface?: "default" | "raised";
  header?: ReactNode;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Pickers and toggles inside the frame, below the editor. */
  toolbarLeading?: ReactNode;
  toolbarTrailing?: ReactNode;
  frameProps?: ComponentProps<typeof PromptField>["frameProps"];
  /** `false` when a bordered ancestor with `data-ui-focus-group` already is the frame. */
  framed?: boolean;
};

/** Automation instructions field with the composer's slash-skill behavior. */
export function SkillPromptField({
  value,
  harness,
  cwd,
  onChange,
  label,
  placeholder,
  minRows = 4,
  maxRows,
  maxHeight,
  surface,
  header,
  disabled,
  autoFocus,
  toolbarLeading,
  toolbarTrailing,
  frameProps,
  framed,
}: Props) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const slashAnchorRef = useRef<HTMLSpanElement>(null);
  const slashRef = useRef<SlashToken | null>(null);
  const [slash, setSlash] = useState<SlashToken | null>(null);
  slashRef.current = slash;

  const skillCatalog = useComposerSkills({
    harness,
    executionCwd: cwd,
    pickerOpen: slash !== null,
  });
  const skills = skillCatalog.skills;
  // Stored prompts run later without this field, so a picked group is written as its members.
  const groups = useSkillGroups();
  const groupItems = useMemo(
    () => skillGroupPickerItems(groups, skills, cachedSkillPolicy()),
    [groups, skills],
  );
  const rankedSkills = useMemo(
    () =>
      rankSkills(
        [...skills, ...groupItems],
        slash?.query ?? "",
        hasNativeCommands(harness) ? Number.POSITIVE_INFINITY : undefined,
      ),
    [harness, skills, groupItems, slash?.query],
  );
  const skillNames = useMemo(() => new Set(skills.map((skill) => skill.invocation)), [skills]);

  const [active, setActive] = useKeyedActiveIndex(
    `${harness}\u0000${cwd}\u0000${slash?.query ?? ""}`,
    rankedSkills.length,
  );
  // The list only renders when there are rows; the field references it only then.
  const listId = useId();
  const listOpen = slash !== null && rankedSkills.length > 0;
  const activeOptionId =
    listOpen && rankedSkills[active] ? skillOptionId(listId, active) : undefined;

  const syncSlashToken = useCallback(
    (field: HTMLTextAreaElement) => {
      const cursor = field.selectionStart ?? 0;
      setSlash(slashTokenAt(field.value, cursor, hasNativeCommands(harness)));
    },
    [harness],
  );

  const pickSkill = useCallback(
    (skill: Skill) => {
      const field = fieldRef.current;
      const token = slashRef.current;
      if (!field || !token) {
        setSlash(null);
        return;
      }

      // replaceSlashToken adds the introducer, so the expansion drops its own first one.
      const inserted = isSkillGroupPickerItem(skill)
        ? skillGroupExpansion(skill, token.trigger ?? "/").slice(1)
        : skill.invocation;
      const next = replaceSlashToken(field.value, token, inserted);
      field.value = next;
      let cursor = token.start + inserted.length + 1;
      if (next[cursor] === " ") cursor += 1;
      field.setSelectionRange(cursor, cursor);
      onChange(next);
      setSlash(null);
      field.focus();
    },
    [onChange],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposition(event.nativeEvent) || !slash) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (rankedSkills.length > 0) {
        setActive((index) => (index + 1) % rankedSkills.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (rankedSkills.length > 0) {
        setActive((index) => (index - 1 + rankedSkills.length) % rankedSkills.length);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setSlash(null);
      return;
    }
    if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
      const skill = rankedSkills[active];
      if (!skill) return;
      event.preventDefault();
      pickSkill(skill);
    }
  };

  return (
    <PromptField
      ref={fieldRef}
      label={label}
      minRows={minRows}
      maxRows={maxRows}
      maxHeight={maxHeight}
      surface={surface}
      header={header}
      disabled={disabled}
      autoFocus={autoFocus}
      framed={framed}
      frameProps={frameProps}
      toolbarLeading={toolbarLeading}
      toolbarTrailing={toolbarTrailing}
      overlay={
        <SkillPromptHighlight
          text={value}
          names={skillNames}
          slash={slash}
          anchorRef={slashAnchorRef}
        />
      }
      spellCheck={false}
      role="combobox"
      aria-haspopup="listbox"
      aria-autocomplete="list"
      aria-expanded={slash !== null}
      aria-controls={listOpen ? listId : undefined}
      aria-activedescendant={activeOptionId}
      value={value}
      onBlur={() => setSlash(null)}
      onChange={(event) => {
        const field = event.currentTarget;
        onChange(field.value);
        syncSlashToken(field);
      }}
      onClick={(event) => syncSlashToken(event.currentTarget)}
      onKeyDown={onKeyDown}
      onKeyUp={(event) => {
        if (event.key !== "Escape") syncSlashToken(event.currentTarget);
      }}
      onSelect={(event) => syncSlashToken(event.currentTarget)}
      placeholder={placeholder}
    >
      {slash ? (
        <Popover
          key={slash.start}
          anchor={slashAnchorRef}
          side="bottom"
          align="start"
          gap={4}
          width={300}
          maxHeight={194}
          motion="none"
          onDismiss={() => setSlash(null)}
          data-skill-suggestions
        >
          <SkillPicker
            skills={rankedSkills}
            query={slash.query}
            active={active}
            compact
            listId={listId}
            onActive={setActive}
            onPick={pickSkill}
          />
        </Popover>
      ) : null}
    </PromptField>
  );
}

function SkillPromptHighlight({
  text,
  names,
  slash,
  anchorRef,
}: {
  text: string;
  names: ReadonlySet<string>;
  slash: SlashToken | null;
  anchorRef: Ref<HTMLSpanElement>;
}) {
  const parts = skillTextParts(text, names);
  let anchorIndex = 0;
  let anchorOffset = slash?.start ?? -1;
  for (const part of parts) {
    if (anchorOffset < part.text.length) break;
    anchorOffset -= part.text.length;
    anchorIndex++;
  }

  return (
    <>
      {parts.map((part, index) => {
        const localAnchor = index === anchorIndex ? anchorOffset : -1;
        const content =
          localAnchor >= 0 ? (
            <>
              {part.text.slice(0, localAnchor)}
              <span ref={anchorRef} data-skill-anchor className="inline-block">
                {part.text[localAnchor]}
              </span>
              {part.text.slice(localAnchor + 1)}
            </>
          ) : (
            part.text
          );

        return part.skill ? (
          <DraftToken
            key={index}
            className="text-skill"
            prefix={
              localAnchor === 0 ? (
                <span ref={anchorRef} data-skill-anchor className="inline-block">
                  {part.text[0]}
                </span>
              ) : (
                part.text[0]
              )
            }
            icon={<SkillIcon />}
          >
            {localAnchor > 0 ? (
              <>
                {part.text.slice(1, localAnchor)}
                <span ref={anchorRef} data-skill-anchor className="inline-block">
                  {part.text[localAnchor]}
                </span>
                {part.text.slice(localAnchor + 1)}
              </>
            ) : (
              part.text.slice(1)
            )}
          </DraftToken>
        ) : (
          <span key={index}>{content}</span>
        );
      })}
      {text.endsWith("\n") ? "\n" : null}
    </>
  );
}
