import { useState, type ReactNode } from "react";
import { t } from "../../../../shared/i18n";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import { Select } from "../../../../shared/ui/Select";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import type { HostProject } from "../../../connections/public/protocol";
import { linkedProjects } from "../../model/aiPermissions";
import { canChangeRule, type LeftBehind } from "../../model/ruleForms";
import { SOCIAL_PLATFORM_NAMES, type SocialAccount } from "../../model/social";
import type { RuleAccess } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { PlatformIcon } from "../common/PlatformIcon";
import { ProjectField } from "../common/RecordControls";
import type { SocialRuleKind, SocialScreenProps } from "../shell/screens";
import { permissionLabels } from "./AccountAccess";
import { thenReload } from "./ruleActions";
import { conversationProject } from "./ruleRows";
import type { RuleDraft } from "./useRuleDraft";
import type { RulesData } from "./useRules";

const NAME_LENGTH = 100;

/**
 * A saved rule by name. `error` is set when it was saved but could not be turned on; `left` then
 * says what changed besides the rule.
 */
export type RuleSaveOutcome = { name: string; error?: unknown; left?: LeftBehind };

export type RuleFormProps<T> = {
  client: SocialClient;
  data: RulesData;
  projects: readonly HostProject[];
  /** The project and account the screen is filtered to. */
  projectId?: string;
  accountId?: string;
  /** The rule being edited; absent for a new one. */
  rule?: T;
  /** Back to the choice of what the rule does. */
  onBack?: () => void;
  onNavigate: SocialScreenProps["onNavigate"];
  onSaved: (outcome: RuleSaveOutcome) => void;
  onClose: () => void;
};

/** The key of a form's draft on its Host: its project and the rule, or the kind of a new one. */
export const ruleDraftKey = (
  kind: SocialRuleKind,
  projectId: string | undefined,
  rule: { id: string } | undefined,
): string => JSON.stringify([projectId ?? "", kind, rule?.id ?? ""]);

/** Why a saved rule cannot be changed on this Host. Reply, collect and series rules have a version. */
export const outdatedHost = (rule: { version?: number } | undefined): string | undefined =>
  rule && !canChangeRule(rule)
    ? t("Update bycoda Host on this computer to use this feature.")
    : undefined;

