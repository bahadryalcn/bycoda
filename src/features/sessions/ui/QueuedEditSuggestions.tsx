import {
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useT } from "../../../shared/i18n";
import {
  pickedMentionLabel,
  mentionTokenAt,
  replaceMentionToken,
  type MentionToken,
} from "../../files/public/fileMentions";
import { peekProjectFiles } from "../../files/public/fileIndex";
import { rememberWorkItemMention } from "../../inbox/public/workItemMentions";
import { isNoteMentionPath } from "../../notes";
import { looksLikeProject } from "../../projects/public/recents";
import {
  dollarTokenAt,
  hasNativeCommands,
  rankSkills,
  replaceSlashToken,
  slashTokenAt,
  type Skill,
  type SlashToken,
  SkillPicker,
} from "../../skills/public/skillPicker";
import { isSkillGroupPickerItem, skillGroupInsertion } from "../../skills/public/skillGroups";
import { composerMentionScopeHintOf, scopedNoteMentionLabel } from "../model/composerMentionScopes";
import { tokenSyncUnchanged } from "../model/composerTokenSync";
import { CREWS_MENTION_SCOPE, crewMentionOf } from "../model/crewMentions";
import { insertTemplateBody } from "../model/promptTemplates";
import { QUEUED_COMMANDS } from "../model/queuedMessageEdit";
import {
  parseServerMentionQuery,
  serverMentionAliasHint,
  serverMentionOf,
} from "../model/serverMentions";
import type { HarnessId } from "../model/session";
import { workItemMentionOf } from "../model/workItemMentionRows";
import {
  mailMentionAliasHint,
  mailMentionInsertLabel,
  mailMentionOf,
  parseMailMentionQuery,
  rememberMailMentionTitle,
} from "../model/mailMentions";
import { ComposerSuggestions } from "./ComposerSuggestions";
import { FileMentionPicker } from "./FileMentionPicker";
import { keepEqualToken } from "./keepEqualToken";
import { useMailMentionAvailable } from "./useComposerMailMentions";
import { useComposerMentionSources, usePendingMentionPick } from "./useComposerMentionSources";
import { useComposerSlashInventory } from "./useComposerSlashInventory";
import { isProjectlessCwd } from "../model/recentSessions";

/** The chat scope the queued message's `/` and `@` menus read from. */
export type QueuedEditSuggestionScope = {
  harness: HarnessId;
  executionCwd: string;
  /** The chat's project; a worktree chat runs in another folder. */
  projectCwd?: string;
  sessionId?: string;
  remote: boolean;
  /** The chat runs on this computer, so its notes and saved servers can be named. */
  runsHere?: boolean;
  remotePlan: boolean;
  notesEnabled: boolean;
};

export type QueuedEditSuggestionsHandle = {
  /** Reads the token under the caret after an input, click or selection change. */
  sync: (field: HTMLTextAreaElement, skipUnchanged?: boolean) => void;
  /** True when an open menu consumed the key. */
  keyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Closes an open menu; false when none was open. */
  dismiss: () => boolean;
};

/**
 * The composer's skill and mention menus for a queued message. Of bycoda's commands it lists only
 * those the Host runs from the queue. The others act on the composer, set the intent at send
 * time, or, like `/automation`, need the owner's review first.
 */