/** What a failed write means for the rest, as sentences to put after the failure. */
export function leftBehindText(
  left: LeftBehind | undefined,
  data: Pick<RulesData, "lacks">,
): string {
  return [
    left?.changed
      ? t("This rule or what it needs changed in the meantime. Check it and try again.")
      : undefined,
    left?.outdated ? outdatedHost({}) : undefined,
    data.lacks(left?.asked) ? t("Its project's access did not change.") : undefined,
    left?.listId ? t("The new list was made.") : undefined,
    left?.listProject ? t("Its list belongs to the project now.") : undefined,
    left?.paused ? t("This series is turned off now.") : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

/** A failure with what to do next. `title` says to try again, which is wrong for a changed rule. */
export const failureText = (
  title: string,
  left: LeftBehind | undefined,
  data: Pick<RulesData, "lacks">,
): string =>
  [left?.changed ? undefined : title, leftBehindText(left, data)].filter(Boolean).join(" ");

/**
 * The frame of every rule form. A new rule is saved and turned on in one step; "Save turned off"
 * is the quiet second choice. An edited rule that is on stays on. What was typed stays until it is
 * saved, also when the form is closed.
 */
export function RuleDialog({
  title,
  on,
  blocked,
  blockedAction,
  draft,
  save,
  data,
  onBack,
  onSaved,
  onClose,
  children,
}: {
  title: string;
  /** Whether the edited rule is on; absent for a new rule. */
  on?: boolean;
  /** The first thing that is still missing. */
  blocked?: string;
  /** The way to what is missing, when it is not in this form. */
  blockedAction?: ReactNode;
  draft: RuleDraft;
  /** Puts what it stored into `left`, so a failure can say so. */
  save: (turnOn: boolean, left: LeftBehind) => Promise<RuleSaveOutcome>;
  /** Read again after every save; the answer of a failed one may be all that was lost. */
  data: Pick<RulesData, "reload" | "lacks">;
  onBack?: () => void;
  onSaved: (outcome: RuleSaveOutcome) => void;
  onClose: () => void;
  children: (saving: boolean) => ReactNode;
}) {
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The rule could not be saved. Try again."),
  );
  const [left, setLeft] = useState<LeftBehind>();
  const saving = is("on") || is("off");
  const missing = draft.changed ? t("Choose Start over or Keep mine first.") : blocked;
  const run = (turnOn: boolean) => {
    const stored: LeftBehind = {};
    setLeft(undefined);
    void write(turnOn ? "on" : "off", () => thenReload(() => save(turnOn, stored), data.reload))
      .then((outcome) => {
        if (outcome) {
          draft.forget();
          onSaved({ ...outcome, left: stored });
          return;
        }
        setLeft(stored);
        if (stored.version !== undefined) draft.goOnFrom(stored.version);
      })
      .catch(() => undefined);
  };
  const action = (turnOn: boolean, primary: boolean, label: string) => {
    return (
      <Button
        variant={primary ? "primary" : "secondary"}
        loading={is(turnOn ? "on" : "off")}
        disabled={!!missing || saving}
        disabledReason={failureTitle ? missing : undefined}
        onClick={() => run(turnOn)}
      >
        {label}
      </Button>
    );
  };
  return (
    <Modal
      title={title}
      size="lg"
      closeDisabled={saving}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <ModalActions
          start={
            failureTitle ? (
              <InlineError details={details}>{failureText(failureTitle, left, data)}</InlineError>
            ) : draft.changed ? undefined : (
              blockedAction
            )
          }
          reason={failureTitle ? undefined : missing}
        >
          <Button variant="ghost" disabled={saving} onClick={onBack ?? onClose}>
            {onBack ? t("Back") : draft.dirty ? t("Close") : t("Cancel")}
          </Button>
          {on === true ? (
            action(true, true, t("Save"))
          ) : (
            <>
              {action(false, false, on === undefined ? t("Save turned off") : t("Save"))}
              {action(true, true, t("Save and turn on"))}
            </>
          )}
        </ModalActions>
      }
    >
      <div className="@container flex min-w-0 flex-col gap-(--space-4)">
        {draft.changed ? (
          <InlineMessage
            tone="warning"
            action={{ label: t("Start over"), onClick: draft.startOver, disabled: saving }}
            secondaryAction={{ label: t("Keep mine"), onClick: draft.keepMine, disabled: saving }}
          >
            {t("This rule changed since you opened it.")}
          </InlineMessage>
        ) : draft.restored && draft.dirty ? (
          <InlineMessage
            tone="neutral"
            action={{ label: t("Start over"), onClick: draft.startOver, disabled: saving }}
          >
            {t("You did not save this last time.")}
          </InlineMessage>
        ) : null}
        {children(saving)}
      </div>
    </Modal>
  );
}

/** Two fields side by side where the dialog is wide enough. */
export function FieldPair({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-(--space-3) @[32rem]:grid-cols-2">
      {children}
    </div>
  );
}

export function RuleAccountField({
  accounts,
  value,
  label = t("Account"),
  allLabel,
  issue,
  disabled,
  onChange,
}: {
  accounts: readonly SocialAccount[];
  value: string;
  label?: string;
  /** Adds the choice of every account, stored as an empty id. */
  allLabel?: string;
  /** Why an account cannot be chosen. */
  issue?: (account: SocialAccount) => string | undefined;
  disabled: boolean;
  onChange: (accountId: string) => void;
}) {
  const known = allLabel ? !value || accounts.some((item) => item.id === value) : false;
  return (
    <Select
      label={label}
      value={value}
      disabled={disabled}
      options={[
        ...(allLabel ? [{ value: "", label: allLabel }] : []),
        ...(known || accounts.some((item) => item.id === value)
          ? []
          : [{ value, label: t("Choose an account") }]),
        ...accounts.map((account) => {
          const reason = issue?.(account);
          return {
            value: account.id,
            label: t("{p0} ({p1})", {
              p0: account.name,
              p1: SOCIAL_PLATFORM_NAMES[account.platform],
            }),
            icon: <PlatformIcon platform={account.platform} />,
            disabled: !!reason,
            disabledReason: reason,
          };
        }),
      ]}
      onValueChange={onChange}
    />
  );
}

/** The account a new rule starts with: the filtered one, else the first connected one. */
export function firstAccount(
  accounts: readonly SocialAccount[],
  accountId: string | undefined,
  issue?: (account: SocialAccount) => string | undefined,
): string {
  const usable = accounts.filter((account) => !issue?.(account));
  return (
    (
      usable.find((account) => account.id === accountId) ??
      usable.find((account) => account.connected && !account.paused) ??
      usable[0]
    )?.id ?? ""
  );
}