export function QueuedEditSuggestions({
  ref,
  scope,
  field,
  anchor,
  canEdit,
  onEdit,
  onError,
}: {
  ref: Ref<QueuedEditSuggestionsHandle>;
  scope: QueuedEditSuggestionScope;
  field: RefObject<HTMLTextAreaElement | null>;
  anchor: RefObject<HTMLDivElement | null>;
  canEdit: () => boolean;
  onEdit: (text: string, caret: number) => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const { harness, executionCwd, sessionId, remote, remotePlan, notesEnabled } = scope;
  const runsHere = scope.runsHere ?? !remote;
  const mailEnabledHere = useMailMentionAvailable(runsHere);
  const [slash, setSlash] = useState<SlashToken | null>(null);
  const [mention, setMention] = useState<MentionToken | null>(null);
  const [skillSelection, setSkillSelection] = useState({ query: "", index: 0 });
  const [mentionSelection, setMentionSelection] = useState({ query: "", index: 0 });
  const lastSync = useRef<Parameters<typeof tokenSyncUnchanged>[0]>(null);
  const mentionOpen =
    mention !== null &&
    (looksLikeProject(executionCwd) ||
      (runsHere &&
        (notesEnabled ||
          (mailEnabledHere &&
            (mailMentionAliasHint(mention.query) !== undefined ||
              parseMailMentionQuery(mention.query) !== null)) ||
          serverMentionAliasHint(mention.query) !== undefined ||
          parseServerMentionQuery(mention.query) !== null)));
  const inventory = useComposerSlashInventory({
    harness,
    executionCwd,
    sessionId,
    pickerOpen: slash !== null,
    remote,
    remotePlan,
    hideOrchestrator: true,
    canStartNewSession: false,
    canSaveDraft: false,
    canResumeProviderSession: false,
    slashTrigger: slash?.trigger,
    slashQuery: slash?.query ?? "",
  });
  const skills = inventory.rankedSkills.filter(
    (skill) => skill.kind !== "builtin" || QUEUED_COMMANDS.has(skill.name),
  );
  const mentions = useComposerMentionSources({
    executionCwd,
    projectCwd: scope.projectCwd,
    // A projectless session has no files to index, as in the composer.
    indexFiles: looksLikeProject(executionCwd) && !isProjectlessCwd(executionCwd),
    remote,
    runsHere,
    notesEnabled,
    mentionOpen,
    mentionQuery: mention?.query ?? "",
  });
  const files = mentions.rankedFiles;
  const skillActive =
    skillSelection.query === (slash?.query ?? "")
      ? Math.max(0, Math.min(skillSelection.index, skills.length - 1))
      : 0;
  const mentionActive =
    mentionSelection.query === (mention?.query ?? "")
      ? Math.max(0, Math.min(mentionSelection.index, files.length - 1))
      : 0;
  const selectSkill = (index: number) => setSkillSelection({ query: slash?.query ?? "", index });
  const selectMention = (index: number) =>
    setMentionSelection({ query: mention?.query ?? "", index });

  const pickSkill = useStableCallback((skill: Skill) => {
    const el = field.current;
    const token = slash;
    setSlash(null);
    if (!el || !token || !canEdit()) return;
    if (isSkillGroupPickerItem(skill)) {
      const original = el.value;
      void skillGroupInsertion(
        skill.groupId,
        { harness, cwd: executionCwd, sessionId },
        token.trigger ?? "/",
      )
        .then((body) => {
          if (!body || !canEdit() || field.current !== el || el.value !== original) return;
          const spacer = el.value.slice(token.end).startsWith(" ") ? "" : " ";
          const edit = insertTemplateBody(el.value, token.start, token.end, body + spacer);
          onEdit(edit.text, edit.caret + (spacer ? 0 : 1));
          el.focus();
        })
        .catch(() => onError(t("Could not insert skill group")));
      return;
    }
    if (skill.kind === "template") {
      const edit = insertTemplateBody(el.value, token.start, token.end, skill.body);
      onEdit(edit.text, edit.caret);
    } else {
      const next = replaceSlashToken(el.value, token, skill.invocation);
      let caret = token.start + skill.invocation.length + 1;
      if (next[caret] === " ") caret += 1;
      onEdit(next, caret);
    }
    el.focus();
  });

  const pickMention = useStableCallback((file: (typeof files)[number]) => {
    const el = field.current;
    const token = mention;
    if (!el || !token || !canEdit()) {
      setMention(null);
      return;
    }
    const workItem = workItemMentionOf(file);
    const mail = mailMentionOf(file);
    const server = serverMentionOf(file);
    const scopeHint = composerMentionScopeHintOf(file);
    const crew = crewMentionOf(file);
    const hint = Boolean(
      scopeHint || workItem?.kind === "hint" || mail?.kind === "hint" || server?.hint,
    );
    if (workItem?.kind === "item") rememberWorkItemMention(workItem.item);
    if (mail?.kind === "item") rememberMailMentionTitle(mail.token, mail.title);
    const label =
      workItem?.token ??
      (mail ? mailMentionInsertLabel(mail) : undefined) ??
      server?.token ??
      scopeHint ??
      (crew ? `${CREWS_MENTION_SCOPE}${crew.token}` : undefined) ??
      (isNoteMentionPath(file.path)
        ? scopedNoteMentionLabel(file.relative)
        : pickedMentionLabel(file, mentions.mentionIndex));
    const next = replaceMentionToken(el.value, token, label, !hint);
    let caret = token.start + label.length + 1;
    if (!hint && next[caret] === " ") caret += 1;
    onEdit(next, caret);
    setMention(
      hint ? { start: token.start, end: token.start + label.length + 1, query: label } : null,
    );
    el.focus();
  });

  const pickPendingMention = usePendingMentionPick(
    executionCwd,
    sessionId,
    mentionOpen ? mention : null,
    mentions.fileRankingPending,
    files[mentionActive],
    pickMention,
  );

  /** Arrow, Tab and Enter keys of one open list. */
  const listKey = <Item,>(
    event: KeyboardEvent<HTMLTextAreaElement>,
    items: Item[],
    active: number,
    select: (index: number) => void,
    pick: (item: Item) => void,
    onPending?: (field: HTMLTextAreaElement) => void,
  ) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length > 0) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        select((active + step + items.length) % items.length);
      }
      return true;
    }
    if (event.key !== "Tab" && (event.key !== "Enter" || event.shiftKey)) return false;
    if (event.ctrlKey || event.metaKey) return false;
    const item = items[active];
    if (!item && !onPending) return false;
    event.preventDefault();
    if (item) pick(item);
    else onPending?.(event.currentTarget);
    return true;
  };

  useImperativeHandle(ref, () => ({
    sync: (el, skipUnchanged = false) => {
      const { selectionStart, selectionEnd, value } = el;
      const cursor = selectionStart === selectionEnd ? selectionStart : null;
      const snapshot = { value, cursor, context: [inventory.dollarSkills, harness] };
      // A trailing keyup or select must not reopen a menu Escape just closed.
      if (skipUnchanged && tokenSyncUnchanged(lastSync.current, snapshot)) return;
      lastSync.current = snapshot;
      if (cursor === null) {
        setSlash(null);
        setMention(null);
        return;
      }
      const token = slashTokenAt(value, cursor, hasNativeCommands(harness));
      const dollar = token ? null : dollarTokenAt(value, cursor);
      setSlash(
        keepEqualToken(
          token ??
            (dollar && rankSkills(inventory.dollarSkills, dollar.query, 1).length > 0
              ? dollar
              : null),
        ),
      );
      setMention(keepEqualToken(token ? null : mentionTokenAt(value, cursor)));
    },
    keyDown: (event) => {
      if (slash) return listKey(event, skills, skillActive, selectSkill, pickSkill);
      if (mentionOpen)
        return listKey(
          event,
          files,
          mentionActive,
          selectMention,
          pickMention,
          mentions.fileRankingPending ? pickPendingMention : undefined,
        );
      return false;
    },
    dismiss: () => {
      if (!slash && !mentionOpen) return false;
      setSlash(null);
      setMention(null);
      return true;
    },
  }));

  if (slash) {
    return (
      <ComposerSuggestions anchor={anchor} below={false} matchComposer>
        <SkillPicker
          skills={skills}
          prefix={slash.trigger ?? "/"}
          query={slash.query}
          active={skillActive}
          onActive={selectSkill}
          onPick={pickSkill}
        />
      </ComposerSuggestions>
    );
  }
  if (!mentionOpen) return null;
  return (
    <ComposerSuggestions anchor={anchor} below={false} solid matchComposer>
      <FileMentionPicker
        files={files}
        query={mention.query}
        active={mentionActive}
        loading={
          mentions.serversLoading ||
          mentions.mailLoading ||
          mentions.workItemsLoading ||
          mentions.scopeLoading ||
          mentions.fileRankingPending ||
          (!mentions.serversScoped &&
            !mentions.mailScoped &&
            !mentions.workItemsScoped &&
            !mentions.scope &&
            looksLikeProject(executionCwd) &&
            peekProjectFiles(executionCwd) == null)
        }
        workItemsScoped={mentions.workItemsScoped}
        scope={mentions.scope}
        mailScoped={mentions.mailScoped}
        includeMail={mentions.mailAvailable}
        serversScoped={mentions.serversScoped}
        includeServers={mentions.serversAvailable}
        includeWorkItems={mentions.workItemsAvailable}
        workItemsFailure={mentions.workItemsFailure}
        failed={
          mentions.serversScoped
            ? mentions.serversFailed
            : mentions.mailScoped
              ? mentions.mailFailed
              : mentions.filesFailed
        }
        indexNotice={mentions.filesIndexNotice}
        onRetry={
          mentions.serversScoped
            ? mentions.retryServers
            : mentions.mailScoped
              ? mentions.retryMail
              : mentions.retryFiles
        }
        includeNotes={notesEnabled}
        onActive={selectMention}
        onPick={pickMention}
      />
    </ComposerSuggestions>
  );
}