/** The project a new rule on this account belongs to when the person has not chosen one. */
export function defaultProject(
  account: SocialAccount | undefined,
  projectId: string | undefined,
  projects: readonly HostProject[],
): string {
  return (
    projectId ??
    (account && (conversationProject(account) ?? linkedProjects(account)[0])) ??
    projects[0]?.id ??
    ""
  );
}

/** Asks for the project only where there is a choice. */
export function RuleProjectField({
  projects,
  value,
  fixed,
  disabled,
  onChange,
}: {
  projects: readonly HostProject[];
  value: string;
  /** The screen shows one project, so the rule belongs to it. */
  fixed: boolean;
  disabled: boolean;
  onChange: (projectId: string) => void;
}) {
  if (fixed || (projects.length === 1 && projects[0].id === value)) return null;
  return <ProjectField projects={projects} value={value} disabled={disabled} onChange={onChange} />;
}

/** Ask once for the exact grants that will remain after a rule or repeating post stops. */
export function useRuleAccessConfirmation(
  accounts: readonly Pick<SocialAccount, "id" | "name">[],
  projects: readonly HostProject[] = [],
  repeatingPost = false,
) {
  const confirmation = useConfirm();
  const allows = (access: readonly RuleAccess[], title: string, confirmLabel: string) =>
    confirmation.confirm({
      title,
      details: (
        <AccessNote
          access={access}
          accounts={accounts}
          projects={projects}
          asked
          repeatingPost={repeatingPost}
        />
      ),
      confirmLabel,
      tone: "neutral",
    });
  return { ...confirmation, allows };
}

/** Says what a project gains on each account; nothing when it has it all. */
export function AccessNote({
  access,
  accounts,
  projects,
  asked,
  repeatingPost,
}: {
  access: readonly RuleAccess[];
  accounts: readonly Pick<SocialAccount, "id" | "name">[];
  projects: readonly HostProject[];
  /** The person is asked right now. In a form it only comes with turning the rule on. */
  asked?: boolean;
  repeatingPost?: boolean;
}) {
  if (!access.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-(--space-1)">
      {access.map(({ accountId, projectId = "", add = [] }) => {
        const names = {
          // A project or account this screen cannot name still has to be told apart.
          p0: projects.find((item) => item.id === projectId)?.name ?? projectId,
          p1: accounts.find((item) => item.id === accountId)?.name ?? accountId,
          p2: permissionLabels()
            .filter(({ id }) => add.includes(id))
            .map(({ label }) => label)
            .join(", "),
        };
        return (
          <Text
            key={`${projectId}:${accountId}`}
            as="p"
            size="secondary"
            tone={asked ? undefined : "muted"}
          >
            {asked
              ? t("{p0} may also use {p1} to: {p2}.", names)
              : t("Turned on, {p0} may also use {p1} to: {p2}.", names)}
          </Text>
        );
      })}
      <Text as="p" size="secondary" tone="muted">
        {repeatingPost
          ? t("The project keeps this access when the repeating post is off.")
          : t("The project keeps this when the rule is off.")}
      </Text>
    </div>
  );
}

/** Name of a rule. It follows the form until the person writes their own (`typed`). */
export function ruleName(typed: string | undefined, suggested: string) {
  const name = typed ?? truncateGraphemes(suggested, NAME_LENGTH);
  return { name, problem: name.trim() ? undefined : t("Enter a name.") };
}

export function RuleNameField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (name: string) => void;
}) {
  return (
    <TextField
      label={t("Name")}
      value={value}
      maxLength={NAME_LENGTH}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** The rarely changed settings. The closed line shows their current values. */
export function MoreOptions({ value, children }: { value: string; children: ReactNode }) {
  return (
    <Disclosure
      variant="row"
      summary={
        <span className="flex min-w-0 flex-1 items-baseline gap-(--space-2)">
          <Text as="span" size="secondary" weight="medium" className="shrink-0">
            {t("More options")}
          </Text>
          <Text as="span" size="caption" tone="muted" truncate className="min-w-0">
            {value}
          </Text>
        </span>
      }
    >
      <div className="flex min-w-0 flex-col gap-(--space-3) pt-(--space-2)">{children}</div>
    </Disclosure>
  );
}
